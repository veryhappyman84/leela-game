import { Report, type FacilitatorEdit, type ReportAudience } from '../domain/model';
import { canonicalJson } from '../lib/canonical';
import { sha256Hex } from '../lib/sha256';
import { loadSession, RepoError, type RepoContext } from '../db/repo';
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

export function contextHash(ctx: JourneyContext): string {
  return sha256Hex(canonicalJson(ctx));
}

export function reportOutput(r: Report): LocalReportOutput {
  return r.structuredOutput as LocalReportOutput;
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

export async function generateReport(
  ctx: RepoContext, deps: ContextDeps, sessionId: string, participantId: string, audience: ReportAudience,
): Promise<Report> {
  const bundle = await loadSession(ctx, sessionId);
  if (!bundle) throw new RepoError('Сессия не найдена');
  if (!bundle.session.participantIds.includes(participantId)) throw new RepoError('Участник не принадлежит этой сессии');
  const context = buildJourneyContext(bundle, participantId, audience, deps);
  const output: LocalReportOutput = {
    schema: LOCAL_REPORT_SCHEMA, schemaVersion: 1, kind: 'deterministic_summary', aiGenerated: false, locale: 'ru', context,
  };
  const { db } = ctx;
  return db.transaction('rw', db.reports, async () => {
    const prev = await db.reports.where('[participantId+audience]').equals([participantId, audience]).toArray();
    const report = Report.parse({
      id: newId(ctx),
      sessionId, participantId, audience,
      versionNumber: prev.reduce((m, r) => Math.max(m, r.versionNumber), 0) + 1,
      generator: 'local-deterministic',
      generatorVersion: GENERATOR_VERSION,
      model: 'none',
      promptVersion: 'none',
      sessionRevision: bundle.session.revision,
      inputHash: contextHash(context),
      contentVersion: deps.content.contentVersion,
      classificationVersion: deps.content.classifications.philosophicalThemes.version,
      rulesVersion: deps.rules.rulesVersion,
      createdAt: nowIso(ctx),
      status: 'draft',
      finalizedAt: null,
      completeness: context.completeness,
      structuredOutput: output,
      facilitatorEdits: [],
    });
    await db.reports.add(report);
    return report;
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

export async function finalizeReport(ctx: RepoContext, reportId: string): Promise<Report> {
  const { db } = ctx;
  return db.transaction('rw', db.reports, async () => {
    const r = await db.reports.get(reportId);
    if (!r) throw new RepoError('Отчёт не найден');
    if (r.status === 'final') throw new RepoError('Отчёт уже финальный');
    const next = Report.parse({ ...r, status: 'final', finalizedAt: nowIso(ctx) });
    await db.reports.put(next);
    return next;
  });
}
