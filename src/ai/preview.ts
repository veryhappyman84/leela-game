import type { SessionBundle } from '../db/repo';
import type { ReportAudience } from '../domain/model';
import { buildJourneyContext, type ContextDeps } from '../reports/journeyContext';
import { aiContextHash, buildAiContext, type AiContext } from './contextBuilder';
import { redactContext, scanContext, type ContextFinding, type RedactionDecision } from './pii';
import { pseudonymize } from './privacy';

/**
 * Preview of exactly what would be sent to an external provider:
 * audience-filtered context → pseudonymised → facilitator redactions.
 * The consent covers this context's hash; any change needs a new consent.
 */
export interface ExternalPreview {
  context: AiContext;
  contextHash: string;
  /** Findings in the context AFTER pseudonymisation and redaction (what would still leave). */
  findings: ContextFinding[];
  /** Findings in the original context (for the facilitator's information). */
  originalFindings: number;
}

export function buildExternalPreview(bundle: SessionBundle, participantId: string, audience: ReportAudience, deps: ContextDeps, redactions: readonly RedactionDecision[] = []): ExternalPreview {
  const full = buildAiContext(buildJourneyContext(bundle, participantId, audience, deps));
  const names = bundle.participants.map((p) => p.displayName);
  const context = redactContext(pseudonymize(full, bundle).context, redactions);
  return { context, contextHash: aiContextHash(context), findings: scanContext(context, names), originalFindings: scanContext(full, names).length };
}

/** Consent for one send: provider + audience + exact context hash. */
export interface SendConsent { provider: string; audience: ReportAudience; contextHash: string; participantId: string }

export function consentStillValid(c: SendConsent | null, now: Omit<SendConsent, never>): boolean {
  return !!c && c.provider === now.provider && c.audience === now.audience && c.contextHash === now.contextHash && c.participantId === now.participantId;
}
