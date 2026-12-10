import { z } from 'zod';

/**
 * Intent Evolution Analysis — output contract for a future LLM (Stage D).
 *
 *  A. Recorded Facts     — built locally and deterministically (never by the AI);
 *                          the AI receives them in the context and must not alter them.
 *  B. AI Interpretation  — hypotheses only, each with evidence references.
 *  C. Holistic Synthesis — a coherent narrative, each part with evidence references.
 *
 * Rules enforced by the validator (src/ai/validateAnalysis.ts):
 *  - every reference must exist in the context's evidence index (and be allowed
 *    for the audience);
 *  - a hypothesis or synthesis part may not rest on dice, cells, snakes or arrows
 *    alone: it needs at least one recorded intent, insight or permitted note;
 *  - when evidence is insufficient the AI must say so explicitly;
 *  - the synthesis must not claim a transformation that was not recorded.
 */

export const INTENT_ANALYSIS_SCHEMA = 'leela-intent-evolution-analysis';
export const INTENT_ANALYSIS_VERSION = '1.0';

export const EvidenceType = z.enum(['move', 'intent', 'note', 'card']);

/** `move` = journal move event, `intent` = intent record, `note` = permitted note, `card` = cell number as string. */
export const EvidenceRef = z.strictObject({
  type: EvidenceType,
  id: z.string().min(1).max(100),
});
export type EvidenceRef = z.infer<typeof EvidenceRef>;

export const HypothesisKind = z.enum([
  'meaning_link', // possible link between visited cells and the change of intent
  'philosophical_theme', // philosophical themes of the transformation
  'self_understanding', // possible change in how the participant sees self / life path
  'turning_point', // symbolic meaning of turning points
  'open_question', // questions that remain open
]);

export const Hypothesis = z.strictObject({
  id: z.string().regex(/^H\d{1,3}$/),
  kind: HypothesisKind,
  /** Phrased as a hypothesis ("возможно", "можно предположить"), never as a fact. */
  statement: z.string().trim().min(1).max(2000),
  evidence: z.array(EvidenceRef).min(1).max(20),
  confidence: z.enum(['low', 'medium']),
  /** True when the available data is not enough; then `insufficientNote` explains what is missing. */
  insufficientEvidence: z.boolean(),
  insufficientNote: z.string().max(1000).nullable(),
});
export type Hypothesis = z.infer<typeof Hypothesis>;

export const AiInterpretation = z.strictObject({
  label: z.literal('AI interpretation — hypotheses, not facts'),
  hypotheses: z.array(Hypothesis).max(30),
  /** Explicit statement when the data does not support interpretation. */
  insufficientDataNote: z.string().max(2000).nullable(),
});
export type AiInterpretation = z.infer<typeof AiInterpretation>;

const SynthesisPart = z.strictObject({
  text: z.string().trim().min(1).max(4000),
  evidence: z.array(EvidenceRef).max(30),
});

export const HolisticSynthesis = z.strictObject({
  label: z.literal('Holistic synthesis — interpretation, not facts'),
  cameWith: SynthesisPart,
  journeyDevelopment: SynthesisPart,
  recurringThemes: SynthesisPart,
  recordedInsights: SynthesisPart,
  understandingChange: SynthesisPart,
  endingUnderstanding: SynthesisPart,
  openQuestions: SynthesisPart,
  /** Must match the recorded facts: no claimed transformation when nothing changed. */
  recordedChange: z.enum(['changed', 'unchanged', 'not_recorded']),
});
export type HolisticSynthesis = z.infer<typeof HolisticSynthesis>;

export const IntentEvolutionAnalysis = z.strictObject({
  schema: z.literal(INTENT_ANALYSIS_SCHEMA),
  version: z.literal(INTENT_ANALYSIS_VERSION),
  /** Hash of the AI context the analysis was produced from. */
  contextHash: z.string().regex(/^[0-9a-f]{64}$/),
  audience: z.enum(['participant', 'facilitator']),
  interpretation: AiInterpretation,
  synthesis: HolisticSynthesis,
});
export type IntentEvolutionAnalysis = z.infer<typeof IntentEvolutionAnalysis>;
