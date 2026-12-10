import { Report, type FacilitatorEdit, type ReportAudience } from '../domain/model';
import { canonicalJson } from '../lib/canonical';
import { sha256Hex } from '../lib/sha256';
import { loadSession, RepoError, type RepoContext, type SessionBundle } from '../db/repo';
import type { InterpretMeta } from '../ai/orchestrator';
import type { AiReportOutput, QualityCheckOutput } from '../ai/schemas/outputs';
import type { OutputIssue } from '../ai/validateOutput';
import type { SemanticVerdict } from '../ai/safety';
import { buildJourneyContext, GENERATOR_VERSION, type ContextDeps, type ContextSource, type JourneyContext } from './journeyContext';

/**
 * Report versioning (Stage C §6): every generation is a new immutable version;
 * facilitator edits are appended; finalized versions are locked; a version is
 * stale when the current journey context hashes differently.
 */

export const LOCAL_REPORT_SCHEMA = 'leela-local-report';

export interface LocalReportOutput {
  schema: typeof LOCAL_REPORT_SCHEMA;
  schemaVersion: 1;
  kind: 'deterministic_summary';
  aiGenerated: false;
  locale: 'ru';
  context: JourneyContext;
}

/** AI-generated report (Stage D8): the same journey context (part A) plus the validated AI parts. */
export const AI_REPORT_SCHEMA = 'leela-ai-report-version';
export const AI_REPORT_GENERATOR_VERSION = 'ai-report/1.0';

export interface AiReportPart {
  task: string;
  output: AiReportOutput;
  /** Warnings that did not block the output (errors never get stored). */
  warnings: OutputIssue[];
  review: QualityCheckOutput | null;
  /** Semantic safety verdict (K9); "not_verified" until a real semantic checker is validated. */
  semantic?: SemanticVerdict;
  meta: InterpretMeta;
}

export interface AiReportStoredOutput {
  schema: typeof AI_REPORT_SCHEMA;
  schemaVersion: 1;
  kind: 'ai_interpretation';
  aiGenerated: true;
  /** True for the Mock provider: not produced by any AI model. */
  synthetic: boolean;
  locale: 'ru';
  context: JourneyContext;
  ai: AiReportPart;
}

export type ReportStoredOutput = LocalReportOutput | AiReportStoredOutput;

export function aiPart(r: Report): AiReportPart | null {
  const o = r.structuredOutput as ReportStoredOutput;
  return o && 'ai' in o && o.kind === 'ai_interpretation' ? o.ai : null;
}

export function contextHash(ctx: JourneyContext): string {
  return sha256Hex(canonicalJson(ctx));
}

export function reportOutput(r: Report): ReportStoredOutput {
  return r.structuredOutput as ReportStoredOutput;
}

export function currentContext(src: ContextSource, participantId: string, audience: ReportAudience, deps: ContextDeps): JourneyContext {
  return buildJourneyContext(src, participantId, audience, deps);
}

export function isStale(report: Report, src: ContextSource, deps: ContextDeps): boolean {
  return contextHash(currentContext(src, report.participantId, report.audience, deps)) !== report.inputHash;
}

/** Latest text per editable field. */
export function latestEdits(r: Report): Partial<Record<FacilitatorEdit['field'], FacilitatorEdit>> {
  const out: Partial<Record<FacilitatorEdit['field'], FacilitatorEdit>> = {};
  for (const e of r.facilitatorEdits) out[e.field] = e;
  return out;
}

const nowIso = (ctx: RepoContext) => (ctx.now ? ctx.now() : new Date()).toISOString();
const newId = (ctx: RepoContext) => (ctx.newId ? ctx.newId() : crypto.randomUUID());

export interface StoreFields {
  generator: Report['generator'];
  generatorVersion: string;
  model: string;
  promptVersion: string;
  structuredOutput: ReportStoredOutput;
  aiReview?: Report['aiReview'];
}

/** Writes a new immutable report version for (participant, audience). */
export async function storeReportVersion(
  ctx: RepoContext, deps: ContextDeps, bundle: SessionBundle, participantId: string, audience: ReportAudience,
  context: JourneyContext, fields: StoreFields,
): Promise<Report> {
  const { db } = ctx;
  return db.transaction('rw', db.reports, async () => {
    const prev = await db.reports.where('[participantId+audience]').equals([participantId, audience]).toArray();
    const report = Report.parse({
      id: newId(ctx),
      sessionId: bundle.session.id, participantId, audience,
      versionNumber: prev.reduce((m, r) => Math.max(m, r.versionNumber), 0) + 1,
      ...fields,
      sessionRevision: bundle.session.revision,
      inputHash: contextHash(context),
      contentVersion: deps.content.contentVersion,
      classificationVersion: deps.content.classifications.philosophicalThemes.version,
      rulesVersion: deps.rules.rulesVersion,
      createdAt: nowIso(ctx),
      status: 'draft',
      finalizedAt: null,
      completeness: context.completeness,
      facilitatorEdits: [],
    });
    await db.reports.add(report);
    return report;
  });
}

