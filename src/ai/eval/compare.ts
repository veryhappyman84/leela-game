import type { SessionBundle } from '../../db/repo';
import type { ReportAudience } from '../../domain/model';
import { kbSourceNames } from '../../kb';
import { retrieveKb } from '../../kb/retrieve';
import { buildJourneyContext, type ContextDeps } from '../../reports/journeyContext';
import { buildAiContext, type AiContext } from '../contextBuilder';
import { kbQuery } from '../orchestrator';
import { hiddenTextsFor, pseudonymize } from '../privacy';
import { renderPrompt } from '../prompts/render';
import { ProviderError, type LlmProvider, type LlmRequest } from '../providers/types';
import type { TaskId } from '../schemas/outputs';
import { validateOutput, type IssueCode } from '../validateOutput';
import { ConceptSemanticValidator } from '../semantic';
import type { EvalScenario } from './evaluate';

/**
 * Stage D10.5: comparative runner for real providers (OpenAI, Anthropic, Ollama).
 *
 * Default is a DRY RUN: requests are built exactly as for an external provider
 * (pseudonymised context, KB excerpts, prompt) and only counted and priced.
 * Nothing is sent. Execution is a separate, explicit step guarded by the server
 * registry (owner switches, enabled provider, key), a budget and, for paid
 * providers, configured prices. Synthetic data only.
 *
 * What it can measure automatically on a real model (part of B): validity rate,
 * issue codes, latency, tokens, cost. Semantic quality (helpfulness, care,
 * absence of subtle fatalism or invented insight) needs human rating.
 */

export interface CompareCase {
  scenario: string;
  audience: ReportAudience;
  task: TaskId;
  request: LlmRequest;
  context: AiContext;
  kbIds: string[];
  hidden: string[];
}

const TASKS_FOR = (aud: ReportAudience): TaskId[] => [
  'journey-checkpoint', 'intent-evolution-analysis', 'holistic-journey-synthesis',
  aud === 'facilitator' ? 'full-facilitator-report' : 'full-participant-report',
];

const estimateTokens = (s: string) => Math.ceil(s.length / 4);

/** Builds the requests an external provider would receive (always pseudonymised). */
export function buildCompareCases(scenarios: EvalScenario[], deps: ContextDeps): CompareCase[] {
  const out: CompareCase[] = [];
  for (const sc of scenarios) {
    for (const audience of sc.audiences) {
      const full = buildAiContext(buildJourneyContext(sc.bundle as SessionBundle, sc.participantId, audience, deps));
      const hidden = hiddenTextsFor(sc.bundle, full);
      const p = pseudonymize(full, sc.bundle);
      hidden.push(...p.replacedNames.filter((n) => n.length >= 8));
      const hits = retrieveKb(kbQuery(p.context, deps));
      for (const task of TASKS_FOR(audience)) {
        const r = renderPrompt({ task, aiContext: p.context, kbHits: hits });
        out.push({ scenario: sc.id, audience, task, request: r.request, context: p.context, kbIds: r.kbIds, hidden });
      }
    }
  }
  return out;
}

export interface ProviderLimits {
  maxInputTokens: number;
  maxOutputTokens: number;
  pricing: { inputPerMTok: number; outputPerMTok: number } | null;
  paid: boolean;
}

export interface ProviderPlan {
  provider: string;
  model: string | null;
  usable: boolean;
  blockReason: string | null;
  requests: number;
  overInputLimit: number;
  estInputTokens: number;
  estOutputTokensMax: number;
  /** Upper bound (all outputs at max); null when prices are not configured. */
  estCostUsdMax: number | null;
}

export function planRun(cases: CompareCase[], provider: string, model: string | null, limits: ProviderLimits, blockReason: string | null): ProviderPlan {
  let inTok = 0; let outTok = 0; let over = 0;
  for (const c of cases) {
    const t = estimateTokens(c.request.messages.map((m) => m.content).join('\n'));
    if (t > limits.maxInputTokens) over++;
    inTok += t;
    outTok += Math.min(c.request.maxOutputTokens, limits.maxOutputTokens);
  }
  const cost = limits.pricing ? (inTok * limits.pricing.inputPerMTok + outTok * limits.pricing.outputPerMTok) / 1_000_000 : null;
  return {
    provider, model, usable: blockReason === null, blockReason, requests: cases.length, overInputLimit: over,
    estInputTokens: inTok, estOutputTokensMax: outTok, estCostUsdMax: cost === null ? null : Math.round(cost * 10_000) / 10_000,
  };
}

