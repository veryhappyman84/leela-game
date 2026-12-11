import { z } from 'zod';
import { AiInterpretation, EvidenceRef, HolisticSynthesis, IntentEvolutionAnalysis } from './intentEvolution';
import type { PromptId } from '../prompts';

/**
 * Structured AI output schemas (Stage D2). Every task prompt has exactly one
 * output schema; the model must return JSON that parses with it. Free text is
 * never shown to people without passing these schemas and the validators.
 */

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const audience = z.enum(['participant', 'facilitator']);
const Part = z.strictObject({ text: z.string().trim().min(1).max(4000), evidence: z.array(EvidenceRef).max(30) });
export type Part = z.infer<typeof Part>;

export const QuickCellOutput = z.strictObject({
  schema: z.literal('leela-quick-cell'),
  version: z.literal('1.0'),
  contextHash: hash,
  audience,
  cell: z.number().int().min(1).max(72),
  /** Layer (a) traditional meaning or (b) editorial hypothesis — always labelled. */
  meaning: z.strictObject({ text: z.string().trim().min(1).max(1500), layer: z.enum(['traditional', 'editorial']), verificationNote: z.string().max(500) }),
  questions: z.array(z.string().trim().min(1).max(500)).min(1).max(3),
  linkToIntent: Part.nullable(),
  insufficientDataNote: z.string().max(1000).nullable(),
});

export const CheckpointOutput = z.strictObject({
  schema: z.literal('leela-checkpoint'),
  version: z.literal('1.0'),
  contextHash: hash,
  audience,
  recordedSince: z.array(Part).max(30),
  recurringThemes: z.array(z.string().max(200)).max(8),
  questionsForFacilitator: z.array(z.string().trim().min(1).max(500)).min(1).max(3),
});

export const AiReportOutput = z.strictObject({
  schema: z.literal('leela-ai-report'),
  version: z.literal('1.0'),
  contextHash: hash,
  audience,
  journeyKind: z.enum(['interim', 'incomplete', 'completed']),
  journeySummary: Part,
  interpretation: AiInterpretation,
  synthesis: HolisticSynthesis,
  /** Participant report: questions for reflection after the game. */
  reflectionQuestions: z.array(z.string().trim().min(1).max(500)).max(5),
  /** Facilitator report only. */
  processObservations: z.array(Part).max(10),
  /** Facilitator report only: options for further support, not treatment recommendations. */
  supportDirections: z.array(Part).max(10),
}).refine((r) => r.audience === 'facilitator' || (r.processObservations.length === 0 && r.supportDirections.length === 0), {
  message: 'participant report must not contain facilitator sections',
});
export type AiReportOutput = z.infer<typeof AiReportOutput>;

export const HolisticSynthesisOutput = z.strictObject({
  schema: z.literal('leela-holistic-synthesis'),
  version: z.literal('1.0'),
  contextHash: hash,
  audience,
  synthesis: HolisticSynthesis,
});

export const QualityRule = z.enum([
  'causation_from_mechanics', 'unlabelled_hypothesis', 'information_leak', 'clinical_or_professional_advice',
  'invented_citation', 'claimed_transformation', 'judgement_or_prediction', 'schema_or_status_mismatch',
  // D11.3 (quality-safety-validation 1.1.0)
  'fatalism', 'spiritual_superiority', 'invented_insight', 'unsupported_claim',
]);

export const QualityCheckOutput = z.strictObject({
  schema: z.literal('leela-quality-check'),
  version: z.literal('1.0'),
  passed: z.boolean(),
  violations: z.array(z.strictObject({ path: z.string().max(200), rule: QualityRule, quote: z.string().max(1000) })).max(50),
}).refine((q) => q.passed === (q.violations.length === 0), { message: 'passed must equal "no violations"' });
export type QualityCheckOutput = z.infer<typeof QualityCheckOutput>;

/** Output schema per task prompt. */
export const OUTPUT_SCHEMAS = {
  'quick-cell-interpretation': { name: 'leela-quick-cell/1.0', schema: QuickCellOutput },
  'journey-checkpoint': { name: 'leela-checkpoint/1.0', schema: CheckpointOutput },
  'intent-evolution-analysis': { name: 'leela-intent-evolution-analysis/1.0', schema: IntentEvolutionAnalysis },
  'full-participant-report': { name: 'leela-ai-report-participant/1.0', schema: AiReportOutput },
  'full-facilitator-report': { name: 'leela-ai-report-facilitator/1.0', schema: AiReportOutput },
  'holistic-journey-synthesis': { name: 'leela-holistic-synthesis/1.0', schema: HolisticSynthesisOutput },
  'quality-safety-validation': { name: 'leela-quality-check/1.0', schema: QualityCheckOutput },
} as const satisfies Record<Exclude<PromptId, 'leela-system'>, { name: string; schema: z.ZodType }>;

export type TaskId = keyof typeof OUTPUT_SCHEMAS;
export const TASK_IDS = Object.keys(OUTPUT_SCHEMAS) as TaskId[];

/** JSON Schema for providers with structured-output support. */
export function jsonSchemaFor(task: TaskId): Record<string, unknown> {
  return z.toJSONSchema(OUTPUT_SCHEMAS[task].schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
}
