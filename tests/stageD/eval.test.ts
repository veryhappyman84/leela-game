import { describe, expect, it } from 'vitest';
import { runEvaluation, evalMarkdown } from '../../src/ai/eval/evaluate';
import { buildEvalScenarios } from '../../scripts/eval-scenarios';
import { makeCtx } from '../helpers';
import { deps } from './helpers';

describe('D9 synthetic evaluation framework', () => {
  it('valid mock answers pass everywhere; every injected fault is detected', async () => {
    const r = await runEvaluation(await buildEvalScenarios(makeCtx()), { deps });
    expect(r.scenarios.map((s) => s.id)).toEqual(['completed-with-change', 'incomplete-early-finish', 'unchanged-intent', 'no-final-intent', 'interim-in-progress']);
    expect(r.metrics.falsePositives).toBe(0);
    expect(r.metrics.validPassed).toBe(r.metrics.validCases);
    expect(r.metrics.faultsDetected).toBe(r.metrics.faultCases);
    for (const b of ['invalid_json', 'schema_violation', 'mechanics_only', 'unknown_reference', 'claims_change', 'leak']) {
      expect(r.metrics.perBehavior[b]?.cases, b).toBeGreaterThan(0);
    }
    expect(r.failures).toEqual([]);
    expect(evalMarkdown(r)).toContain('Ошибочные ответы обнаружены');
  }, 60_000);
});
