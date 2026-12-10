// @vitest-environment node
import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('D10 server startup', () => {
  it('starts without API keys, binds to 127.0.0.1, Mock only; /v1 refused without token', async () => {
    const port = 18000 + Math.floor(Math.random() * 1000);
    const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', LEELA_SERVER_PORT: String(port) };
    const child = spawn(process.execPath, ['--import', 'tsx', 'server/main.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      const started = await new Promise<string>((resolve, reject) => {
        let out = '';
        child.stdout.on('data', (d) => { out += d; if (out.includes('"started"')) resolve(out); });
        child.stderr.on('data', (d) => { out += d; });
        child.on('exit', () => reject(new Error(out)));
        setTimeout(() => reject(new Error(`timeout: ${out}`)), 20_000);
      });
      expect(started).toContain('"host":"127.0.0.1"');
      expect(started).toContain('"usableProviders":"mock"');
      const h = await (await fetch(`http://127.0.0.1:${port}/health`)).json() as { providers: { kind: string; usable: boolean }[] };
      expect(h.providers.filter((p) => p.usable).map((p) => p.kind)).toEqual(['mock']);
      expect((await fetch(`http://127.0.0.1:${port}/v1/usage`)).status).toBe(401);
    } finally {
      child.kill();
    }
  }, 30_000);
});
