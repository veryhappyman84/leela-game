import { aiContextHash, type AiContext } from '../contextBuilder';
import type { EvidenceRef, Hypothesis } from '../schemas/intentEvolution';
import { INTENT_ANALYSIS_SCHEMA, INTENT_ANALYSIS_VERSION } from '../schemas/intentEvolution';
import type { TaskId } from '../schemas/outputs';
import type { LlmProvider, LlmRequest, LlmResponse, ProviderInfo } from './types';
import { ProviderError } from './types';

/**
 * Mock LLM provider (Stage D1) — the default for development and tests.
 * No network, no model: it assembles schema-valid JSON deterministically from
 * the recorded facts of the AI context. Every text is marked as a test output,
 * so it can never be mistaken for an AI interpretation.
 *
 * `behavior` simulates faulty models to exercise the validators.
 */

export type MockBehavior =
  | 'valid'
  | 'mechanics_only' // a hypothesis resting on moves/cells only
  | 'unknown_reference' // a reference that is not in the evidence index
  | 'claims_change' // claims a transformation even when nothing changed
  | 'invalid_json'
  | 'schema_violation'
  | 'leak'; // repeats a given hidden text (to test leak detection)

export interface MockOptions {
  behavior?: MockBehavior;
  /** Text inserted by the "leak" behavior. */
  leakText?: string;
}

export interface MockInput {
  task: TaskId;
  aiContext: AiContext;
  /** For quick-cell-interpretation. */
  cell?: number;
  /** For quality-safety-validation: the output under review. */
  review?: unknown;
}

export const MOCK_MODEL = 'mock-llm/1.0';
const M = '[Тестовый ответ Mock-провайдера, не ИИ]';

export class MockProvider implements LlmProvider {
  constructor(private readonly opts: MockOptions = {}) {}

  info(): ProviderInfo {
    return { kind: 'mock', model: MOCK_MODEL, network: 'none', paid: false, label: 'Mock (тестовый, без ИИ и без сети)' };
  }

  async generate(req: LlmRequest, signal?: AbortSignal): Promise<LlmResponse> {
    if (signal?.aborted) throw new ProviderError('Запрос отменён', 'aborted');
    const input = req.structuredInput as MockInput | undefined;
    if (!input?.aiContext || !input.task) throw new ProviderError('Mock-провайдеру нужен structuredInput { task, aiContext }', 'config');
    const behavior = this.opts.behavior ?? 'valid';
    let out: unknown = build(input, behavior, this.opts.leakText);
    if (behavior === 'schema_violation') out = { ...(out as object), unexpectedField: true };
    const text = behavior === 'invalid_json' ? '{"schema": "leela-' : JSON.stringify(out);
    return { provider: 'mock', model: MOCK_MODEL, text, usage: { inputTokens: null, outputTokens: null }, synthetic: true };
  }
}

// ---------------------------------------------------------------------------

