import type { AiContext } from './contextBuilder';
import { validateOutput, type OutputIssue, type ValidateOptions } from './validateOutput';

/** Intent Evolution Analysis validation (parts B and C). Thin wrapper over the generic validator. */
export type ValidationIssue = OutputIssue;

export function validateIntentAnalysis(raw: unknown, ctx: AiContext, opts: ValidateOptions = {}): ValidationIssue[] {
  return validateOutput('intent-evolution-analysis', raw, ctx, opts).issues.filter((i) => i.severity === 'error');
}