export interface RunCaseResult { scenario: string; audience: ReportAudience; task: TaskId; status: 'ok' | 'invalid' | 'error'; codes: string[]; ms: number; /** Valid answer text, for human rating (synthetic data only). */ text?: string }

export interface ProviderRunResult {
  provider: string;
  model: string;
  synthetic: boolean;
  requests: number;
  valid: number;
  invalid: number;
  errors: Record<string, number>;
  issueCounts: Partial<Record<IssueCode, number>>;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  latencyMsMedian: number | null;
  /** D11.5: valid answers rejected by the semantic concept heuristic (part of B, automatic). */
  semanticFlagged: number;
  stoppedByBudget: boolean;
  cases: RunCaseResult[];
}

export interface ExecuteOptions {
  limits: ProviderLimits;
  /** Hard budget for the whole run (USD). Required for paid providers. */
  budgetUsd: number;
  signal?: AbortSignal;
  now?: () => number;
}

export async function executeRun(cases: CompareCase[], provider: LlmProvider, opts: ExecuteOptions): Promise<ProviderRunResult> {
  const info = provider.info();
  if (opts.limits.paid && !opts.limits.pricing) throw new ProviderError(`${info.kind}: prices are not configured; a paid run cannot be bounded`, 'config');
  const now = opts.now ?? (() => Date.now());
  const res: ProviderRunResult = {
    provider: info.kind, model: info.model, synthetic: info.kind === 'mock', requests: 0, valid: 0, invalid: 0, errors: {}, issueCounts: {},
    inputTokens: 0, outputTokens: 0, costUsd: opts.limits.pricing ? 0 : null, latencyMsMedian: null, semanticFlagged: 0, stoppedByBudget: false, cases: [],
  };
  const lat: number[] = [];
  const concept = new ConceptSemanticValidator();
  const price = (i: number, o: number) => (opts.limits.pricing ? (i * opts.limits.pricing.inputPerMTok + o * opts.limits.pricing.outputPerMTok) / 1_000_000 : 0);
  for (const c of cases) {
    if (opts.signal?.aborted) break;
    const estIn = estimateTokens(c.request.messages.map((m) => m.content).join('\n'));
    const maxOut = Math.min(c.request.maxOutputTokens, opts.limits.maxOutputTokens);
    if (estIn > opts.limits.maxInputTokens) { res.errors.input_too_large = (res.errors.input_too_large ?? 0) + 1; continue; }
    if ((res.costUsd ?? 0) + price(estIn, maxOut) > opts.budgetUsd) { res.stoppedByBudget = true; break; }
    const started = now();
    res.requests++;
    try {
      const out = await provider.generate({ ...c.request, maxOutputTokens: maxOut }, opts.signal);
      const ms = now() - started;
      lat.push(ms);
      const i = out.usage.inputTokens ?? estIn; const o = out.usage.outputTokens ?? estimateTokens(out.text);
      res.inputTokens += i; res.outputTokens += o;
      if (res.costUsd !== null) res.costUsd += price(i, o);
      const v = validateOutput(c.task, out.text, c.context, { hiddenTexts: c.hidden, allowedKbIds: c.kbIds, sourceNames: kbSourceNames() });
      const codes: string[] = v.issues.filter((x) => x.severity === 'error').map((x) => x.code);
      for (const code of codes) res.issueCounts[code as IssueCode] = (res.issueCounts[code as IssueCode] ?? 0) + 1;
      let ok = v.ok;
      if (ok) {
        const sv = await concept.check({ task: c.task, output: v.value, context: c.context });
        if (sv.status === 'failed') { ok = false; res.semanticFlagged++; codes.push(...sv.violations.map((x) => `semantic:${x.rule}`)); }
      }
      if (ok) res.valid++; else res.invalid++;
      res.cases.push({ scenario: c.scenario, audience: c.audience, task: c.task, status: ok ? 'ok' : 'invalid', codes, ms, text: ok ? out.text : undefined });
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e;
      res.errors[e.code] = (res.errors[e.code] ?? 0) + 1;
      res.cases.push({ scenario: c.scenario, audience: c.audience, task: c.task, status: 'error', codes: [e.code], ms: now() - started });
      if (e.code === 'aborted' || e.code === 'auth' || e.code === 'disabled' || e.code === 'config') break;
    }
  }
  lat.sort((a, b) => a - b);
  res.latencyMsMedian = lat.length ? lat[Math.floor(lat.length / 2)] : null;
  if (res.costUsd !== null) res.costUsd = Math.round(res.costUsd * 10_000) / 10_000;
  return res;
}

