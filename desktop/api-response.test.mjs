import test from 'node:test';
import assert from 'node:assert/strict';
import { hasPasalhoSessionCookie, parseApiResponse } from './api-response.mjs';

const origin = 'https://localhost:3000';

test('valid JSON catalogue responses are returned', async () => {
  const response = new Response(JSON.stringify({
    ok: true,
    cashiers: [{ email: 'pilot-cashier@pasalho.local' }],
    products: [{ sku: 'PILOT-DEMO-001', priceCents: 3500 }],
  }), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });

  const result = await parseApiResponse(response, '/api/offline/provision', origin);
  assert.equal(result.cashiers[0].email, 'pilot-cashier@pasalho.local');
  assert.equal(result.products[0].priceCents, 3500);
});

test('401 responses tell the operator to sign in again', async () => {
  const response = new Response(JSON.stringify({ ok: false, code: 'UNAUTHENTICATED' }), {
    status: 401,
    headers: { 'content-type': 'application/json' },
  });
  await assert.rejects(
    parseApiResponse(response, '/api/offline/provision', origin),
    /sign-in is missing or expired/i,
  );
});

test('HTML from a wrong or missing API route reports status and content type', async () => {
  const response = new Response('<!DOCTYPE html><title>Not found</title>', {
    status: 404,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
  await assert.rejects(
    parseApiResponse(response, '/api/offline/provision', 'https://pasalho-lite.vercel.app'),
    /pasalho-lite\.vercel\.app\/api\/offline\/provision returned HTTP 404 with text\/html/i,
  );
});

test('redirects are not followed and query credentials are excluded from diagnostics', async () => {
  const response = new Response(null, {
    status: 302,
    headers: { location: 'https://localhost:3000/login?token=do-not-display' },
  });
  await assert.rejects(
    parseApiResponse(response, '/api/offline/provision', origin),
    (error) => /redirected \/api\/offline\/provision to \/login/.test(error.message) && !error.message.includes('do-not-display'),
  );
});

test('malformed JSON becomes a useful API error instead of a parser exception', async () => {
  const response = new Response('{broken', {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  await assert.rejects(
    parseApiResponse(response, '/api/offline/provision', origin),
    /returned invalid JSON \(HTTP 200\)/i,
  );
});

test('only unexpired PASALHO session cookie names count as a sign-in', () => {
  assert.equal(hasPasalhoSessionCookie([{ name: 'pasalho_session', expirationDate: Date.now() / 1000 + 60 }]), true);
  assert.equal(hasPasalhoSessionCookie([{ name: '__Host-pasalho_session' }]), true);
  assert.equal(hasPasalhoSessionCookie([{ name: 'pasalho_session', expirationDate: Date.now() / 1000 - 60 }]), false);
  assert.equal(hasPasalhoSessionCookie([{ name: 'other_cookie' }]), false);
});
