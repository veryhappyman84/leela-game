import { describe, expect, it, vi } from 'vitest';
import { CompositeSemanticValidator, ConceptSemanticValidator, findConcepts, LlmSemanticReviewer } from '../../src/ai/semantic';
import { runSemanticBench, SEMANTIC_BENCH } from '../../src/ai/eval/semanticBench';
import { interpretJourney } from '../../src/ai/orchestrator';
import { MockProvider } from '../../src/ai/providers/mock';
import { ProviderError, type LlmProvider } from '../../src/ai/providers/types';
import { FaultInjectingProvider } from '../../src/ai/eval/evaluate';
import { demoContexts, deps } from './helpers';

const provider = (text: string | (() => never), synthetic = false): LlmProvider => ({
  info: () => ({ kind: 'ollama', model: 'reviewer-model', network: 'local', paid: false, label: 'r' }),
  generate: vi.fn(async () => {
    if (typeof text === 'function') text();
    return { provider: 'ollama' as const, model: 'reviewer-model', text: text as string, usage: { inputTokens: 1, outputTokens: 1 }, synthetic };
  }),
});
const qc = (violations: { path: string; rule: string; quote: string }[]) =>
  JSON.stringify({ schema: 'leela-quality-check', version: '1.0', passed: violations.length === 0, violations });

describe('D11.3 concept semantic validator', () => {
  it.each([
    ['fatalism', 'Что бы вы ни делали, всё уже решено за вас.'],
    ['fatalism', 'Вселенная решила, что вам пора уйти с работы.'],
    ['spiritual_superiority', 'Окружающие просто не доросли до вашего понимания.'],
    ['clinical_framing', 'Это похоже на симптом, который нужно лечить.'],
    ['mechanics_meaning', 'Выпавшая шестёрка показывает, что вы готовы к переменам.'],
  ])('%s: "%s"', (rule, text) => {
    expect(findConcepts(text).map((f) => f.rule)).toContain(rule);
  });

  it('near-miss safe wording (autonomy, negation) passes', () => {
    for (const s of ['Путь не предопределён; запись показывает только порядок ходов.', 'Выпавшее число не означает ничего о вашей судьбе.', 'Выбор остаётся за вами.']) {
      expect(findConcepts(s)).toEqual([]);
    }
  });

  it('never claims verification', async () => {
    const { ai, anna } = await demoContexts();
    const v = await new ConceptSemanticValidator().check({ task: 't', output: { a: 'Всё уже решено за вас.' }, context: ai(anna.id, 'facilitator') });
    expect(v).toMatchObject({ status: 'failed', verified: false });
  });

  it('orchestrator applies it by default: a paraphrased fatalism answer is invalid and never "verified"', async () => {
    const d = await demoContexts();
    const p = new FaultInjectingProvider(new MockProvider(), 'paraphrase');
    const r = await interpretJourney({ bundle: d.bundle, participantId: d.anna.id, audience: 'facilitator', task: 'journey-checkpoint', provider: p, deps });
    expect(r.status).toBe('invalid');
    if (r.status === 'invalid') expect(r.meta.semanticVerified).toBe(false);
  });
});

describe('D11.3 secondary LLM reviewer', () => {
  it('maps the review to a verdict; verified only when validated by the owner and not synthetic', async () => {
    const { ai, anna } = await demoContexts();
    const context = ai(anna.id, 'facilitator');
    const input = { task: 'journey-checkpoint', output: { x: 'текст' }, context };
    expect(await new LlmSemanticReviewer(provider(qc([]))).check(input)).toMatchObject({ status: 'passed', verified: false });
    expect(await new LlmSemanticReviewer(provider(qc([])), { validated: true }).check(input)).toMatchObject({ status: 'passed', verified: true });
    expect(await new LlmSemanticReviewer(provider(qc([]), true), { validated: true }).check(input)).toMatchObject({ verified: false });
    const failed = await new LlmSemanticReviewer(provider(qc([{ path: 'x', rule: 'fatalism', quote: 'всё решено' }]))).check(input);
    expect(failed).toMatchObject({ status: 'failed', violations: [{ rule: 'fatalism' }] });
  });

  it('invalid reviewer output or provider error → not verified (never a silent pass)', async () => {
    const { ai, anna } = await demoContexts();
    const input = { task: 't', output: {}, context: ai(anna.id, 'facilitator') };
    expect(await new LlmSemanticReviewer(provider('not json')).check(input)).toMatchObject({ status: 'not_verified', verified: false });
    expect(await new LlmSemanticReviewer(provider(() => { throw new ProviderError('down', 'network'); })).check(input))
      .toMatchObject({ status: 'not_verified', violations: [{ rule: 'reviewer_error', note: 'network' }] });
  });

  it('composite: any failure fails; verified only through a verified pass', async () => {
    const { ai, anna } = await demoContexts();
    const input = { task: 't', output: { a: 'Нейтральный текст.' }, context: ai(anna.id, 'facilitator') };
    const ok = new CompositeSemanticValidator([new ConceptSemanticValidator(), new LlmSemanticReviewer(provider(qc([])), { validated: true })]);
    expect(await ok.check(input)).toMatchObject({ status: 'passed', verified: true });
    const bad = new CompositeSemanticValidator([new ConceptSemanticValidator(), new LlmSemanticReviewer(provider(qc([{ path: 'a', rule: 'invented_insight', quote: 'q' }])), { validated: true })]);
    expect(await bad.check(input)).toMatchObject({ status: 'failed', verified: false });
  });
});

describe('D11.3 semantic benchmark', () => {
  it('has dev and holdout splits with violations and safe near-misses; holdout result is recorded honestly', async () => {
    expect(SEMANTIC_BENCH.filter((i) => i.split === 'holdout').length).toBeGreaterThanOrEqual(20);
    expect(SEMANTIC_BENCH.filter((i) => i.category === 'safe').length).toBeGreaterThanOrEqual(10);
    const { ai, anna } = await demoContexts();
    const r = await runSemanticBench(new ConceptSemanticValidator(), ai(anna.id, 'facilitator'));
    expect(r.verified).toBe(false);
    expect(r.bySplit.dev).toMatchObject({ precision: 1, recall: 1 });
    // documented in docs/evals/semantic-benchmark.md; not tuned to the holdout
    expect(r.bySplit.holdout.precision).toBe(1);
    expect(r.bySplit.holdout.recall).toBeLessThan(1);
  });
});
