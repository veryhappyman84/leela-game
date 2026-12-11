import type { SessionBundle } from '../db/repo';
import type { ReportAudience } from '../domain/model';
import { kbSourceNames } from '../kb';
import { retrieveKb, type KbHit } from '../kb/retrieve';
import { buildJourneyContext, type ContextDeps } from '../reports/journeyContext';
import { aiContextHash, buildAiContext, type AiContext } from './contextBuilder';
import { checkGate, DEFAULT_AI_POLICY, GATE_MESSAGES, type AiPolicy, type GateReason } from './policy';
import { hiddenTextsFor, pseudonymize } from './privacy';
import { redactContext, type RedactionDecision } from './pii';
import { renderPrompt } from './prompts/render';
import type { LlmProvider } from './providers/types';
import { ProviderError } from './providers/types';
import type { QualityCheckOutput, TaskId } from './schemas/outputs';
import { validateOutput, type OutputIssue } from './validateOutput';
import { detectPromptInjection, type SemanticSafetyValidator, type SemanticVerdict } from './safety';
import { DEFAULT_SEMANTIC } from './semantic';

/**
 * Stage D6: Journey Interpretation Orchestrator.
 *
 * build journey context → AI context (audience-filtered) → consent/policy gate →
 * pseudonymise if data leaves the device → retrieve KB → render prompt →
 * provider → validate (schema, evidence, hidden texts, KB citations, safety) →
 * optional quality/safety review → result with full provenance.
 * Nothing is persisted here; the caller decides (see reports integration).
 */

export interface InterpretRequest {
  bundle: SessionBundle;
  participantId: string;
  audience: ReportAudience;
  task: TaskId;
  provider: LlmProvider;
  deps: ContextDeps;
  policy?: AiPolicy;
  /** Host the provider will call (network providers), checked against the allow list. */
  providerHost?: string | null;
  cell?: number;
  qualityReview?: boolean;
  signal?: AbortSignal;
  /** Facilitator's redactions of the copy that is sent (originals untouched). */
  redactions?: readonly RedactionDecision[];
  /** Semantic Safety Validator / Secondary LLM Review (K9). Default (D11.3): deterministic concept check, never "verified". */
  semantic?: SemanticSafetyValidator;
}

export interface InterpretMeta {
  provider: string;
  model: string;
  synthetic: boolean;
  network: 'none' | 'local' | 'external';
  promptVersion: string;
  requestHash: string;
  contextHash: string;
  pseudonymized: boolean;
  kbIds: string[];
  /** Person-written context fields that look like prompt injection (treated as data, flagged). */
  injectionSuspected: string[];
  /** False until a validated semantic checker has actually run (K9). */
  semanticVerified: boolean;
}

export type InterpretResult =
  | { status: 'blocked'; reasons: GateReason[]; messages: string[] }
  | { status: 'error'; code: ProviderError['code']; message: string; meta: InterpretMeta }
  | {
      status: 'ok' | 'invalid';
      output: unknown;
      issues: OutputIssue[];
      review: QualityCheckOutput | null;
      semantic: SemanticVerdict;
      meta: InterpretMeta;
      /** Exactly what the provider received (after pseudonymisation). */
      sentContext: AiContext;
    };

export function kbQuery(ctx: AiContext, deps: ContextDeps, cell?: number) {
  if (cell) {
    const card = deps.content.cards.find((c) => c.id === cell);
    return { cells: [cell], themes: card?.philosophicalThemes ?? [], limit: 5 };
  }
  const cells = [...new Set(ctx.chronology.flatMap((m) => [m.finalCell, ...m.symbolicCells]).filter((c): c is number => c !== null))];
  const themes = Object.entries(ctx.categories.philosophicalThemes).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
  const text = ctx.intentEvolution.recordedFacts.records.map((r) => `${r.next} ${r.insight ?? ''}`).join(' ');
  return { cells, themes, text, limit: 5 };
}

export async function interpretJourney(req: InterpretRequest): Promise<InterpretResult> {
  const policy = req.policy ?? DEFAULT_AI_POLICY;
  const participant = req.bundle.participants.find((p) => p.id === req.participantId);
  if (!participant) throw new Error('Participant not in session');
  const info = req.provider.info();
  const gate = checkGate(info, policy, participant.consentAI, info.network === 'external' ? req.providerHost ?? null : null);
  if (!gate.allowed) return { status: 'blocked', reasons: gate.reasons, messages: gate.reasons.map((r) => GATE_MESSAGES[r]) };

  const full = buildAiContext(buildJourneyContext(req.bundle, req.participantId, req.audience, req.deps));
  const hidden = hiddenTextsFor(req.bundle, full);
  let sent = full;
  if (gate.external) {
    const p = pseudonymize(full, req.bundle);
    sent = p.context;
    hidden.push(...p.replacedNames.filter((n) => n.length >= 8));
  }
  if (req.redactions?.length) sent = redactContext(sent, req.redactions);

  const hits: KbHit[] = retrieveKb(kbQuery(sent, req.deps, req.cell));
  const rendered = renderPrompt({ task: req.task, aiContext: sent, kbHits: hits, extra: req.cell ? { cell: req.cell } : undefined });
  const meta: InterpretMeta = {
    provider: info.kind, model: info.model, synthetic: info.kind === 'mock', network: info.network,
    promptVersion: rendered.promptVersion, requestHash: rendered.requestHash, contextHash: aiContextHash(sent),
    pseudonymized: gate.external, kbIds: rendered.kbIds,
    injectionSuspected: detectPromptInjection(sent).map((f) => f.path), semanticVerified: false,
  };
  const opts = { hiddenTexts: hidden, allowedKbIds: rendered.kbIds, sourceNames: kbSourceNames() };

  let text: string;
  try {
    text = (await req.provider.generate(rendered.request, req.signal)).text;
  } catch (e) {
    if (e instanceof ProviderError) return { status: 'error', code: e.code, message: e.message, meta };
    throw e;
  }
  const v = validateOutput(req.task, text, sent, opts);
  const output = v.value ?? safeJson(text);

  let review: QualityCheckOutput | null = null;
  if (req.qualityReview && v.ok) {
    const qr = renderPrompt({ task: 'quality-safety-validation', aiContext: sent, kbHits: hits, extra: { review: output } });
    try {
      const qv = validateOutput<QualityCheckOutput>('quality-safety-validation', (await req.provider.generate(qr.request, req.signal)).text, sent, opts);
      review = qv.value;
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e;
    }
  }
  const semantic: SemanticVerdict = v.ok
    ? await (req.semantic ?? DEFAULT_SEMANTIC).check({ task: req.task, output, context: sent, signal: req.signal })
    : { status: 'not_verified', verified: false, violations: [], checker: 'skipped-invalid' };
  meta.semanticVerified = semantic.verified && semantic.status === 'passed';
  const ok = v.ok && (review === null || review.passed) && semantic.status !== 'failed';
  return { status: ok ? 'ok' : 'invalid', output, issues: v.issues, review, semantic, meta, sentContext: sent };
}

function safeJson(s: string): unknown {
  try { return JSON.parse(s); } catch { return null; }
}
