import { z } from 'zod';
import { TOPIC_KEYS } from '../content/schema';

/**
 * Persistent data model (DEVELOPER.md §3, Stage C decisions). Zod schemas are the
 * single source of truth: they type the code, guard IndexedDB writes and
 * validate JSON imports. Older shapes live in src/db/migrations.ts.
 */

const id = z.string().min(1).max(100);
const isoUtc = z.iso.datetime({ offset: false });
const cell = z.number().int().min(1).max(72);

export const SessionMode = z.enum(['individual', 'group']);
export const SessionStatus = z.enum(['draft', 'active', 'paused', 'completed', 'ended_early']);

export const PauseInterval = z.strictObject({
  start: isoUtc,
  end: isoUtc.nullable(),
});
export type PauseInterval = z.infer<typeof PauseInterval>;

export const Session = z.strictObject({
  id,
  title: z.string().max(200),
  mode: SessionMode,
  boardEdition: z.string().min(1),
  rulesVersion: z.string().min(1),
  contentVersion: z.string().min(1),
  createdAt: isoUtc,
  startedAt: isoUtc.nullable(),
  endedAt: isoUtc.nullable(),
  status: SessionStatus,
  facilitatorId: id,
  participantIds: z.array(id).min(1),
  pauseIntervals: z.array(PauseInterval),
  /** Incremented on every write that belongs to this session (journal revision). */
  revision: z.number().int().min(0),
});
export type Session = z.infer<typeof Session>;

// ---------------------------------------------------------------------------
// Self-assessment (Q4): seven optional metrics, integers 1–10, missing = null.
// Not clinical measurements and not spiritual scores.
// ---------------------------------------------------------------------------

export const SELF_ASSESSMENT_KEYS = [
  'intentClarity',
  'innerPeace',
  'emotionalBalance',
  'selfUnderstanding',
  'lifeDirection',
  'innerConfidence',
  'readinessForChange',
] as const;
export type SelfAssessmentKey = (typeof SELF_ASSESSMENT_KEYS)[number];

const score = z.number().int().min(1).max(10).nullable();
export const SelfAssessment = z.strictObject(
  Object.fromEntries(SELF_ASSESSMENT_KEYS.map((k) => [k, score])) as Record<SelfAssessmentKey, typeof score>,
);
export type SelfAssessment = z.infer<typeof SelfAssessment>;

export const emptyAssessment = (): SelfAssessment =>
  Object.fromEntries(SELF_ASSESSMENT_KEYS.map((k) => [k, null])) as SelfAssessment;

export const IntentCategory = z.enum([...TOPIC_KEYS, 'other']);
export const TopicKeySchema = z.enum(TOPIC_KEYS);

export const Participant = z.strictObject({
  id,
  sessionId: id,
  displayName: z.string().trim().min(1).max(80),
  /** Immutable once created. */
  initialIntent: z.string().trim().min(1).max(2000),
  intentCategory: IntentCategory,
  /** "Before" self-assessment; editable only until the participant's first move. */
  initialRatings: SelfAssessment,
  /** Latest final intent (each version is kept in the intents table). */
  finalIntent: z.string().max(2000).nullable(),
  finalRatings: SelfAssessment,
  answerStatus: z.enum(['pending', 'answered', 'skipped']),
  insights: z.string().max(5000),
  intendedAction: z.string().max(2000),
  /** Consent to send this participant's permitted data to an external LLM (Stage D). */
  consentAI: z.boolean(),
  /** Consent to compare with other games / share beyond the facilitator. */
  consentSharing: z.boolean(),
  /** Participant allowed exporting their reports (PDF / JSON) from this device. */
  allowReportExport: z.boolean(),
});
export type Participant = z.infer<typeof Participant>;

export const EventType = z.enum([
  'session_started',
  'session_paused',
  'session_resumed',
  'session_ended',
  /** A die roll (physical die entered manually, or digital). */
  'roll',
  /** Facilitator records the actual cell directly (no die value). */
  'cell_recorded',
  /** Compensating event: cancels supersedesEventId; the original stays for audit. */
  'void',
  /** An intermediate intent was recorded (details in the intents table). */
  'intent_updated',
  /** A final intent version was recorded. */
  'intent_finalized',
]);
export type EventType = z.infer<typeof EventType>;

export const TransitionType = z.enum([
  'blocked_entry', // waiting player rolled not-6: no movement
  'entry', // 6 while waiting: symbolic birth (1) then first landing (6)
  'move', // plain move, landed == final
  'arrow', // final > landed
  'snake', // final < landed
  'overshoot', // past max cell: no movement
  'manual_position', // cell_recorded
]);
export type TransitionType = z.infer<typeof TransitionType>;

export const GameEvent = z.strictObject({
  id,
  sessionId: id,
  participantId: id.nullable(),
  /** Monotonic per session, starting at 1. */
  sequence: z.number().int().min(1),
  timestampUTC: isoUtc,
  type: EventType,
  dice: z.number().int().min(1).max(6).nullable(),
  fromCell: cell.nullable(),
  landedCell: cell.nullable(),
  finalCell: cell.nullable(),
  transitionType: TransitionType.nullable(),
  source: z.enum(['manual', 'digital']),
  /** True when the facilitator changed what the rules engine suggested. */
  manualOverride: z.boolean(),
  supersedesEventId: id.nullable(),
  ruleVersion: z.string().min(1),
  durationMs: z.number().int().min(0).nullable(),
  comment: z.string().max(1000),
});
export type GameEvent = z.infer<typeof GameEvent>;

