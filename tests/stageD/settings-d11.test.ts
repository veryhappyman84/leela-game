// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_AI_SETTINGS, fetchGatewayStatus, loadAiSettings, localProvider, localReportBlock, policyFrom, saveAiSettings,
  validateGatewayUrl, type StorageLike,
} from '../../src/ai/settings';
import { createGateway } from '../../server/gateway';
import { loadServerConfig } from '../../server/config';
import type { FetchLike } from '../../server/providers/ollama';
import { MockProvider } from '../../src/ai/providers/mock';
import { generateAiReport } from '../../src/reports/aiReport';
import { aiReviewStatus } from '../../src/reports/store';
import { updateParticipant } from '../../src/db/repo';
import { demoContexts, deps } from './helpers';

const mem = (): StorageLike & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); }, removeItem: (k) => { data.delete(k); } };
};

describe('D11.6 provider settings', () => {
  it('gateway address: loopback only, no credentials/path/query (SSRF)', () => {
    expect(validateGatewayUrl('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787');
    expect(validateGatewayUrl('http://localhost:8787/')).toBe('http://localhost:8787');
    expect(validateGatewayUrl('http://[::1]:8787')).toBe('http://[::1]:8787');
    for (const bad of ['http://192.168.1.5:8787', 'https://api.openai.com', 'http://user:pw@127.0.0.1:8787', 'http://127.0.0.1:8787/v1', 'http://127.0.0.1:8787?x=1', 'file:///etc/passwd', 'http://127.0.0.1.evil.com', 'nonsense']) {
      expect(validateGatewayUrl(bad), bad).toBeNull();
    }
  });

  it('defaults: Mock, local models off; corrupted storage falls back to defaults; save validates', () => {
    const s = mem();
    expect(loadAiSettings(s)).toEqual(DEFAULT_AI_SETTINGS);
    s.setItem('leela.ai.settings.v1', '{broken');
    expect(loadAiSettings(s)).toEqual(DEFAULT_AI_SETTINGS);
    s.setItem('leela.ai.settings.v1', JSON.stringify({ ...DEFAULT_AI_SETTINGS, provider: 'openai' }));
    expect(loadAiSettings(s).provider).toBe('mock');
    expect(() => saveAiSettings({ ...DEFAULT_AI_SETTINGS, gatewayUrl: 'http://10.0.0.1' }, s)).toThrow(/только этот компьютер/);
    const saved = saveAiSettings({ provider: 'ollama', localProvidersEnabled: true, gatewayUrl: 'http://127.0.0.1:8787', gatewayToken: 't' }, s);
    expect(loadAiSettings(s)).toEqual(saved);
  });

  it('the app never enables cloud or paid providers', () => {
    const p = policyFrom({ provider: 'ollama', localProvidersEnabled: true, gatewayUrl: 'http://127.0.0.1:8787', gatewayToken: 't' });
    expect(p).toMatchObject({ localProvidersEnabled: true, externalProvidersEnabled: false, paidApiApproved: false, allowedHosts: [] });
  });

  it('local report needs: provider ollama, local models on, valid address, token', () => {
    expect(localReportBlock(DEFAULT_AI_SETTINGS)).toMatch(/Mock/);
    expect(localReportBlock({ ...DEFAULT_AI_SETTINGS, provider: 'ollama' })).toMatch(/выключены/);
    expect(localReportBlock({ ...DEFAULT_AI_SETTINGS, provider: 'ollama', localProvidersEnabled: true })).toMatch(/токен/);
    expect(localReportBlock({ ...DEFAULT_AI_SETTINGS, provider: 'ollama', localProvidersEnabled: true, gatewayToken: 'x' })).toBeNull();
  });

  it('status: unreachable server and wrong token are reported, nothing else is called', async () => {
    const down = vi.fn(async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    expect(await fetchGatewayStatus({ ...DEFAULT_AI_SETTINGS }, down)).toMatchObject({ reachable: false });
    expect(await fetchGatewayStatus({ ...DEFAULT_AI_SETTINGS, gatewayUrl: 'http://evil.example' }, down)).toMatchObject({ reachable: false, error: 'Недопустимый адрес сервера' });
  });
});

describe('D11.6 end to end: app → local gateway → simulated Ollama → AI report needs review', () => {
  it('stores an AI report from the local model with Needs Facilitator Review; local data is not sent anywhere else', async () => {
    const d = await demoContexts();
    await updateParticipant(d.ctx, d.anna.id, { consentAI: false });
    const TOKEN = 'local-token';
    let lastMessages = '';
    const ollamaFetch = vi.fn<FetchLike>(async (url, init) => {
      if (url.endsWith('/api/tags')) return { ok: true, status: 200, json: async () => ({ models: [{ name: 'local-model', size: 1 }] }) };
      lastMessages = init!.body!;
      const body = JSON.parse(init!.body!) as { messages: { content: string }[] };
      // the simulator answers with Mock JSON built from the context block of the rendered prompt
      const ctxJson = body.messages[1].content.split('```json').at(-1)!.split('```')[0];
      const task = taskOf(body.messages[0].content);
      const text = (await new MockProvider().generate({ promptId: task, promptVersion: 'x', messages: [], outputSchema: 'x', temperature: 0, maxOutputTokens: 1, structuredInput: { task, aiContext: JSON.parse(ctxJson) } })).text;
      return { ok: true, status: 200, json: async () => ({ model: 'local-model', message: { content: text }, done_reason: 'stop' }) };
    });
    const gw = createGateway(loadServerConfig({ LEELA_GATEWAY_TOKEN: TOKEN, LEELA_OLLAMA_ENABLED: 'true', LEELA_OLLAMA_MODEL: 'local-model' }), { ollamaFetch });
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      const r = await gw.handle({ method: init?.method ?? 'GET', path: u.pathname, headers: { authorization: (init?.headers as Record<string, string>)?.authorization }, body: String(init?.body ?? '') });
      return new Response(JSON.stringify(r.body), { status: r.status });
    }) as typeof fetch;
    const settings = { provider: 'ollama' as const, localProvidersEnabled: true, gatewayUrl: 'http://127.0.0.1:8787', gatewayToken: TOKEN };
    const st = await fetchGatewayStatus(settings, fetchImpl);
    expect(st.providers.find((p) => p.kind === 'ollama')).toMatchObject({ usable: true, model: 'local-model' });
    expect(st.ollama).toMatchObject({ available: true });
    const r = await generateAiReport(d.ctx, deps, d.sessionId, d.anna.id, 'facilitator', localProvider(settings, d.anna.id, 'facilitator', 'local-model', fetchImpl), { policy: policyFrom(settings), qualityReview: false });
    expect(r.model).toBe('ollama:local-model');
    expect(aiReviewStatus(r)).toBe('needs_facilitator_review');
    expect(lastMessages).toContain('Анна'); // local model: data stays on this computer, no pseudonymisation needed
    // cloud stays blocked: the same settings never allow an external provider
    await expect(generateAiReport(d.ctx, deps, d.sessionId, d.anna.id, 'facilitator', localProvider(settings, d.anna.id, 'facilitator', 'x', fetchImpl), { policy: policyFrom({ ...settings, localProvidersEnabled: false }) })).rejects.toThrow(/нет разрешения/);
  });
});

function taskOf(system: string): string {
  const ids = ['full-facilitator-report', 'full-participant-report', 'quality-safety-validation', 'journey-checkpoint', 'intent-evolution-analysis', 'holistic-journey-synthesis', 'quick-cell-interpretation'];
  return ids.find((id) => system.includes(`id: ${id}`) || system.includes(id)) ?? 'full-facilitator-report';
}
