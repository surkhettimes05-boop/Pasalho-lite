import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import net from 'node:net';
import pg from 'pg';

const target = new URL(process.env.DATABASE_URL ?? '');
if (process.env.APP_ENV !== 'test' || !['127.0.0.1', 'localhost', '::1'].includes(target.hostname)) {
  throw new Error('Fiscal API bypass test requires a disposable loopback test database.');
}
if (!process.env.AUTH_SECRET) throw new Error('AUTH_SECRET is required.');
const port = await new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => { const address = server.address(); server.close(() => resolve(address.port)); });
});
const base = `http://127.0.0.1:${port}`;
const client = new pg.Client({ connectionString: target.toString() });
await client.connect();
let app;
let tempUserId;
const sessionIds = [];
const cookie = async (userId, expired = false) => {
  const token = randomBytes(32).toString('base64url');
  const hash = createHmac('sha256', process.env.AUTH_SECRET).update(token).digest('hex');
  const id = randomUUID();
  sessionIds.push(id);
  await client.query('INSERT INTO "Session"("id","tokenHash","userId","expiresAt") VALUES ($1,$2,$3,$4)',
    [id, hash, userId, expired ? new Date('2000-01-01T00:00:00Z') : new Date(Date.now() + 600_000)]);
  return `pasalho_session=${token}`;
};
const check = async (path, expected, authCookie, method = 'GET') => {
  const response = await fetch(`${base}${path}`, { method, redirect: 'manual',
    headers: authCookie ? { Cookie: authCookie } : undefined });
  if (response.status !== expected) throw new Error(`${method} ${path}: expected ${expected}, got ${response.status}`);
  return response;
};
try {
  const { rows: [owner] } = await client.query('SELECT "id" FROM "User" WHERE "role" = \'OWNER_ADMIN\' AND "active" = true LIMIT 1');
  if (!owner) throw new Error('Test owner missing.');
  tempUserId = randomUUID();
  await client.query(`INSERT INTO "User"("id","name","email","passwordHash","role","active","createdAt","updatedAt")
    VALUES ($1,'Synthetic API authorization user',$2,'unused','WAREHOUSE_STAFF',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`,
    [tempUserId, `fiscal-api-${tempUserId}@example.test`]);
  const ownerCookie = await cookie(owner.id);
  const warehouseCookie = await cookie(tempUserId);
  const expiredCookie = await cookie(owner.id, true);
  app = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(port)],
    { env: { ...process.env, PORT: String(port), HOSTNAME: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    if (app.exitCode !== null) throw new Error(`Next exited before readiness: ${app.exitCode}`);
    try { if ((await fetch(`${base}/api/health`)).ok) { ready = true; break; } } catch { /* startup */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!ready) throw new Error('Next did not start for fiscal API test.');
  const path = `/api/fiscal-review/invoices/${randomUUID()}?format=json`;
  await check(path, 401);
  await check(path, 401, expiredCookie);
  await check(path, 403, warehouseCookie);
  await check(path, 404, ownerCookie);
  await check(path, 405, ownerCookie, 'POST');
  const { rows: [document] } = await client.query('SELECT "invoiceId" FROM "FiscalReviewDocument" LIMIT 1');
  if (!document) throw new Error('Fiscal HTTP authorization test requires a review document fixture.');
  const response = await check(`/api/fiscal-review/invoices/${document.invoiceId}?format=json`, 200, ownerCookie);
  const body = await response.json();
  if (body.marking !== 'NOT A TAX INVOICE' || response.headers.get('cache-control') !== 'no-store' ||
      !/^[a-f0-9]{64}$/.test(response.headers.get('x-fiscal-review-sha256') ?? '')) {
    throw new Error('Authorized export lacks review marking, no-store or integrity digest.');
  }
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu',
    year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const exportPath = '/api/fiscal-review/reports';
  const form = new URLSearchParams({ kind: 'vat-sales', format: 'excel', periodKind: 'DAY',
    startDateKey: day, endDateKey: day }).toString();
  const postExport = (authCookie, origin) => fetch(`${base}${exportPath}`, { method: 'POST', body: form,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded',
      ...(authCookie ? { Cookie: authCookie } : {}), ...(origin ? { Origin: origin } : {}) } });
  const { rows: [beforeExport] } = await client.query('SELECT COUNT(*)::int AS count FROM "AuditLog" WHERE action = \'REGULATORY_REVIEW_EXPORT\'');
  if ((await check(exportPath, 405, ownerCookie)).status !== 405) throw new Error('GET export should be read-only and unsupported.');
  if ((await postExport()).status !== 401) throw new Error('Unauthenticated review export was allowed.');
  if ((await postExport(expiredCookie, base)).status !== 401) throw new Error('Expired review export was allowed.');
  if ((await postExport(warehouseCookie, base)).status !== 403) throw new Error('Warehouse review export was allowed.');
  if ((await postExport(ownerCookie)).status !== 403) throw new Error('Origin-less review export was allowed.');
  if ((await postExport(ownerCookie, 'https://attacker.example')).status !== 403) throw new Error('Cross-origin review export was allowed.');
  const exportResponse = await postExport(ownerCookie, base);
  if (exportResponse.status !== 200 || !exportResponse.headers.get('x-review-sha256')) {
    throw new Error(`Authorized review register export failed: ${exportResponse.status} ${await exportResponse.text()}`);
  }
  const exportedBytes = new Uint8Array(await exportResponse.arrayBuffer());
  const exported = new TextDecoder().decode(exportedBytes);
  if (exportedBytes[0] !== 0xef || exportedBytes[1] !== 0xbb || exportedBytes[2] !== 0xbf ||
      !exported.includes('REVIEW ONLY — NOT FOR OFFICIAL FILING')) {
    throw new Error('Excel-compatible review export lacked BOM or review marking.');
  }
  const { rows: [afterExport] } = await client.query('SELECT COUNT(*)::int AS count FROM "AuditLog" WHERE action = \'REGULATORY_REVIEW_EXPORT\'');
  if (afterExport.count !== beforeExport.count + 1) throw new Error('Review export did not create exactly one append-only audit record.');
  console.log('Fiscal HTTP authorization: 5 invoice negatives, 6 report-export negatives, 2 authorized exports, 1 export audit record passed.');
} finally {
  if (app) { app.kill(); await new Promise((resolve) => app.once('exit', resolve)); }
  if (sessionIds.length) await client.query('DELETE FROM "Session" WHERE "id" = ANY($1::text[])', [sessionIds]);
  if (tempUserId) await client.query('DELETE FROM "User" WHERE "id" = $1', [tempUserId]);
  await client.end();
}
