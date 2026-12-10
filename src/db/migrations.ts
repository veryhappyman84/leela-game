import { z } from 'zod';
import {
  EXPORT_FORMAT,
  ExportFile,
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
  file: ExportFile;
  warnings: string[];
}

/** Export format 1 → 2. v1 reports had no audience/versioning and are dropped (Stage B never created any). */
export function migrateExportV1toV2(raw: unknown): MigrationResult {
  const v1 = ExportFileV1.parse(raw);
  const warnings: string[] = [];
  if (v1.reports.length) warnings.push(`Отчёты формата v1 (${v1.reports.length}) не перенесены: их можно сгенерировать заново`);
  const file = ExportFile.parse({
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
