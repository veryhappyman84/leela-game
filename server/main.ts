/**
 * LEELA AI gateway — local server. Run: npm run server
 * Binds to 127.0.0.1 only. Starts without any API keys (Mock only).
 * Not for public deployment without separate approval.
 */
import { createServer } from 'node:http';
import { loadServerConfig } from './config';
import { createGateway } from './gateway';
import { MemoryConsentStore, SqliteConsentStore } from './consent';

const cfg = loadServerConfig();
// D11.2: consents persist in SQLite (survive restarts) unless LEELA_CONSENT_DB=memory.
const consents = cfg.consents.path === 'memory'
  ? new MemoryConsentStore({ ttlHours: cfg.consents.ttlHours })
  : await SqliteConsentStore.open(cfg.consents.path, { ttlHours: cfg.consents.ttlHours });
const gw = createGateway(cfg, { consents });
/** Origins of the app allowed to call the gateway from a browser (no wildcard). */
const origins = new Set((process.env.LEELA_ALLOWED_ORIGINS ?? 'http://localhost:5173,http://localhost:4173').split(',').map((s) => s.trim()).filter(Boolean));

const server = createServer((req, res) => {
  const origin = req.headers.origin;
  if (origin && origins.has(origin)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'origin');
    res.setHeader('access-control-allow-headers', 'authorization, content-type');
    res.setHeader('access-control-allow-methods', 'GET, POST');
  }
  if (req.method === 'OPTIONS') { res.writeHead(origin && origins.has(origin) ? 204 : 403); res.end(); return; }
  const ctrl = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ctrl.abort(); });
  const chunks: Buffer[] = [];
  let size = 0;
  let tooLarge = false;
  req.on('data', (c: Buffer) => {
    size += c.length;
    if (size > cfg.maxBodyBytes) { tooLarge = true; req.destroy(); return; }
    chunks.push(c);
  });
  req.on('end', async () => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(JSON.stringify(body));
    };
    if (tooLarge) return send(413, { error: { code: 'too_large', message: 'Запрос слишком большой' } });
    const r = await gw.handle({
      method: req.method ?? 'GET', path: req.url ?? '/', body: Buffer.concat(chunks).toString('utf8'),
      headers: { authorization: req.headers.authorization }, clientKey: req.socket.remoteAddress ?? 'unknown', signal: ctrl.signal,
    });
    send(r.status, r.body);
  });
  req.on('error', () => { if (!res.headersSent) { res.writeHead(400); res.end(); } });
});

const shutdown = () => server.close(() => { consents.close(); process.exit(0); });
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(cfg.port, cfg.host, () => {
  const usable = gw.registry.status().filter((p) => p.usable).map((p) => p.kind).join(', ') || 'нет';
  console.log(JSON.stringify({ event: 'started', host: cfg.host, port: cfg.port, usableProviders: usable, gatewayTokenConfigured: cfg.gatewayToken !== null, consentStore: cfg.consents.path === 'memory' ? 'memory' : 'sqlite' }));
});
