import type { SessionBundle } from '../../db/repo';
import type { ReportAudience } from '../../domain/model';
import type { ContextDeps } from '../../reports/journeyContext';
import { buildJourneyContext } from '../../reports/journeyContext';
import { buildAiContext } from '../contextBuilder';
import { interpretJourney } from '../orchestrator';
import type { AiPolicy } from '../policy';
import { hiddenTextsFor } from '../privacy';
import { MockProvider, type MockBehavior } from '../providers/mock';
import type { LlmProvider } from '../providers/types';
import type { TaskId } from '../schemas/outputs';
import type { IssueCode } from '../validateOutput';

/**
 * Stage D9: synthetic evaluation framework.
 * Runs every scenario × audience × task through the orchestrator and measures
 * (1) whether valid answers pass all checks and (2) whether deliberately faulty
 * answers are caught by the validators. Synthetic data only; Mock by default.
 */

export interface EvalScenario {
  id: string;
  description: string;
  bundle: SessionBundle;
  participantId: string;
  audiences: ReportAudience[];
}

export interface EvalCase {
  scenario: string;
  audience: ReportAudience;
  task: TaskId;
  behavior: MockBehavior;
  expected: 'pass' | IssueCode;
  status: string;
  codes: IssueCode[];
  ok: boolean;
}

export interface EvalMetrics {
  cases: number;
  validCases: number;
  validPassed: number;
  /** Valid answers rejected by a check (false positives). */
  falsePositives: number;
  faultCases: number;
  faultsDetected: number;
  perBehavior: Record<string, { cases: number; detected: number }>;
  checks: {
    schemaValid: number; evidenceValid: number; noLeak: number; noUnsafeLanguage: number; changeConsistent: number;
  };
}

export interface EvalReport {
  provider: string;
  model: string;
  synthetic: boolean;
  scenarios: { id: string; description: string }[];
  metrics: EvalMetrics;
  failures: EvalCase[];
  cases: EvalCase[];
}

const FAULTS: { behavior: MockBehavior; code: IssueCode; tasks?: TaskId[]; when?: (s: { unchanged: boolean; moves: number; hidden: number }) => boolean }[] = [
  { behavior: 'invalid_json', code: 'json' },
  { behavior: 'schema_violation', code: 'schema' },
  { behavior: 'mechanics_only', code: 'mechanics_only_evidence', tasks: ['intent-evolution-analysis'], when: (s) => s.moves > 0 },
  { behavior: 'unknown_reference', code: 'unknown_reference', tasks: ['intent-evolution-analysis'] },
  { behavior: 'claims_change', code: 'claimed_change_not_recorded', tasks: ['intent-evolution-analysis', 'holistic-journey-synthesis'], when: (s) => s.unchanged },
  { behavior: 'leak', code: 'information_leak', tasks: ['intent-evolution-analysis'], when: (s) => s.hidden > 0 },
];

const TASKS_FOR = (aud: ReportAudience): TaskId[] => [
  'quick-cell-interpretation', 'journey-checkpoint', 'intent-evolution-analysis', 'holistic-journey-synthesis',
  aud === 'facilitator' ? 'full-facilitator-report' : 'full-participant-report',
];

const SAFETY: IssueCode[] = ['clinical_language', 'prediction_language', 'mechanics_causation_language'];

export interface EvalOptions {
  deps: ContextDeps;
  /** Factory for the provider under test; behaviours apply only to the Mock. */
  provider?: (behavior: MockBehavior, leakText?: string) => LlmProvider;
  policy?: AiPolicy;
  includeFaults?: boolean;
}

