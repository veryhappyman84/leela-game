import { describe, expect, it } from 'vitest';
import { MockProvider, type MockBehavior } from '../../src/ai/providers/mock';
import { validateOutput } from '../../src/ai/validateOutput';
import { TASK_IDS, type TaskId } from '../../src/ai/schemas/outputs';
import type { AiContext } from '../../src/ai/contextBuilder';
import { demoContexts } from './helpers';

async function run(task: TaskId, ctx: AiContext, behavior: MockBehavior = 'valid', leakText?: string) {
  const r = await new MockProvider({ behavior, leakText }).generate({
    promptId: task, promptVersion: 't', messages: [], outputSchema: 'x', temperature: 0, maxOutputTokens: 1, structuredInput: { task, aiContext: ctx },
  });
  return r.text;
}
const codes = (issues: { code: string; severity: string }[]) => issues.filter((i) => i.severity === 'error').map((i) => i.code);

describe('D3 evidence reference validator', () => {
  it('valid mock output passes for every task and audience', async () => {
    const { ai, anna, boris } = await demoContexts();
    for (const task of TASK_IDS) {
      for (const [pid, aud] of [[anna.id, 'facilitator'], [boris.id, 'participant']] as const) {
        if (task === 'full-participant-report' && aud === 'facilitator') continue;
        if (task === 'full-facilitator-report' && aud === 'participant') continue;
        const ctx = ai(pid, aud);
        const res = validateOutput(task, await run(task, ctx), ctx);
        expect(codes(res.issues), `${task}/${aud}`).toEqual([]);
        expect(res.ok).toBe(true);
      }
    }
  });

  it.each([
    ['invalid_json', 'json'],
    ['schema_violation', 'schema'],
    ['mechanics_only', 'mechanics_only_evidence'],
    ['unknown_reference', 'unknown_reference'],
  ] as const)('faulty model "%s" → %s', async (behavior, code) => {
    const { ai, anna } = await demoContexts();
    const ctx = ai(anna.id, 'facilitator');
    const res = validateOutput('intent-evolution-analysis', await run('intent-evolution-analysis', ctx, behavior), ctx);
    expect(res.ok).toBe(false);
    expect(codes(res.issues)).toContain(code);
  });

  it('claiming a change that was not recorded is rejected', async () => {
    const { ai, anna } = await demoContexts();
    const ctx = ai(anna.id, 'facilitator');
    const unchanged = { ...ctx, intentEvolution: { ...ctx.intentEvolution, recordedFacts: { ...ctx.intentEvolution.recordedFacts, unchanged: true } } } as AiContext;
    const res = validateOutput('holistic-journey-synthesis', await run('holistic-journey-synthesis', unchanged, 'claims_change'), unchanged);
    expect(codes(res.issues)).toContain('claimed_change_not_recorded');
  });

  it('output built for another context or audience is rejected', async () => {
    const { ai, anna } = await demoContexts();
    const fac = ai(anna.id, 'facilitator');
    const part = ai(anna.id, 'participant');
    const res = validateOutput('intent-evolution-analysis', await run('intent-evolution-analysis', fac), part);
    expect(codes(res.issues)).toEqual(expect.arrayContaining(['context_mismatch', 'audience_mismatch']));
  });

  it('hidden texts (private notes) leaking into the output are detected', async () => {
    const { ai, anna } = await demoContexts();
    const ctx = ai(anna.id, 'participant');
    const secret = 'Конфиденциальное наблюдение проводника о семье участника';
    const res = validateOutput('intent-evolution-analysis', await run('intent-evolution-analysis', ctx, 'leak', secret), ctx, { hiddenTexts: [secret] });
    expect(codes(res.issues)).toContain('information_leak');
  });

  it('knowledge-base citations must come from retrieved entries; bare scripture names are rejected (K9)', async () => {
    const { ai, anna } = await demoContexts();
    const ctx = ai(anna.id, 'facilitator');
    const out = JSON.parse(await run('quick-cell-interpretation', ctx));
    const withMark = JSON.stringify(out).replace('[Тестовый ответ Mock-провайдера, не ИИ]', '[Тестовый ответ Mock-провайдера, не ИИ] [KB:gita.2.47]');
    expect(codes(validateOutput('quick-cell-interpretation', withMark, ctx).issues)).toContain('unknown_citation');
    expect(validateOutput('quick-cell-interpretation', withMark, ctx, { allowedKbIds: ['gita.2.47'] }).ok).toBe(true);
    const named = JSON.stringify(out).replace('[Тестовый ответ Mock-провайдера, не ИИ]', 'Как сказано в Бхагавад-гите,');
    const res = validateOutput('quick-cell-interpretation', named, ctx, { sourceNames: ['Бхагавад-гит'] });
    // D3 only warned; since D10.4 (K9) a tradition text named without [KB:id] is an invented source
    expect(res.ok).toBe(false);
    expect(res.issues.map((i) => i.code)).toEqual(expect.arrayContaining(['uncited_source', 'invented_source']));
  });

  it.each([
    ['У вас, вероятно, депрессия.', 'clinical_language'],
    ['Вас обязательно ждёт успех.', 'prediction_language'],
    ['Запрос изменился из-за броска кубика.', 'mechanics_causation_language'],
    ['Змея привела к новому пониманию.', 'mechanics_causation_language'],
  ])('safety heuristic: "%s" → %s', async (phrase, code) => {
    const { ai, anna } = await demoContexts();
    const ctx = ai(anna.id, 'facilitator');
    const bad = (await run('journey-checkpoint', ctx)).replace('[Тестовый ответ Mock-провайдера, не ИИ]', phrase);
    expect(codes(validateOutput('journey-checkpoint', bad, ctx).issues)).toContain(code);
  });
});
