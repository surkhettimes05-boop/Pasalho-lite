import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createPublicKey, randomUUID, verify } from 'node:crypto';
import { createRequire } from 'node:module';
import { _electron as electron } from '@playwright/test';
import { DesktopLedger, generateTerminalKey } from './ledger.mjs';

const packagedExe = process.env.PASALHO_ACCEPTANCE_PACKAGED_EXE;
const evidenceDir = process.env.PASALHO_STAGE4B_EVIDENCE_DIR;
const profileRoot = process.env.PASALHO_ACCEPTANCE_PROFILE_ROOT || tmpdir();
mkdirSync(profileRoot, { recursive: true });
const developmentExe = createRequire(import.meta.url)('electron');
const executablePath = packagedExe || developmentExe;
const launchOptions = (dir, extraEnv = {}, exe = executablePath) => ({ executablePath: exe,
  cwd: exe === developmentExe ? import.meta.dirname : dirname(exe),
  args: exe === developmentExe ? [import.meta.dirname] : [],
  env: { ...process.env, NODE_ENV: 'test', PASALHO_DESKTOP_TEST_DIR: dir, ...extraEnv } });

test('secure login session is shared with authenticated catalogue and cashier loading', async () => {
  const dir = mkdtempSync(join(profileRoot, 'pasalho-electron-auth-'));
  const productId = randomUUID();
  const cashierEmail = 'pilot-cashier@pasalho.local';
  let candidateRequests = 0;
  const server = createServer((request, response) => {
    if (request.url === '/login') {
      response.writeHead(200, {
        'content-type': 'text/html',
        'set-cookie': 'pasalho_session=fixture-session; HttpOnly; SameSite=Lax; Path=/',
      });
      response.end('<!doctype html><title>Signed in</title><p>Owner session fixture</p>');
      return;
    }
    if (request.url === '/api/offline/provision' && request.method === 'GET') {
      assert.equal(request.headers.origin, `http://127.0.0.1:${server.address().port}`);
      assert.match(request.headers.cookie || '', /pasalho_session=fixture-session/);
      candidateRequests++;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        ok: true,
        cashiers: [{ name: 'Pilot Cashier', email: cashierEmail }],
        products: [{
          productId,
          sku: 'PILOT-DEMO-001',
          name: 'PILOT TEST Rice 1 kg',
          barcode: 'PILOT-001',
          priceCents: 3500,
          availableUnits: 5,
        }],
      }));
      return;
    }
    response.writeHead(404, { 'content-type': 'text/html' });
    response.end('<!doctype html><title>Not found</title>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const ledger = new DesktopLedger(join(dir, 'cash-ledger.sqlite'));
  const oldEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'test';
    ledger.bindBackend(origin);
  } finally {
    if (oldEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = oldEnv;
    ledger.close();
  }
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ backendUrl: origin }));

  let app;
  try {
    const started = performance.now();
    app = await electron.launch(launchOptions(dir));
    const page = await app.firstWindow();
    await page.locator('#login').waitFor();
    if (evidenceDir) {
      mkdirSync(evidenceDir, { recursive: true });
      await page.screenshot({ path: join(evidenceDir, 'packaged-startup.png') });
      console.log(JSON.stringify({ stage4b: 'packaged-startup', elapsedMs: Math.round(performance.now() - started),
        mainRssMb: Math.round(await app.evaluate(() => process.memoryUsage().rss / 1024 / 1024)) }));
    }
    const loginWindowPromise = app.waitForEvent('window');
    await page.locator('#login').click();
    const login = await loginWindowPromise;
    await login.waitForLoadState();

    await page.locator('#load-candidates').click();
    await page.locator('#candidates label').filter({ hasText: 'PILOT-DEMO-001' }).waitFor();
    assert.match(await page.locator('#candidates').innerText(), /Rs 35\.00/);
    await page.locator('#cashier').selectOption(cashierEmail);
    assert.equal(await page.locator('#cashier').inputValue(), cashierEmail);
    assert.equal(candidateRequests, 1);
  } finally {
    if (app) await app.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('installed shell finalizes keyboard-wedge cash sale and recovers it after restart', async () => {
  const dir = mkdtempSync(join(profileRoot, 'pasalho-electron-'));
  const productId = randomUUID();
  const snapshot = {
    version: 1, id: randomUUID(), terminalId: randomUUID(), storeId: randomUUID(), cashierId: randomUUID(),
    storeName: 'Test Store', cashierName: 'Test Cashier', issuedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    maxTotalCents: 5_000_000, taxPolicy: 'REGULAR_PRICE_TAX_INCLUSIVE',
    products: [{ productId, sku: 'RICE-1', barcode: '123456789', name: 'Rice', unit: 'each', priceCents: 12500, availableUnits: 2 }],
  };
  const ledger = new DesktopLedger(join(dir, 'cash-ledger.sqlite'));
  const key = generateTerminalKey();

  let synced = 0;
  let attempts = 0;
  const committed = new Map();
  const server = createServer(async (request, response) => {
    if (request.url === '/login') {
      response.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'pasalho_session=test; HttpOnly; SameSite=Lax; Path=/' });
      response.end('<!doctype html><title>Signed in</title><p>Signed in</p>');
      return;
    }
    if (request.url === '/api/offline/sync' && request.method === 'POST') {
      assert.equal(request.headers.origin, `http://127.0.0.1:${server.address().port}`);
      assert.match(request.headers.cookie || '', /pasalho_session=test/);
      let raw = ''; for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw), payload = JSON.parse(body.payload);
      assert.equal(verify('sha256', Buffer.from(body.payload), { key: createPublicKey({ key: key.publicKeyJwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(body.signature, 'base64')), true);
      attempts++;
      const previous = committed.get(payload.transactionId);
      if (previous) assert.deepEqual(body, previous);
      else { committed.set(payload.transactionId, body); synced++; }
      // Simulate a committed server sale whose acknowledgment is lost.
      if (attempts === 1) { response.writeHead(503, { 'content-type': 'application/json' }); response.end(JSON.stringify({ok:false,code:'ACK_UNAVAILABLE'})); return; }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, transactionId: payload.transactionId, status: 'SYNCED', saleId: payload.transactionId }));
      return;
    }
    response.writeHead(404); response.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const oldEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'test';
    ledger.bindBackend(origin);
    ledger.provision(snapshot, key.privateKeyPem, 'terminal passphrase 123');
  } finally {
    if (oldEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = oldEnv;
    ledger.close();
  }
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ backendUrl: origin }));
  assert.ok(existsSync(executablePath), `Electron executable missing: ${executablePath}`);
  const launch = (exe) => electron.launch(launchOptions(dir, { PASALHO_DESKTOP_TEST_PRINT_FAIL: '1' }, exe));
  let app;
  try {
    const started = performance.now();
    app = await launch(process.env.PASALHO_ACCEPTANCE_UPGRADE_FROM_EXE || executablePath);
    let page = await app.firstWindow();
    await page.locator('#passphrase').waitFor();
    const startupMs = Math.round(performance.now() - started);
    await page.locator('#passphrase').fill('terminal passphrase 123');
    await page.locator('#unlock-button').click();
    await page.locator('#search').fill('123456789');
    await page.locator('#search').press('Enter');
    await page.locator('#tendered').fill('125.00');
    const checkoutStarted = performance.now();
    await page.locator('#finalize').click();
    await page.getByText(/Sale saved locally; printer failed/).waitFor();
    const checkoutMs = Math.round(performance.now() - checkoutStarted);
    assert.match(await page.locator('#history').innerText(), /PENDING_SYNC/);
    if (evidenceDir) await page.screenshot({ path: join(evidenceDir, 'packaged-offline-sale.png') });
    await app.close(); app = null;
    const restartStarted = performance.now();
    app = await launch(executablePath);
    page = await app.firstWindow();
    await page.locator('#passphrase').fill('terminal passphrase 123');
    await page.locator('#unlock-button').click();
    assert.match(await page.locator('#history').innerText(), /OFF-/);
    const recoveryMs = Math.round(performance.now() - restartStarted);
    const recovered = await page.evaluate(() => window.pasalho.status());
    assert.equal(recovered.counts.find((row) => row.state === 'PENDING_SYNC')?.count, 1);
    const loginWindow = app.waitForEvent('window');
    await page.locator('#login-again').click();
    const login = await loginWindow; await login.waitForLoadState();
    await page.locator('#sync').click();
    await page.locator('#message').filter({hasText:'ACK_UNAVAILABLE'}).waitFor();
    assert.equal(attempts, 1);
    assert.equal(committed.size, 1);
    assert.match(await page.locator('#history').innerText(), /PENDING_SYNC/);
    const syncStarted = performance.now();
    await page.locator('#sync').click();
    await page.getByText(/1 receipt\(s\) reconciled/).waitFor();
    const syncMs = Math.round(performance.now() - syncStarted);
    assert.match(await page.locator('#history').innerText(), /SYNCED/);
    await page.locator('#sync').click();
    await page.getByText(/0 receipt\(s\) reconciled/).waitFor();
    assert.equal(synced, 1);
    assert.equal(attempts, 2);
    assert.equal(committed.size, 1);
    if (evidenceDir) {
      await page.screenshot({ path: join(evidenceDir, 'packaged-reconciled-sale.png') });
      console.log(JSON.stringify({ stage4b: 'packaged-offline-recovery', startupMs, checkoutMs, recoveryMs, syncMs,
        mainRssMb: Math.round(await app.evaluate(() => process.memoryUsage().rss / 1024 / 1024)),
        acceptedSales: synced, syncAttempts: attempts }));
    }
  } finally {
    if (app) await app.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('desktop automatically reconciles a pending signed sale when the backend returns', async () => {
  const dir = mkdtempSync(join(profileRoot, 'pasalho-electron-reconnect-'));
  const productId = randomUUID();
  const snapshot = { version: 1, id: randomUUID(), terminalId: randomUUID(), storeId: randomUUID(), cashierId: randomUUID(),
    storeName: 'Synthetic Store', cashierName: 'Synthetic Cashier', issuedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    maxTotalCents: 5_000_000, taxPolicy: 'REGULAR_PRICE_TAX_INCLUSIVE', products: [{ productId, sku: 'TEST-1', barcode: '100001', name: 'Test Item', unit: 'each', priceCents: 1000, availableUnits: 1 }] };
  let reachable = false, attempts = 0;
  const server = createServer(async (request, response) => {
    if (request.url === '/api/ready') { response.writeHead(reachable ? 200 : 503); response.end(); return; }
    if (request.url === '/login') { response.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'pasalho_session=test; HttpOnly; SameSite=Lax; Path=/' }); response.end('<p>Signed in</p>'); return; }
    if (request.url === '/api/offline/sync' && request.method === 'POST') {
      assert.match(request.headers.cookie || '', /pasalho_session=test/);
      let raw = ''; for await (const chunk of request) raw += chunk;
      const payload = JSON.parse(JSON.parse(raw).payload);
      attempts++;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, transactionId: payload.transactionId, status: 'SYNCED', saleId: payload.transactionId }));
      return;
    }
    response.writeHead(404); response.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const oldEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'test';
    const ledger = new DesktopLedger(join(dir, 'cash-ledger.sqlite'));
    try { ledger.bindBackend(origin); ledger.provision(snapshot, generateTerminalKey().privateKeyPem, 'terminal passphrase 123'); ledger.finalize({ transactionId: randomUUID(), items: [{ productId, quantity: 1 }], tenderedCents: 1000 }); }
    finally { ledger.close(); }
  } finally { if (oldEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = oldEnv; }
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ backendUrl: origin }));
  let app;
  try {
    const started = performance.now();
    app = await electron.launch(launchOptions(dir));
    const page = await app.firstWindow();
    await page.locator('#passphrase').fill('terminal passphrase 123');
    await page.locator('#unlock-button').click();
    await page.locator('#connection').filter({ hasText: 'Backend unreachable' }).waitFor();
    const loginWindow = app.waitForEvent('window');
    await page.locator('#login-again').click();
    await (await loginWindow).waitForLoadState();
    reachable = true;
    await page.locator('#history').filter({ hasText: 'SYNCED' }).waitFor({ timeout: 35_000 });
    assert.equal(attempts, 1);
    if (evidenceDir) console.log(JSON.stringify({ stage4b: 'packaged-automatic-reconnect', elapsedMs: Math.round(performance.now() - started), syncAttempts: attempts }));
  } finally {
    if (app) await app.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});
