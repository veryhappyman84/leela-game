import type { RepoContext } from '../db/repo';
import { RepoError } from '../db/repo';
import type { Report, ReportAudience } from '../domain/model';
import { interpretJourney } from '../ai/orchestrator';
import type { AiPolicy } from '../ai/policy';
import type { SemanticSafetyValidator } from '../ai/safety';
import type { LlmProvider } from '../ai/providers/types';
import type { AiReportOutput } from '../ai/schemas/outputs';
import { buildJourneyContext, type ContextDeps } from './journeyContext';
import { AI_REPORT_GENERATOR_VERSION, AI_REPORT_SCHEMA, loadReportSource, storeReportVersion, type AiReportStoredOutput } from './store';

/**
 * Stage D8: AI report version. Runs the orchestrator with the full report task
 * for the audience and stores ONLY a validated result as a new report version
 * (generator "llm", model, promptVersion). Blocked, failed or invalid results
 * are reported to the caller and never stored.
 * D10.4: a stored AI version starts as Needs Facilitator Review; it can be
 * finalized or exported only after approveAiReport().
 */

export interface AiReportOptions {
  policy?: AiPolicy;
  providerHost?: string | null;
  signal?: AbortSignal;
  qualityReview?: boolean;
  semantic?: SemanticSafetyValidator;
}

export class AiReportError extends RepoError {
  constructor(message: string, readonly details: string[]) { super(message); }
}

export async function generateAiReport(
  ctx: RepoContext, deps: ContextDeps, sessionId: string, participantId: string, audience: ReportAudience,
  provider: LlmProvider, opts: AiReportOptions = {},
): Promise<Report> {
  const bundle = await loadReportSource(ctx, sessionId, participantId);
  const task = audience === 'facilitator' ? 'full-facilitator-report' : 'full-participant-report';
  const r = await interpretJourney({
    bundle, participantId, audience, task, provider, deps,
    policy: opts.policy, providerHost: opts.providerHost, signal: opts.signal, qualityReview: opts.qualityReview ?? true, semantic: opts.semantic,
  });
  if (r.status === 'blocked') throw new AiReportError('AI-отчёт не создан: нет разрешения', r.messages);
  if (r.status === 'error') throw new AiReportError('AI-отчёт не создан: ошибка провайдера', [r.message]);
  if (r.status === 'invalid') {
    const details = r.issues.filter((i) => i.severity === 'error').map((i) => `${i.code}: ${i.message}`);
    if (r.semantic.status === 'failed') details.push(...r.semantic.violations.map((v) => `semantic/${v.rule}: ${v.path}`), `semantic: ${r.semantic.checker}`);
    if (r.review && !r.review.passed) details.push(...r.review.violations.map((v) => `review/${v.rule}: ${v.path}`));
    throw new AiReportError('AI-отчёт не создан: ответ не прошёл проверку', details);
  }
  const context = buildJourneyContext(bundle, participantId, audience, deps);
  const output: AiReportStoredOutput = {
    schema: AI_REPORT_SCHEMA, schemaVersion: 1, kind: 'ai_interpretation', aiGenerated: true,
    synthetic: r.meta.synthetic, locale: 'ru', context,
    ai: { task, output: r.output as AiReportOutput, warnings: r.issues.filter((i) => i.severity === 'warning'), review: r.review, semantic: r.semantic, meta: r.meta },
  };
  return storeReportVersion(ctx, deps, bundle, participantId, audience, context, {
    generator: 'llm', generatorVersion: AI_REPORT_GENERATOR_VERSION, model: `${r.meta.provider}:${r.meta.model}`,
    promptVersion: r.meta.promptVersion, structuredOutput: output,
    aiReview: { status: 'needs_facilitator_review', decidedAt: null, note: null },
  });
}
