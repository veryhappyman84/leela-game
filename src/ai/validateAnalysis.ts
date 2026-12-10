import { aiContextHash, type AiContext } from './contextBuilder';
import { IntentEvolutionAnalysis, type EvidenceRef } from './schemas/intentEvolution';

/**
 * Evidence Reference Validator for the Intent Evolution Analysis (parts B and C).
 * Pure; returns a list of problems (empty = valid). An analysis with problems is
 * never shown as AI output.
 */

export interface ValidationIssue {
  path: string;
  code:
    | 'schema'
    | 'context_mismatch'
    | 'audience_mismatch'
    | 'unknown_reference'
    | 'mechanics_only_evidence'
    | 'insufficient_without_note'
    | 'claimed_change_not_recorded'
    | 'missing_change_flag';
  message: string;
}

const MECHANICS: ReadonlySet<EvidenceRef['type']> = new Set(['move', 'card']);

function known(ctx: AiContext, r: EvidenceRef): boolean {
  const idx = ctx.evidenceIndex;
  switch (r.type) {
    case 'move': return idx.moves.includes(r.id);
    case 'intent': return idx.intents.includes(r.id);
    case 'note': return idx.notes.includes(r.id);
    case 'card': return idx.cards.includes(r.id);
  }
}

export function validateIntentAnalysis(raw: unknown, ctx: AiContext): ValidationIssue[] {
  const parsed = IntentEvolutionAnalysis.safeParse(raw);
  if (!parsed.success) {
    return parsed.error.issues.map((i) => ({ path: i.path.join('.'), code: 'schema' as const, message: i.message }));
  }
  const a = parsed.data;
  const issues: ValidationIssue[] = [];
  if (a.contextHash !== aiContextHash(ctx)) {
    issues.push({ path: 'contextHash', code: 'context_mismatch', message: 'Анализ построен по другому (устаревшему) контексту' });
  }
  if (a.audience !== ctx.audience) {
    issues.push({ path: 'audience', code: 'audience_mismatch', message: 'Адресат анализа не совпадает с адресатом контекста' });
  }
  const checkRefs = (path: string, refs: EvidenceRef[]) => {
    refs.forEach((r, i) => {
      if (!known(ctx, r)) {
        issues.push({ path: `${path}.${i}`, code: 'unknown_reference', message: `Ссылка ${r.type}:${r.id} отсутствует в разрешённых данных` });
      }
    });
  };

  a.interpretation.hypotheses.forEach((h, i) => {
    const path = `interpretation.hypotheses.${i}`;
    checkRefs(`${path}.evidence`, h.evidence);
    if (h.evidence.every((r) => MECHANICS.has(r.type))) {
      issues.push({
        path, code: 'mechanics_only_evidence',
        message: 'Гипотеза опирается только на ходы/клетки: нужна ссылка на записанный запрос, осознание или разрешённую заметку',
      });
    }
    if (h.insufficientEvidence && !h.insufficientNote?.trim()) {
      issues.push({ path, code: 'insufficient_without_note', message: 'Недостаточность данных должна быть объяснена' });
    }
  });

  const parts = ['cameWith', 'journeyDevelopment', 'recurringThemes', 'recordedInsights', 'understandingChange', 'endingUnderstanding', 'openQuestions'] as const;
  for (const k of parts) {
    const part = a.synthesis[k];
    checkRefs(`synthesis.${k}.evidence`, part.evidence);
    if (part.evidence.length > 0 && part.evidence.every((r) => MECHANICS.has(r.type)) && k === 'understandingChange') {
      issues.push({
        path: `synthesis.${k}`, code: 'mechanics_only_evidence',
        message: 'Изменение понимания нельзя обосновывать только ходами и клетками',
      });
    }
  }
  const facts = ctx.intentEvolution.recordedFacts;
  if (facts.unchanged && a.synthesis.recordedChange === 'changed') {
    issues.push({ path: 'synthesis.recordedChange', code: 'claimed_change_not_recorded', message: 'Изменение запроса не записано — нельзя утверждать трансформацию' });
  }
  if (!facts.unchanged && a.synthesis.recordedChange === 'unchanged') {
    issues.push({ path: 'synthesis.recordedChange', code: 'missing_change_flag', message: 'Записанное изменение запроса не отражено' });
  }
  return issues;
}
