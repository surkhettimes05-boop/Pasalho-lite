import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';

// A local synthetic protocol. These scenarios and fields are not IRD CBMS fields.
export async function startMockCbmsServer({ token = randomBytes(32).toString('hex') } = {}) {
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/mock/cbms') {
      res.writeHead(404).end();
      return;
    }
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 4096) { res.writeHead(413).end(); return; }
    }
    if (req.headers['x-mock-token'] !== token) {
      res.writeHead(401).end(JSON.stringify({ outcome: 'REJECTED' }));
      return;
    }
    let parsed;
    try { parsed = JSON.parse(body); } catch { res.writeHead(400).end(); return; }
    if (typeof parsed.invoiceId !== 'string' || !/^[a-f0-9]{64}$/.test(parsed.documentSha256) ||
        typeof parsed.requestKey !== 'string' || Object.keys(parsed).sort().join(',') !== 'documentSha256,invoiceId,requestKey') {
      res.writeHead(400).end();
      return;
    }
    requests.push({ requestKey: parsed.requestKey, invoiceId: parsed.invoiceId });
    const scenario = req.headers['x-mock-scenario'];
    if (scenario === 'DROP') { req.socket.destroy(); return; }
    if (scenario === 'TIMEOUT') { setTimeout(() => res.end(), 2000); return; }
    if (scenario === 'AUTH') { res.writeHead(401).end('{}'); return; }
    if (scenario === 'DUPLICATE') { res.writeHead(409).end('{}'); return; }
    if (scenario === 'REJECT') { res.writeHead(422).end(JSON.stringify({ outcome: 'REJECTED', code: 'MOCK_REJECTED' })); return; }
    if (scenario === 'MALFORMED') { res.writeHead(200).end('not-json'); return; }
    if (scenario === 'ERROR') { res.writeHead(503).end('{}'); return; }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ outcome: 'ACKNOWLEDGED', code: 'MOCK_OK' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return { endpoint: `http://127.0.0.1:${address.port}/mock/cbms`, token, requests,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) };
}

if (process.argv[1]?.endsWith('mock-cbms-server.mjs')) {
  const mock = await startMockCbmsServer();
  console.log(`Synthetic mock listening at ${mock.endpoint}; token is generated in memory and never printed.`);
}