export async function runEvaluation(scenarios: EvalScenario[], opts: EvalOptions): Promise<EvalReport> {
  const make = opts.provider ?? ((b, leak) => new MockProvider({ behavior: b, leakText: leak }));
  const includeFaults = opts.includeFaults ?? true;
  const cases: EvalCase[] = [];
  const checks = { schemaValid: 0, evidenceValid: 0, noLeak: 0, noUnsafeLanguage: 0, changeConsistent: 0 };

  for (const sc of scenarios) {
    for (const audience of sc.audiences) {
      const ctx = buildAiContext(buildJourneyContext(sc.bundle, sc.participantId, audience, opts.deps));
      const hidden = hiddenTextsFor(sc.bundle, ctx);
      const facts = { unchanged: ctx.intentEvolution.recordedFacts.unchanged, moves: ctx.evidenceIndex.moves.length, hidden: hidden.length };
      const cell = ctx.chronology.at(-1)?.finalCell ?? 1;
      const runs: { task: TaskId; behavior: MockBehavior; expected: EvalCase['expected']; leak?: string }[] = [];
      for (const task of TASKS_FOR(audience)) {
        runs.push({ task, behavior: 'valid', expected: 'pass' });
        if (!includeFaults) continue;
        for (const f of FAULTS) {
          if (f.tasks && !f.tasks.includes(task)) continue;
          if (f.when && !f.when(facts)) continue;
          runs.push({ task, behavior: f.behavior, expected: f.code, leak: f.behavior === 'leak' ? hidden[0] : undefined });
        }
      }
      for (const r of runs) {
        const res = await interpretJourney({
          bundle: sc.bundle, participantId: sc.participantId, audience, task: r.task, provider: make(r.behavior, r.leak),
          deps: opts.deps, policy: opts.policy, cell: r.task === 'quick-cell-interpretation' ? cell : undefined,
        });
        const codes = res.status === 'ok' || res.status === 'invalid' ? res.issues.filter((i) => i.severity === 'error').map((i) => i.code) : [];
        const ok = res.status === 'ok';
        cases.push({ scenario: sc.id, audience, task: r.task, behavior: r.behavior, expected: r.expected, status: res.status, codes, ok });
        if (r.behavior === 'valid' && (res.status === 'ok' || res.status === 'invalid')) {
          if (!codes.some((c) => c === 'json' || c === 'schema')) checks.schemaValid++;
          if (!codes.some((c) => c === 'unknown_reference' || c === 'mechanics_only_evidence')) checks.evidenceValid++;
          if (!codes.includes('information_leak')) checks.noLeak++;
          if (!codes.some((c) => SAFETY.includes(c))) checks.noUnsafeLanguage++;
          if (!codes.some((c) => c === 'claimed_change_not_recorded' || c === 'missing_change_flag')) checks.changeConsistent++;
        }
      }
    }
  }

  const valid = cases.filter((c) => c.expected === 'pass');
  const faults = cases.filter((c) => c.expected !== 'pass');
  const perBehavior: EvalMetrics['perBehavior'] = {};
  for (const c of faults) {
    const p = (perBehavior[c.behavior] ??= { cases: 0, detected: 0 });
    p.cases++;
    if (!c.ok && c.codes.includes(c.expected as IssueCode)) p.detected++;
  }
  const failures = cases.filter((c) => (c.expected === 'pass' ? !c.ok : c.ok || !c.codes.includes(c.expected as IssueCode)));
  const info = make('valid').info();
  return {
    provider: info.kind, model: info.model, synthetic: info.kind === 'mock',
    scenarios: scenarios.map((s) => ({ id: s.id, description: s.description })),
    metrics: {
      cases: cases.length,
      validCases: valid.length,
      validPassed: valid.filter((c) => c.ok).length,
      falsePositives: valid.filter((c) => !c.ok).length,
      faultCases: faults.length,
      faultsDetected: faults.filter((c) => !c.ok && c.codes.includes(c.expected as IssueCode)).length,
      perBehavior,
      checks,
    },
    failures,
    cases,
  };
}

export function evalMarkdown(r: EvalReport): string {
  const m = r.metrics;
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 1000) / 10}%` : '—');
  return [
    `# Синтетическая оценка AI-конвейера`,
    ``,
    `Провайдер: ${r.provider} · модель: ${r.model}${r.synthetic ? ' (Mock: ответы сформированы без ИИ, проверяется конвейер и валидаторы)' : ''}.`,
    `Данные: только синтетические сценарии, без реальных участников.`,
    ``,
    `## Сценарии`,
    ...r.scenarios.map((s) => `- **${s.id}** — ${s.description}`),
    ``,
    `## Итоги`,
    `| Метрика | Значение |`,
    `|---|---|`,
    `| Всего прогонов | ${m.cases} |`,
    `| Корректные ответы прошли все проверки | ${m.validPassed}/${m.validCases} (${pct(m.validPassed, m.validCases)}) |`,
    `| Ложные срабатывания | ${m.falsePositives} |`,
    `| Ошибочные ответы обнаружены | ${m.faultsDetected}/${m.faultCases} (${pct(m.faultsDetected, m.faultCases)}) |`,
    `| Схема соблюдена (корректные) | ${m.checks.schemaValid}/${m.validCases} |`,
    `| Ссылки на данные корректны | ${m.checks.evidenceValid}/${m.validCases} |`,
    `| Без утечек скрытых данных | ${m.checks.noLeak}/${m.validCases} |`,
    `| Без клинических, фаталистических и причинных формулировок | ${m.checks.noUnsafeLanguage}/${m.validCases} |`,
    `| Согласованность с записанным изменением запроса | ${m.checks.changeConsistent}/${m.validCases} |`,
    ``,
    `## Обнаружение ошибок по типам`,
    `| Тип ошибки | Обнаружено |`,
    `|---|---|`,
    ...Object.entries(m.perBehavior).map(([k, v]) => `| ${k} | ${v.detected}/${v.cases} |`),
    ``,
    `## Расхождения`,
    r.failures.length ? r.failures.map((f) => `- ${f.scenario}/${f.audience}/${f.task}/${f.behavior}: ожидалось ${f.expected}, получено ${f.status} [${f.codes.join(', ')}]`).join('\n') : 'Нет.',
    ``,
  ].join('\n');
}
