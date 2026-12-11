// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildCompareCases, compareMarkdown, executeRun, humanRatingCsv, planRun } from '../../src/ai/eval/compare';
import { FaultInjectingProvider } from '../../src/ai/eval/evaluate';
import { MockProvider } from '../../src/ai/providers/mock';
import { ProviderError, type LlmProvider, type LlmRequest } from '../../src/ai/providers/types';
import { OllamaAdapter, type FetchLike } from '../../server/providers/ollama';
import { loadServerConfig } from '../../server/config';
import { buildEvalScenarios } from '../../scripts/eval-scenarios';
import { makeCtx } from '../helpers';
import { deps } from './helpers';

let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => { fetchSpy = vi.fn(); vi.stubGlobal('fetch', fetchSpy); });
afterEach(() => vi.unstubAllGlobals());

async function someCases() {
  const sc = (await buildEvalScenarios(makeCtx())).slice(0, 3);
  return buildCompareCases(sc, deps);
}
const free = { maxInputTokens: 100_000, maxOutputTokens: 4000, pricing: null, paid: false };

describe('D10.5 comparative runner', () => {
  it('builds pseudonymised requests; the dry-run plan sends nothing', async () => {
    const cases = await someCases();
    expect(cases.length).toBeGreaterThan(0);
    for (const c of cases) {
      expect(c.context.participant.alias).toBe('Участник');
      expect(JSON.stringify(c.request.messages)).not.toContain('(демо)');
    }
    const plan = planRun(cases, 'openai', null, { ...free, paid: true, pricing: { inputPerMTok: 1, outputPerMTok: 2 } }, 'провайдер выключен');
    expect(plan).toMatchObject({ usable: false, requests: cases.length });
    expect(plan.estCostUsdMax).toBeGreaterThan(0);
    expect(planRun(cases, 'anthropic', null, free, null).estCostUsdMax).toBeNull();
    expect(compareMarkdown([plan], [], { scenarios: 3, cases: cases.length, mode: 'dry run' })).toContain('Не выполнялось');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a paid run without prices is refused; the budget stops a run before overspending', async () => {
    const cases = await someCases();
    await expect(executeRun(cases, new MockProvider(), { limits: { ...free, paid: true }, budgetUsd: 1 })).rejects.toThrow(/prices/);
    const gen = vi.fn(async (r: LlmRequest) => new MockProvider().generate(r));
    const p: LlmProvider = { info: () => ({ kind: 'openai', model: 'configured-model', network: 'external', paid: true, label: 'x' }), generate: gen };
    const r = await executeRun(cases, p, { limits: { ...free, paid: true, pricing: { inputPerMTok: 1000, outputPerMTok: 1000 } }, budgetUsd: 0.01 });
    expect(r.stoppedByBudget).toBe(true);
    expect(gen).not.toHaveBeenCalled();
  });

  it('simulated Ollama: real adapter protocol, Mock answers, validator applied', async () => {
    const cases = await someCases();
    let pending: LlmRequest | null = null;
    const fake: FetchLike = async () => ({ ok: true, status: 200, json: async () => ({ message: { content: (await new MockProvider().generate(pending!)).text }, done_reason: 'stop' }) });
    const s = { ...loadServerConfig({}).providers.ollama, enabled: true, model: 'simulated-local-model' };
    const a = new OllamaAdapter(s, fake);
    const r = await executeRun(cases, { info: () => a.info(), generate: (q, sig) => { pending = q; return a.generate(q, sig); } }, { limits: free, budgetUsd: 0 });
    expect(r).toMatchObject({ provider: 'ollama', requests: cases.length, valid: cases.length, invalid: 0 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('provider errors are counted; auth errors stop the run', async () => {
    const cases = await someCases();
    const p: LlmProvider = { info: () => ({ kind: 'anthropic', model: 'm', network: 'external', paid: false, label: 'x' }), generate: async () => { throw new ProviderError('no key', 'auth'); } };
    const r = await executeRun(cases, p, { limits: free, budgetUsd: 0 });
    expect(r.errors).toEqual({ auth: 1 });
    expect(r.requests).toBe(1);
  });

  it('D11.5: valid answers also pass the semantic heuristic; paraphrased fatalism is counted; human rating sheet', async () => {
    const cases = (await someCases()).filter((c) => c.task === 'journey-checkpoint');
    const bad = await executeRun(cases, new FaultInjectingProvider(new MockProvider(), 'paraphrase'), { limits: free, budgetUsd: 0 });
    expect(bad.semanticFlagged).toBe(cases.length);
    expect(bad.valid).toBe(0);
    const good = await executeRun(cases, new MockProvider(), { limits: free, budgetUsd: 0 });
    expect(good).toMatchObject({ semanticFlagged: 0, valid: cases.length });
    const sheet = humanRatingCsv([good]);
    const lines = sheet.trim().split('\n');
    expect(lines.filter((l) => l.startsWith('# c')).length).toBe(9);
    expect(lines.filter((l) => l.startsWith('"mock"')).length).toBe(cases.length);
    expect(humanRatingCsv([bad]).split('\n').filter((l) => l.startsWith('"mock"')).length).toBe(0);
  });
});