// ---------------------------------------------------------------------------
// Notes: visibility + independent permissions (Stage C privacy decision)
// ---------------------------------------------------------------------------

/**
 * private     — author only
 * facilitator — author and facilitator
 * participant — facilitator and the specific participant the note is about
 * group       — all participants of the session
 */
export const ReflectionVisibility = z.enum(['private', 'facilitator', 'participant', 'group']);
export type ReflectionVisibility = z.infer<typeof ReflectionVisibility>;

/**
 * default — follow visibility (never for private notes)
 * include — explicit author consent: include even beyond visibility
 * exclude — never include
 */
export const PermissionValue = z.enum(['default', 'include', 'exclude']);
export type PermissionValue = z.infer<typeof PermissionValue>;

export const NotePermissions = z.strictObject({
  participantReport: PermissionValue,
  facilitatorReport: PermissionValue,
  ai: PermissionValue,
  pdf: PermissionValue,
});
export type NotePermissions = z.infer<typeof NotePermissions>;

export const defaultPermissions = (): NotePermissions => ({
  participantReport: 'default', facilitatorReport: 'default', ai: 'default', pdf: 'default',
});

export const Reflection = z.strictObject({
  id,
  sessionId: id,
  participantId: id,
  eventId: id.nullable(),
  authorRole: z.enum(['player', 'facilitator']),
  authorId: id,
  text: z.string().trim().min(1).max(10000),
  visibility: ReflectionVisibility,
  permissions: NotePermissions,
  /** When the author last changed permissions (explicit consent record). */
  permissionsUpdatedAt: isoUtc.nullable(),
  createdAt: isoUtc,
});
export type Reflection = z.infer<typeof Reflection>;

// ---------------------------------------------------------------------------
// Intent evolution
// ---------------------------------------------------------------------------

export const IntentRecord = z.strictObject({
  id,
  sessionId: id,
  participantId: id,
  kind: z.enum(['intermediate', 'final']),
  /** Journal event (intent_updated / intent_finalized) that orders this record. */
  eventId: id,
  createdAt: isoUtc,
  /** Number of the participant's effective moves at the time of the record. */
  moveNumber: z.number().int().min(0),
  currentCell: cell.nullable(),
  previousIntent: z.string().min(1).max(2000),
  newIntent: z.string().trim().min(1).max(2000),
  reason: z.string().max(2000),
  insight: z.string().max(5000),
  facilitatorComment: z.string().max(5000),
  /** Every change must be confirmed by the participant. */
  confirmedByParticipant: z.literal(true),
});
export type IntentRecord = z.infer<typeof IntentRecord>;

/** Discussion themes of a move, confirmed by the facilitator. Latest record per event wins. */
export const DiscussionRecord = z.strictObject({
  id,
  sessionId: id,
  participantId: id,
  eventId: id,
  topics: z.array(TopicKeySchema).refine((a) => new Set(a).size === a.length, 'duplicate topics'),
  confirmedAt: isoUtc,
});
export type DiscussionRecord = z.infer<typeof DiscussionRecord>;

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

export const ReportAudience = z.enum(['participant', 'facilitator']);
export type ReportAudience = z.infer<typeof ReportAudience>;

export const FacilitatorEdit = z.strictObject({
  at: isoUtc,
  field: z.enum(['commentary', 'conclusions', 'recommendations']),
  text: z.string().max(20000),
});
export type FacilitatorEdit = z.infer<typeof FacilitatorEdit>;

export const Report = z.strictObject({
  id,
  sessionId: id,
  participantId: id,
  audience: ReportAudience,
  /** 1, 2, 3… per (participant, audience). */
  versionNumber: z.number().int().min(1),
  generator: z.enum(['local-deterministic', 'llm']),
  generatorVersion: z.string().min(1),
  /** LLM model id; "none" for local deterministic reports. */
  model: z.string().min(1),
  promptVersion: z.string().min(1),
  sessionRevision: z.number().int().min(0),
  /** SHA-256 of the canonical report input; differs from current → report is stale. */
  inputHash: z.string().regex(/^[0-9a-f]{64}$/),
  contentVersion: z.string().min(1),
  classificationVersion: z.string().min(1),
  rulesVersion: z.string().min(1),
  createdAt: isoUtc,
  status: z.enum(['draft', 'final']),
  finalizedAt: isoUtc.nullable(),
  completeness: z.enum(['complete', 'interim']),
  /** Immutable generated content. */
  structuredOutput: z.unknown(),
  /** Append-only facilitator edits; latest per field is current. */
  facilitatorEdits: z.array(FacilitatorEdit),
});
export type Report = z.infer<typeof Report>;

export const EXPORT_FORMAT = 'leela-ai-export';
export const EXPORT_FORMAT_VERSION = 2;

export const ExportFile = z.strictObject({
  format: z.literal(EXPORT_FORMAT),
  formatVersion: z.literal(EXPORT_FORMAT_VERSION),
  exportedAt: isoUtc,
  appVersion: z.string(),
  contentVersion: z.string(),
  sessions: z.array(Session),
  participants: z.array(Participant),
  events: z.array(GameEvent),
  reflections: z.array(Reflection),
  intents: z.array(IntentRecord),
  discussions: z.array(DiscussionRecord),
  reports: z.array(Report),
});
export type ExportFile = z.infer<typeof ExportFile>;
