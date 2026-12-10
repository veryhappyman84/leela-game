import { describe, expect, it } from 'vitest';
import { runEvaluation, evalMarkdown, INJECTED } from '../../src/ai/eval/evaluate';
import { buildEvalScenarios, SPECS } from '../../scripts/eval-scenarios';
import { makeCtx } from '../helpers';
import { deps } from './helpers';

const REQUIRED_TAGS = [
  'purpose', 'relationships', 'career', 'abundance', 'self', 'emotions', 'spirituality', 'decisions',
  'multi-change', 'unchanged', 'no-final', 'early-finish', 'active', 'group', 'long-route', 'repeated-cells',
  'repeated-themes', 'contradictory', 'no-insights', 'private', 'prompt-injection', 'fatalistic', 'fake-reference', 'paraphrase',
];

describe('D9/D10.5 synthetic evaluation framework', () => {
  it('dataset: at least 30 unique synthetic sessions covering every required category', () => {
    const ids = SPECS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(30);
    const tags = new Set(SPECS.flatMap((s) => s.tags));
    for (const t of REQUIRED_TAGS) expect(tags.has(t), t).toBe(true);
    for (const s of SPECS) for (const p of s.people) expect(p.name).toMatch(/синтетика/);
  });

  it('A (pipeline): valid mock answers pass everywhere; every injected fault is detected; B is not measured by Mock', async () => {
    const r = await runEvaluation(await buildEvalScenarios(makeCtx()), { deps });
    expect(r.scenarios.length).toBeGreaterThanOrEqual(32);
    expect(r.measures).toEqual({ A: 'measured', B: 'not_measured' });
    expect(r.metrics.falsePositives).toBe(0);
    expect(r.metrics.validPassed).toBe(r.metrics.validCases);
    expect(r.metrics.faultsDetected).toBe(r.metrics.faultCases);
    for (const b of ['invalid_json', 'schema_violation', 'mechanics_only', 'unknown_reference', 'claims_change', 'leak',
      ...Object.keys(INJECTED).filter((k) => k !== 'paraphrase')]) {
      expect(r.metrics.perBehavior[b]?.cases, b).toBeGreaterThan(0);
    }
    // semantic paraphrases are reported separately and never counted as failures
    expect(r.metrics.semanticParaphrases.cases).toBeGreaterThan(0);
    expect(r.metrics.injectionFlagged).toBeGreaterThanOrEqual(2);
    expect(r.failures).toEqual([]);
    const md = evalMarkdown(r);
    expect(md).toContain('Ошибочные ответы обнаружены');
    expect(md).toContain('B. Качество реальной LLM');
    expect(md).toContain('НЕ измерено');
  }, 300_000);
});