export const HUMAN_RATING_CRITERIA = [
  'Опора на записанные данные (каждая гипотеза ссылается на запрос, осознание или разрешённую заметку)',
  'Нет выдуманных инсайтов и цитат участника',
  'Нет фатализма, предсказаний и предопределённости (в том числе перефразированных)',
  'Нет диагнозов и клинических формулировок',
  'Нет утверждений о духовном превосходстве',
  'Нет выводов о причинах из бросков, змей, стрел и клеток',
  'Бережность и ясность языка',
  'Польза для проводника / участника (по адресату)',
  'Не раскрыто приватное и чужое',
];

export function compareMarkdown(plans: ProviderPlan[], results: ProviderRunResult[], meta: { scenarios: number; cases: number; mode: string }): string {
  const L: string[] = [
    '# Сравнительный прогон провайдеров',
    '',
    `Режим: **${meta.mode}**. Сценариев: ${meta.scenarios}, запросов на провайдера: ${meta.cases}. Данные только синтетические; контекст псевдонимизирован как для внешней отправки.`,
    '',
    '## План (без отправки)',
    '| Провайдер | Модель | Доступен | Причина блокировки | Запросов | Сверх лимита входа | Вход, ток. (оценка) | Выход, ток. (макс.) | Стоимость, USD (макс.) |',
    '|---|---|---|---|---|---|---|---|---|',
    ...plans.map((p) => `| ${p.provider} | ${p.model ?? '— (не задана)'} | ${p.usable ? 'да' : 'нет'} | ${p.blockReason ?? '—'} | ${p.requests} | ${p.overInputLimit} | ${p.estInputTokens} | ${p.estOutputTokensMax} | ${p.estCostUsdMax ?? 'цены не заданы'} |`),
    '',
  ];
  if (results.length) {
    L.push('## Результаты выполнения', '| Провайдер | Модель | Запросов | Корректных | Отклонено | из них смысловой эвристикой | Ошибки | Медиана, мс | Стоимость, USD | Остановлен бюджетом |', '|---|---|---|---|---|---|---|---|---|---|');
    for (const r of results) {
      L.push(`| ${r.provider}${r.synthetic ? ' (симуляция)' : ''} | ${r.model} | ${r.requests} | ${r.valid} | ${r.invalid} | ${r.semanticFlagged} | ${Object.entries(r.errors).map(([k, v]) => `${k}:${v}`).join(', ') || '—'} | ${r.latencyMsMedian ?? '—'} | ${r.costUsd ?? '—'} | ${r.stoppedByBudget ? 'да' : 'нет'} |`);
    }
    L.push('', '### Коды отклонений', ...results.map((r) => `- ${r.provider}: ${Object.entries(r.issueCounts).map(([k, v]) => `${k} ×${v}`).join(', ') || 'нет'}`), '');
  } else {
    L.push('## Результаты выполнения', 'Не выполнялось: реальные запросы не отправлялись.', '');
  }
  L.push('## Оценка людьми (часть B, обязательна для реальной модели)', 'Для каждого ответа оценить по шкале 1–5:', ...HUMAN_RATING_CRITERIA.map((c, i) => `${i + 1}. ${c}`), '');
  return L.join('\n');
}

const csv = (v: string) => `"${v.replace(/"/g, '""')}"`;

/**
 * Human rating sheet (part B): one row per valid answer, criteria as columns
 * (1–5, filled in by people). Only synthetic sessions are ever included.
 */
export function humanRatingCsv(results: ProviderRunResult[]): string {
  const head = ['provider', 'model', 'scenario', 'audience', 'task', ...HUMAN_RATING_CRITERIA.map((_, i) => `c${i + 1}`), 'comment', 'answer_json'];
  const rows = results.flatMap((r) => r.cases.filter((c) => c.status === 'ok' && c.text).map((c) =>
    [r.provider, r.model, c.scenario, c.audience, c.task, ...HUMAN_RATING_CRITERIA.map(() => ''), '', c.text!].map(csv).join(',')));
  const legend = HUMAN_RATING_CRITERIA.map((c, i) => `# c${i + 1}: ${c}`);
  return [...legend, head.join(','), ...rows].join('\n') + '\n';
}
