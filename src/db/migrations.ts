import { z } from 'zod';
import {
  EXPORT_FORMAT,
  DiscussionRecord,
  ExportFile,
  FinalIntentRecord,
  IntentRecord,
  Report,
  GameEvent,
  Participant,
  Reflection,
  SELF_ASSESSMENT_KEYS,
  Session,
  defaultPermissions,
  emptyAssessment,
  type SelfAssessment,
} from '../domain/model';

/**
 * Data migrations for stored records and export files.
 * Used by both the IndexedDB upgrade (db.ts, version 2) and JSON import of
 * format version 1 files. Old shapes are frozen here; never edit them.
 */

const id = z.string().min(1).max(100);
const isoUtc = z.iso.datetime({ offset: false });

// ---- v1 shapes (Stage B, export formatVersion 1, DB version 1) ----

const RatingsV1 = z.record(z.string().min(1).max(100), z.number().int().min(0).max(10).nullable());

export const ParticipantV1 = z.strictObject({
  id,
  sessionId: id,
  displayName: z.string().trim().min(1).max(80),
  initialIntent: z.string().trim().min(1).max(2000),
  intentCategory: z.string(),
  initialRatings: RatingsV1,
  finalIntent: z.string().max(2000).nullable(),
  finalRatings: RatingsV1,
  answerStatus: z.enum(['pending', 'answered', 'skipped']),
  insights: z.string().max(5000),
  intendedAction: z.string().max(2000),
  consentAI: z.boolean(),
  consentSharing: z.boolean(),
});

export const ReflectionV1 = z.strictObject({
  id,
  sessionId: id,
  participantId: id,
  eventId: id.nullable(),
  authorRole: z.enum(['player', 'facilitator']),
  authorId: id,
  text: z.string().trim().min(1).max(10000),
  visibility: z.enum(['private', 'facilitator', 'group']),
  createdAt: isoUtc,
});

export const ExportFileV1 = z.strictObject({
  format: z.literal(EXPORT_FORMAT),
  formatVersion: z.literal(1),
  exportedAt: isoUtc,
  appVersion: z.string(),
  contentVersion: z.string(),
  sessions: z.array(Session),
  participants: z.array(ParticipantV1),
  events: z.array(GameEvent),
  reflections: z.array(ReflectionV1),
  reports: z.array(z.unknown()),
});

// ---- v2 shapes (Stage C, export formatVersion 2, DB version 2) ----

export const IntentRecordV2 = z.strictObject({
  id, sessionId: id, participantId: id,
  kind: z.enum(['intermediate', 'final']),
  eventId: id, createdAt: isoUtc,
  moveNumber: z.number().int().min(0),
  currentCell: z.number().int().min(1).max(72).nullable(),
  previousIntent: z.string().min(1).max(2000),
  newIntent: z.string().trim().min(1).max(2000),
  reason: z.string().max(2000),
  insight: z.string().max(5000),
  facilitatorComment: z.string().max(5000),
  confirmedByParticipant: z.literal(true),
});
export type IntentRecordV2 = z.infer<typeof IntentRecordV2>;

/** v2 report: completeness was 'complete' | 'interim'; otherwise identical. */
export const ReportV2 = Report.extend({ completeness: z.enum(['complete', 'interim']) });

export const ExportFileV2 = z.strictObject({
  format: z.literal(EXPORT_FORMAT),
  formatVersion: z.literal(2),
  exportedAt: isoUtc,
  appVersion: z.string(),
  contentVersion: z.string(),
  sessions: z.array(Session),
  participants: z.array(Participant),
  events: z.array(GameEvent),
  reflections: z.array(Reflection),
  intents: z.array(IntentRecordV2),
  discussions: z.array(DiscussionRecord),
  reports: z.array(ReportV2),
});

// ---- converters ----

/** Keeps only known metric keys with values 1–10; everything else becomes null. */
export function ratingsV1ToAssessment(r: Record<string, number | null>): SelfAssessment {
  const out = emptyAssessment();
  for (const k of SELF_ASSESSMENT_KEYS) {
    const v = r[k];
    if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 10) out[k] = v;
  }
  return out;
}

export function participantV1toV2(p: z.infer<typeof ParticipantV1>): Participant {
  return Participant.parse({
    ...p,
    intentCategory: p.intentCategory,
    initialRatings: ratingsV1ToAssessment(p.initialRatings),
    finalRatings: ratingsV1ToAssessment(p.finalRatings),
    allowReportExport: false,
  });
}

/** Visibility values keep their meaning; permissions start at "default" (follow visibility). */
export function reflectionV1toV2(r: z.infer<typeof ReflectionV1>): Reflection {
  return Reflection.parse({ ...r, permissions: defaultPermissions(), permissionsUpdatedAt: null });
}

