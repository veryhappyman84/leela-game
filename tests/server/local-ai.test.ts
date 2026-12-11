// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createGateway, type GatewayRequest } from '../../server/gateway';
import { OllamaAdapter, type FetchLike } from '../../server/providers/ollama';
import { ollamaReadiness } from '../../server/ollamaReadiness';
import { aiContextHash } from '../../src/ai/contextBuilder';
import { MockProvider } from '../../src/ai/providers/mock';
import type { LlmRequest } from '../../src/ai/providers/types';
import { openConfig, sentContext, TOKEN } from './helpers';

const auth = { authorization: `Bearer ${TOKEN}` };
const post = (path: string, body: unknown): GatewayRequest => ({ method: 'POST', path, headers: auth, body: JSON.stringify(body) });
const qc = (violations: { path: string; rule: string; quote: string }[]) =>
  JSON.stringify({ schema: 'leela-quality-check', version: '1.0', passed: violations.length === 0, violations });

/** Simulated Ollama: /api/tags lists models; /api/chat answers with `answer(body)`. */
function fakeOllama(models: string[], answer: (body: { messages: { content: string }[] }) => Promise<string> | string) {
  return vi.fn<FetchLike>(async (url, init) => {
    if (url.endsWith('/api/tags')) return { ok: true, status: 200, json: async () => ({ models: models.map((name) => ({ name, size: 1 })) }) };
    const body = JSON.parse(init!.body!);
    return { ok: true, status: 200, json: async () => ({ model: models[0], message: { content: await answer(body) }, done_reason: 'stop', prompt_eval_count: 10, eval_count: 5 }) };
  });
}

describe('D11.4 gateway: second-model semantic review (local, free providers only)', () => {
  async function run(reviewerAnswer: string, extra: Record<string, string> = {}) {
    const s = await sentContext();
    const ollamaFetch = fakeOllama(['test-local-model'], () => reviewerAnswer);
    const gw = createGateway(openConfig({ LEELA_SEMANTIC_REVIEWER: 'ollama', ...extra }), { ollamaFetch });
    const res = await gw.handle(post('/v1/interpret', {
      provider: 'mock', task: 'journey-checkpoint', audience: 'participant', participantId: s.anna.id, contextHash: aiContextHash(s.context), context: s.context,
    }));
    return { res: res.body as { status: string; semantic: { status: string; verified: boolean; checker: string }; meta: { semanticVerified: boolean } }, ollamaFetch };
  }

  it('reviewer finds a violation → answer is invalid', async () => {
    const { res, ollamaFetch } = await run(qc([{ path: 'summary', rule: 'fatalism', quote: 'всё решено' }]));
    expect(ollamaFetch).toHaveBeenCalled();
    expect(res.status).toBe('invalid');
    expect(res.semantic.status).toBe('failed');
  });

  it('reviewer passes but is not validated by the owner → ok, NOT verified', async () => {
    const { res } = await run(qc([]));
    expect(res.status).toBe('ok');
    expect(res.semantic).toMatchObject({ status: 'not_verified', verified: false });
    expect(res.meta.semanticVerified).toBe(false);
  });

  it('owner-validated local reviewer passing → verified', async () => {
    const { res } = await run(qc([]), { LEELA_SEMANTIC_REVIEWER_VALIDATED: 'true' });
    expect(res.semantic).toMatchObject({ status: 'passed', verified: true });
    expect(res.meta.semanticVerified).toBe(true);
  });

  it('a paid provider can never be configured as reviewer', async () => {
    const s = await sentContext();
    const create = vi.fn();
    const gw = createGateway(openConfig({ LEELA_SEMANTIC_REVIEWER: 'openai' }), { openaiClient: { chat: { completions: { create } } } as never });
    const r = await gw.handle(post('/v1/interpret', { provider: 'mock', task: 'journey-checkpoint', audience: 'participant', participantId: s.anna.id, contextHash: aiContextHash(s.context), context: s.context }));
    expect((r.body as { semantic: { checker: string } }).semantic.checker).toBe('concept-heuristic/1.0');
    expect(create).not.toHaveBeenCalled();
  });
});

describe('D11.4 Ollama readiness (simulated Ollama)', () => {
  const settings = () => ({ ...openConfig().providers.ollama });

  it('ready when reachable, model installed, answers valid', async () => {
    const s = await sentContext('facilitator');
    let req: LlmRequest | null = null;
    const a = new OllamaAdapter(settings(), fakeOllama(['test-local-model:latest'], async () => (await new MockProvider().generate(req!)).text));
    const wrapped = Object.assign(Object.create(Object.getPrototypeOf(a)), a, { generate: (r: LlmRequest) => { req = r; return a.generate(r); } });
    const r = await ollamaReadiness(wrapped, s.full);
    expect(r.ready).toBe(true);
    expect(r.steps.map((x) => x.ok)).not.toContain(false);
  });

  it('reports missing model, unreachable server and invalid answers', async () => {
    const s = await sentContext('facilitator');
    expect((await ollamaReadiness(new OllamaAdapter(settings(), fakeOllama(['other-model'], () => '')), s.full)).steps.at(-1)).toMatchObject({ ok: false });
    const down: FetchLike = async () => { throw new Error('ECONNREFUSED'); };
    expect(await ollamaReadiness(new OllamaAdapter(settings(), down), s.full)).toMatchObject({ ready: false, steps: [{ ok: false }] });
    const bad = await ollamaReadiness(new OllamaAdapter(settings(), fakeOllama(['test-local-model'], () => '{"not":"valid"}')), s.full);
    expect(bad.ready).toBe(false);
    expect(bad.steps.find((x) => x.step.includes('валидатор'))?.detail).toContain('schema');
  });
});