export async function loadReportSource(ctx: RepoContext, sessionId: string, participantId: string): Promise<SessionBundle> {
  const bundle = await loadSession(ctx, sessionId);
  if (!bundle) throw new RepoError('Сессия не найдена');
  if (!bundle.session.participantIds.includes(participantId)) throw new RepoError('Участник не принадлежит этой сессии');
  return bundle;
}

export async function generateReport(
  ctx: RepoContext, deps: ContextDeps, sessionId: string, participantId: string, audience: ReportAudience,
): Promise<Report> {
  const bundle = await loadReportSource(ctx, sessionId, participantId);
  const context = buildJourneyContext(bundle, participantId, audience, deps);
  const output: LocalReportOutput = {
    schema: LOCAL_REPORT_SCHEMA, schemaVersion: 1, kind: 'deterministic_summary', aiGenerated: false, locale: 'ru', context,
  };
  return storeReportVersion(ctx, deps, bundle, participantId, audience, context, {
    generator: 'local-deterministic', generatorVersion: GENERATOR_VERSION, model: 'none', promptVersion: 'none', structuredOutput: output,
  });
}

export async function listReports(ctx: RepoContext, participantId: string, audience?: ReportAudience): Promise<Report[]> {
  const all = await ctx.db.reports.where('participantId').equals(participantId).toArray();
  return all.filter((r) => !audience || r.audience === audience)
    .sort((a, b) => a.audience.localeCompare(b.audience) || b.versionNumber - a.versionNumber);
}

/** Appends a facilitator edit. Generated content is never touched. */
export async function addFacilitatorEdit(ctx: RepoContext, reportId: string, field: FacilitatorEdit['field'], text: string): Promise<Report> {
  const { db } = ctx;
  return db.transaction('rw', db.reports, async () => {
    const r = await db.reports.get(reportId);
    if (!r) throw new RepoError('Отчёт не найден');
    if (r.status === 'final') throw new RepoError('Финальная версия не редактируется — создайте новую версию');
    const next = Report.parse({ ...r, facilitatorEdits: [...r.facilitatorEdits, { at: nowIso(ctx), field, text }] });
    await db.reports.put(next);
    return next;
  });
}

export type AiReviewStatus = NonNullable<Report['aiReview']>['status'];

/** Review status of a report: null for local deterministic reports; legacy AI versions need review. */
export function aiReviewStatus(r: Report): AiReviewStatus | null {
  if (r.generator !== 'llm') return null;
  return r.aiReview?.status ?? 'needs_facilitator_review';
}

/** Why a report may not leave the facilitator (finalize / export / hand to the participant), or null. */
export function deliveryBlockReason(r: Report): string | null {
  const s = aiReviewStatus(r);
  if (s === 'needs_facilitator_review') return 'AI-отчёт ожидает проверки проводником (Needs Facilitator Review)';
  if (s === 'rejected') return 'AI-отчёт отклонён проводником';
  return null;
}

async function decideAiReview(ctx: RepoContext, reportId: string, status: 'approved' | 'rejected', note: string | null): Promise<Report> {
  const { db } = ctx;
  return db.transaction('rw', db.reports, async () => {
    const r = await db.reports.get(reportId);
    if (!r) throw new RepoError('Отчёт не найден');
    if (r.generator !== 'llm') throw new RepoError('Проверка нужна только AI-отчётам');
    if (r.status === 'final') throw new RepoError('Финальная версия не меняется');
    if (aiReviewStatus(r) !== 'needs_facilitator_review') throw new RepoError('Решение по этому AI-отчёту уже принято — создайте новую версию');
    const next = Report.parse({ ...r, aiReview: { status, decidedAt: nowIso(ctx), note: note?.trim() || null } });
    await db.reports.put(next);
    return next;
  });
}

/** Facilitator confirms the AI report may be given to the participant. */
export const approveAiReport = (ctx: RepoContext, reportId: string, note: string | null = null) => decideAiReview(ctx, reportId, 'approved', note);
/** Facilitator rejects the AI report; the version stays in history but cannot be delivered. */
export const rejectAiReport = (ctx: RepoContext, reportId: string, note: string | null = null) => decideAiReview(ctx, reportId, 'rejected', note);

export async function finalizeReport(ctx: RepoContext, reportId: string): Promise<Report> {
  const { db } = ctx;
  return db.transaction('rw', db.reports, async () => {
    const r = await db.reports.get(reportId);
    if (!r) throw new RepoError('Отчёт не найден');
    if (r.status === 'final') throw new RepoError('Отчёт уже финальный');
    const blocked = deliveryBlockReason(r);
    if (blocked) throw new RepoError(`${blocked}: утверждение невозможно`);
    const next = Report.parse({ ...r, status: 'final', finalizedAt: nowIso(ctx) });
    await db.reports.put(next);
    return next;
  });
}