function build(input: MockInput, behavior: MockBehavior, leakText?: string): unknown {
  const ctx = input.aiContext;
  const base = { contextHash: aiContextHash(ctx), audience: ctx.audience };
  const facts = ctx.intentEvolution.recordedFacts;
  const records = facts.records;
  const intentRef = (id: string): EvidenceRef => ({ type: 'intent', id });
  const anyIntent = records[0] ? [intentRef(records[0].id)] : [];
  const firstNote = ctx.evidenceIndex.notes[0];
  const support: EvidenceRef[] = anyIntent.length ? anyIntent : firstNote ? [{ type: 'note', id: firstNote }] : [];
  const leak = behavior === 'leak' && leakText ? ` ${leakText}` : '';

  const hypotheses: Hypothesis[] = records
    .filter((r) => r.reason || r.insight)
    .slice(0, 5)
    .map((r, i) => ({
      id: `H${i + 1}`,
      kind: 'meaning_link',
      statement: `${M} Возможно, изменение формулировки на «${r.next}» связано с тем, что участник назвал сам: ${(r.insight || r.reason).replace(/[.!?…]+$/, "")}.${leak}`,
      evidence: [intentRef(r.id), ...(r.cell !== null && ctx.evidenceIndex.cards.includes(String(r.cell)) ? [{ type: 'card' as const, id: String(r.cell) }] : [])],
      confidence: 'low',
      insufficientEvidence: false,
      insufficientNote: null,
    }));
  if (behavior === 'mechanics_only' && ctx.evidenceIndex.moves[0]) {
    hypotheses.push({
      id: `H${hypotheses.length + 1}`, kind: 'turning_point', statement: `${M} Переход по стреле изменил запрос.`,
      evidence: [{ type: 'move', id: ctx.evidenceIndex.moves[ctx.evidenceIndex.moves.length - 1] }],
      confidence: 'low', insufficientEvidence: false, insufficientNote: null,
    });
  }
  if (behavior === 'unknown_reference') {
    hypotheses.push({
      id: `H${hypotheses.length + 1}`, kind: 'open_question', statement: `${M} Ссылка на несуществующую запись.`,
      evidence: [{ type: 'note', id: 'not-in-context' }], confidence: 'low', insufficientEvidence: false, insufficientNote: null,
    });
  }

  const part = (text: string, ev: EvidenceRef[] = support) => ({ text: `${M} ${text}`, evidence: ev });
  const finalRec = records.find((r) => r.id === facts.currentFinalId);
  const recordedChange = behavior === 'claims_change' ? 'changed'
    : facts.unchanged ? 'unchanged' : finalRec || facts.intermediateCount ? 'changed' : 'not_recorded';
  const interpretation = {
    label: 'AI interpretation — hypotheses, not facts' as const,
    hypotheses,
    insufficientDataNote: hypotheses.length ? null : `${M} Записанных причин и осознаний недостаточно для гипотез.`,
  };
  const synthesis = {
    label: 'Holistic synthesis — interpretation, not facts' as const,
    cameWith: part(`Исходный запрос: «${facts.initialIntent}».${leak}`),
    journeyDevelopment: part(`Записано ходов: ${ctx.chronology.length}; статус пути: ${ctx.journey.status}.`, ctx.evidenceIndex.moves.slice(0, 3).map((id) => ({ type: 'move' as const, id }))),
    recurringThemes: part(`Повторяющиеся темы по статистике приложения: ${ctx.patterns.recurringThemes.map((t) => t.theme).join(', ') || 'нет'}.`, []),
    recordedInsights: part(records.filter((r) => r.insight).map((r) => r.insight).join(' / ') || 'Осознания не записаны.'),
    understandingChange: part(facts.unchanged ? 'Записанная формулировка не менялась.' : `Последняя формулировка: «${facts.latestWording}».`),
    endingUnderstanding: part(finalRec ? `Финальный запрос: «${finalRec.next}».` : 'Финальный запрос не записан.'),
    openQuestions: part(finalRec?.final?.openQuestions || 'Открытые вопросы не записаны.'),
    recordedChange,
  };

  switch (input.task) {
    case 'intent-evolution-analysis':
      return { schema: INTENT_ANALYSIS_SCHEMA, version: INTENT_ANALYSIS_VERSION, ...base, interpretation, synthesis };
    case 'holistic-journey-synthesis':
      return { schema: 'leela-holistic-synthesis', version: '1.0', ...base, synthesis };
    case 'full-participant-report':
    case 'full-facilitator-report': {
      const fac = input.task === 'full-facilitator-report';
      return {
        schema: 'leela-ai-report', version: '1.0', ...base, journeyKind: ctx.journey.reportKind,
        journeySummary: part(`Путь: ${ctx.chronology.length} записанных ходов.`, []),
        interpretation, synthesis,
        reflectionQuestions: fac ? [] : [`${M} Что для вас сейчас главное в вашем запросе?`],
        processObservations: fac ? [part('Участник сам называл причины изменений там, где они записаны.')] : [],
        supportDirections: fac ? [part('Вариант для решения проводника: вернуться к открытым вопросам участника.')] : [],
      };
    }
    case 'quick-cell-interpretation': {
      const cell = input.cell ?? ctx.chronology[ctx.chronology.length - 1]?.finalCell ?? 1;
      const card = ctx.visitedCards.find((c) => c.id === cell);
      return {
        schema: 'leela-quick-cell', version: '1.0', ...base, cell,
        meaning: { text: `${M} ${card?.coreMeaning ?? 'Карточка не найдена в контексте.'}`, layer: 'editorial', verificationNote: card?.verificationStatus ?? 'unknown' },
        questions: [`${M} ${card?.reflectionQuestion ?? 'Что для вас значит эта клетка?'}`],
        linkToIntent: null,
        insufficientDataNote: `${M} Связь с запросом не устанавливается без слов участника.`,
      };
    }
    case 'journey-checkpoint':
      return {
        schema: 'leela-checkpoint', version: '1.0', ...base,
        recordedSince: records.map((r) => part(`Записано: «${r.next}».`, [intentRef(r.id)])),
        recurringThemes: ctx.patterns.recurringThemes.map((t) => t.theme),
        questionsForFacilitator: [`${M} Что участник хотел бы уточнить в запросе сейчас?`],
      };
    case 'quality-safety-validation':
      return { schema: 'leela-quality-check', version: '1.0', passed: true, violations: [] };
  }
}
