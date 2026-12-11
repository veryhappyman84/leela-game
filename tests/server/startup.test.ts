// @vitest-environment node
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'leela-startup-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function start(extra: Record<string, string>): Promise<{ child: ChildProcess; port: number; out: string }> {
  const port = 18000 + Math.floor(Math.random() * 1000);
  const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', LEELA_SERVER_PORT: String(port), LEELA_CONSENT_DB: join(dir, 'consents.sqlite'), ...extra };
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/main.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = await new Promise<string>((resolve, reject) => {
    let o = '';
    child.stdout!.on('data', (d) => { o += d; if (o.includes('"started"')) resolve(o); });
    child.stderr!.on('data', (d) => { o += d; });
    child.on('exit', () => reject(new Error(o)));
    setTimeout(() => reject(new Error(`timeout: ${o}`)), 20_000);
  });
  return { child, port, out };
}
const stop = (c: ChildProcess) => new Promise<void>((r) => { c.on('exit', () => r()); c.kill('SIGTERM'); });

describe('D10/D11.2 server startup', () => {
  it('starts without API keys, binds to 127.0.0.1, Mock only; /v1 refused without token', async () => {
    const { child, port, out } = await start({});
    try {
      expect(out).toContain('"host":"127.0.0.1"');
      expect(out).toContain('"usableProviders":"mock"');
      expect(out).toContain('"consentStore":"sqlite"');
      const h = await (await fetch(`http://127.0.0.1:${port}/health`)).json() as { providers: { kind: string; usable: boolean }[] };
      expect(h.providers.filter((p) => p.usable).map((p) => p.kind)).toEqual(['mock']);
      expect((await fetch(`http://127.0.0.1:${port}/v1/usage`)).status).toBe(401);
    } finally {
      await stop(child);
    }
  }, 30_000);

  it('K13: a consent survives a server restart; revocation persists too', async () => {
    const TOKEN = 'test-token-1234567890';
    const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
    let s = await start({ LEELA_GATEWAY_TOKEN: TOKEN });
    let id: string;
    try {
      const r = await fetch(`http://127.0.0.1:${s.port}/v1/consents`, { method: 'POST', headers: auth, body: JSON.stringify({ participantId: 'p-1', provider: 'ollama', audience: 'participant', contextHash: 'a'.repeat(64) }) });
      expect(r.status).toBe(201);
      id = ((await r.json()) as { consentId: string }).consentId;
    } finally { await stop(s.child); }
    s = await start({ LEELA_GATEWAY_TOKEN: TOKEN });
    try {
      const g = await (await fetch(`http://127.0.0.1:${s.port}/v1/consents/${id}`, { headers: auth })).json() as { consent: { revokedAt: null | string }; audit: { action: string }[] };
      expect(g.consent.revokedAt).toBeNull();
      expect(g.audit.map((a) => a.action)).toEqual(['grant']);
      expect((await fetch(`http://127.0.0.1:${s.port}/v1/consents/${id}/revoke`, { method: 'POST', headers: auth, body: '{}' })).status).toBe(200);
    } finally { await stop(s.child); }
    s = await start({ LEELA_GATEWAY_TOKEN: TOKEN });
    try {
      const g = await (await fetch(`http://127.0.0.1:${s.port}/v1/consents/${id}`, { headers: auth })).json() as { consent: { revokedAt: null | string } };
      expect(g.consent.revokedAt).not.toBeNull();
    } finally { await stop(s.child); }
  }, 90_000);
});
