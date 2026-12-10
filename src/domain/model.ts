import { z } from 'zod';
import { TOPIC_KEYS } from '../content/schema';

/**
 * Persistent data model (DEVELOPER.md §3). Zod schemas are the single source of
 * truth: they type the code, guard IndexedDB writes and validate JSON imports.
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
  /** Incremented on every write that belongs to this session. */
  revision: z.number().int().min(0),
});
export type Session = z.infer<typeof Session>;

/** Self-ratings 0–10 keyed by a free label; a missing answer is null, never 0. */
export const Ratings = z.record(z.string().min(1).max(100), z.number().int().min(0).max(10).nullable());

export const IntentCategory = z.enum([...TOPIC_KEYS, 'other']);

export const Participant = z.strictObject({
  id,
  sessionId: id,
  displayName: z.string().trim().min(1).max(80),
  /** Immutable once created. */
  initialIntent: z.string().trim().min(1).max(2000),
  intentCategory: IntentCategory,
  initialRatings: Ratings,
  finalIntent: z.string().max(2000).nullable(),
  finalRatings: Ratings,
  answerStatus: z.enum(['pending', 'answered', 'skipped']),
  insights: z.string().max(5000),
  intendedAction: z.string().max(2000),
  consentAI: z.boolean(),
  consentSharing: z.boolean(),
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
]);
export type EventType = z.infer<typeof EventType>;

export const TransitionType = z.enum([
  'blocked_entry', // waiting player rolled not-6: no movement
  'entry', // 6 while waiting: birth (1) then entry cell (6)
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

export const ReflectionVisibility = z.enum(['private', 'facilitator', 'group']);

export const Reflection = z.strictObject({
  id,
  sessionId: id,
  participantId: id,
  eventId: id.nullable(),
  authorRole: z.enum(['player', 'facilitator']),
  authorId: id,
  text: z.string().trim().min(1).max(10000),
  visibility: ReflectionVisibility,
  createdAt: isoUtc,
});
export type Reflection = z.infer<typeof Reflection>;

export const Report = z.strictObject({
  id,
  participantId: id,
  sessionRevision: z.number().int().min(0),
  inputHash: z.string().min(1),
  model: z.string().min(1),
  promptVersion: z.string().min(1),
  contentVersion: z.string().min(1),
  createdAt: isoUtc,
  status: z.enum(['draft', 'final', 'interim', 'failed']),
  structuredOutput: z.unknown(),
  facilitatorEdits: z.array(z.strictObject({ at: isoUtc, text: z.string() })),
});
export type Report = z.infer<typeof Report>;

export const EXPORT_FORMAT = 'leela-ai-export';
export const EXPORT_FORMAT_VERSION = 1;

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
  reports: z.array(Report),
});
export type ExportFile = z.infer<typeof ExportFile>;