export interface MigrationResult {
  file: unknown;
  warnings: string[];
}

export interface DataV2 {
  sessions: Session[];
  participants: Participant[];
  events: GameEvent[];
  intents: IntentRecordV2[];
  reports: z.infer<typeof ReportV2>[];
}

export interface DataV3 {
  participants: Participant[];
  intents: IntentRecord[];
  reports: Report[];
  notes: string[];
}

/**
 * Data model 2 → 3 (Intent Evolution: single source of truth).
 *  - Final intent records get the extended structure. Fields that did not exist
 *    in v2 stay empty; journeyStatus stays null (it was not recorded then).
 *  - The participant's legacy "insights" / "intended action" move into the
 *    latest final record only when one exists (it was already confirmed by the
 *    participant). Without a final record nothing is created: no fictitious
 *    confirmation; the text stays in the read-only legacy field.
 *  - The legacy participant.finalIntent is cleared when a final record holds it.
 *  - Report completeness: complete → completed; interim of an ended session →
 *    incomplete; other interim stays interim. Report content is not touched.
 */
export function migrateDataV2toV3(d: DataV2): DataV3 {
  const seq = new Map(d.events.map((e) => [e.id, e.sequence]));
  const bySeq = (a: IntentRecordV2, b: IntentRecordV2) => (seq.get(a.eventId) ?? 0) - (seq.get(b.eventId) ?? 0);
  const participants = new Map(d.participants.map((p) => [p.id, { ...p }]));
  const notes: string[] = [];
  const out: IntentRecord[] = [];
  for (const pid of new Set(d.intents.map((i) => i.participantId))) {
    const own = d.intents.filter((i) => i.participantId === pid).sort(bySeq);
    const p = participants.get(pid);
    const finals = own.filter((i) => i.kind === 'final');
    const latestFinal = finals[finals.length - 1];
    let lastIntermediate: string | null = null;
    for (const i of own) {
      if (i.kind === 'intermediate') {
        lastIntermediate = i.newIntent;
        out.push(IntentRecord.parse({ ...i, kind: 'intermediate' }));
        continue;
      }
      let insight = i.insight;
      let nextActions = '';
      if (p && i === latestFinal) {
        if (p.insights.trim() && (!insight.trim() || insight === p.insights)) {
          insight = p.insights; p.insights = '';
          notes.push(`participant ${pid}: insights → final intent ${i.id}`);
        }
        if (p.intendedAction.trim()) {
          nextActions = p.intendedAction; p.intendedAction = '';
          notes.push(`participant ${pid}: intendedAction → final intent ${i.id}`);
        }
        if (p.finalIntent !== null) { p.finalIntent = null; }
      }
      out.push(FinalIntentRecord.parse({
        ...i, kind: 'final', insight,
        initialIntent: p?.initialIntent ?? i.previousIntent,
        lastIntermediateIntent: lastIntermediate,
        answerToInitialQuestion: '', openQuestions: '', nextActions,
        journeyStatus: null, migratedFrom: 'v2',
      }));
    }
  }
  const sessionStatus = new Map(d.sessions.map((s) => [s.id, s.status]));
  const reports = d.reports.map((r) => {
    const st = sessionStatus.get(r.sessionId);
    const completeness = r.completeness === 'complete' ? 'completed'
      : st === 'completed' || st === 'ended_early' ? 'incomplete' : 'interim';
    return Report.parse({ ...r, completeness });
  });
  return { participants: [...participants.values()].map((p) => Participant.parse(p)), intents: out, reports, notes };
}

/** Export format 2 → 3. */
export function migrateExportV2toV3(raw: unknown): MigrationResult {
  const v2 = ExportFileV2.parse(raw);
  const d = migrateDataV2toV3(v2);
  const file = ExportFile.parse({ ...v2, formatVersion: 3, participants: d.participants, intents: d.intents, reports: d.reports });
  return { file, warnings: [] };
}

/** Export format 1 → 2. v1 reports had no audience/versioning and are dropped (Stage B never created any). */
export function migrateExportV1toV2(raw: unknown): MigrationResult {
  const v1 = ExportFileV1.parse(raw);
  const warnings: string[] = [];
  if (v1.reports.length) warnings.push(`Отчёты формата v1 (${v1.reports.length}) не перенесены: их можно сгенерировать заново`);
  const file = ExportFileV2.parse({
    ...v1,
    formatVersion: 2,
    participants: v1.participants.map(participantV1toV2),
    reflections: v1.reflections.map(reflectionV1toV2),
    intents: [],
    discussions: [],
    reports: [],
  });
  return { file, warnings };
}
