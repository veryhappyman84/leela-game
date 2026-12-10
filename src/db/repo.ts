import type { BoardRules } from '../domain/boardRules';
import {
  DiscussionRecord,
  ExportFile,
  EXPORT_FORMAT,
  EXPORT_FORMAT_VERSION,
  FinalIntentRecord,
  GameEvent,
  IntermediateIntentRecord,
  IntentRecord,
  NotePermissions,
  Participant,
  Reflection,
  SelfAssessment,
  Session,
  defaultPermissions,
  emptyAssessment,
  type EventType,
  type ExportFile as ExportFileT,
  type IntentCategory,
  type ReflectionVisibility,
  type Report,
} from '../domain/model';
import type { TopicKey } from '../content/schema';
import { migrateExportV1toV2, migrateExportV2toV3 } from './migrations';
import {
  JournalError,
  overrideFinalCell,
  proposeCellRecord,
  proposeRoll,
  replay,
  type MoveProposal,
  type ParticipantState,
} from '../domain/journal';
import type { LeelaDB } from './db';
import { finalIntentValidity, journeyCompletion } from '../domain/journeyStatus';
import { activeMsBetween } from './time';
import type { z } from 'zod';

export const APP_VERSION = '0.4.0';
export const LOCAL_FACILITATOR_ID = 'local-facilitator';

export interface RepoContext {
  db: LeelaDB;
  rules: BoardRules;
  contentVersion: string;
  now?: () => Date;
  newId?: () => string;
}

const nowIso = (ctx: RepoContext) => (ctx.now ? ctx.now() : new Date()).toISOString();
const newId = (ctx: RepoContext) => (ctx.newId ? ctx.newId() : crypto.randomUUID());

export class RepoError extends Error {}

export interface NewParticipantInput {
  displayName: string;
  initialIntent: string;
  intentCategory: z.infer<typeof IntentCategory>;
  initialRatings?: Partial<SelfAssessment>;
}

export interface NewSessionInput {
  title: string;
  mode: 'individual' | 'group';
  participants: NewParticipantInput[];
}

export interface SessionBundle {
  session: Session;
  participants: Participant[];
  events: GameEvent[];
  reflections: Reflection[];
  intents: IntentRecord[];
  discussions: DiscussionRecord[];
  reports: Report[];
}

export async function createSession(ctx: RepoContext, input: NewSessionInput): Promise<SessionBundle> {
  if (input.participants.length === 0) throw new RepoError('Нужен хотя бы один участник');
  if (input.mode === 'individual' && input.participants.length !== 1) {
    throw new RepoError('В индивидуальной сессии ровно один участник');
  }
  const sessionId = newId(ctx);
  const participants = input.participants.map((p) =>
    Participant.parse({
      id: newId(ctx),
      sessionId,
      displayName: p.displayName,
      initialIntent: p.initialIntent,
      intentCategory: p.intentCategory,
      initialRatings: { ...emptyAssessment(), ...p.initialRatings },
      finalIntent: null,
      finalRatings: emptyAssessment(),
      answerStatus: 'pending',
      insights: '',
      intendedAction: '',
      consentAI: false,
      consentSharing: false,
      allowReportExport: false,
    }),
  );
  const session = Session.parse({
    id: sessionId,
    title: input.title.trim(),
    mode: input.mode,
    boardEdition: ctx.rules.boardEdition,
    rulesVersion: ctx.rules.rulesVersion,
    contentVersion: ctx.contentVersion,
    createdAt: nowIso(ctx),
    startedAt: null,
    endedAt: null,
    status: 'draft',
    facilitatorId: LOCAL_FACILITATOR_ID,
    participantIds: participants.map((p) => p.id),
    pauseIntervals: [],
    revision: 0,
  });
  await ctx.db.transaction('rw', ctx.db.sessions, ctx.db.participants, async () => {
    await ctx.db.sessions.add(session);
    await ctx.db.participants.bulkAdd(participants);
  });
  return { session, participants, events: [], reflections: [], intents: [], discussions: [], reports: [] };
}

export async function loadSession(ctx: RepoContext, sessionId: string): Promise<SessionBundle | null> {
  const session = await ctx.db.sessions.get(sessionId);
  if (!session) return null;
  const [participants, events, reflections, intents, discussions, reports] = await Promise.all([
    ctx.db.participants.where('sessionId').equals(sessionId).toArray(),
    ctx.db.events.where('sessionId').equals(sessionId).sortBy('sequence'),
    ctx.db.reflections.where('sessionId').equals(sessionId).sortBy('createdAt'),
    ctx.db.intents.where('sessionId').equals(sessionId).sortBy('createdAt'),
    ctx.db.discussions.where('sessionId').equals(sessionId).sortBy('confirmedAt'),
    ctx.db.reports.where('sessionId').equals(sessionId).sortBy('createdAt'),
  ]);
  const order = new Map(session.participantIds.map((id, i) => [id, i]));
  participants.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  const seq = new Map(events.map((e) => [e.id, e.sequence]));
  intents.sort((a, b) => seq.get(a.eventId)! - seq.get(b.eventId)!);
  return { session, participants, events, reflections, intents, discussions, reports };
}

export async function listSessions(ctx: RepoContext): Promise<Session[]> {
  return (await ctx.db.sessions.orderBy('createdAt').reverse().toArray());
}

export function participantState(ctx: RepoContext, events: readonly GameEvent[], participantId: string): ParticipantState {
  return replay(events, participantId, ctx.rules);
}

// ---------------------------------------------------------------------------
// Event appends (single rw transaction each: read session → validate → append)
// ---------------------------------------------------------------------------

interface AppendSpec {
  type: EventType;
  participantId: string | null;
  proposal?: MoveProposal;
  manualOverride?: boolean;
  supersedesEventId?: string | null;
  comment?: string;
  mutate?: (s: Session, at: string) => void;
  /** Extra writes inside the same transaction (e.g. the intent record for this event). */
  after?: (ev: GameEvent, at: string) => Promise<void>;
}

/** The guard validates the current state and may return the computed parts of the event. */
type Guard = (s: Session, events: GameEvent[]) => Partial<AppendSpec> | void;

async function append(ctx: RepoContext, sessionId: string, baseSpec: AppendSpec, guard: Guard): Promise<GameEvent> {
  const { db } = ctx;
  return db.transaction('rw', [db.sessions, db.events, db.intents, db.participants], async () => {
    const session = await db.sessions.get(sessionId);
    if (!session) throw new RepoError('Сессия не найдена');
    const events = await db.events.where('sessionId').equals(sessionId).sortBy('sequence');
    const spec: AppendSpec = { ...baseSpec, ...(guard(session, events) ?? {}) };
    const at = nowIso(ctx);
    const last = events[events.length - 1];
    const p = spec.proposal;
    const ev = GameEvent.parse({
      id: newId(ctx),
      sessionId,
      participantId: spec.participantId,
      sequence: (last?.sequence ?? 0) + 1,
      timestampUTC: at,
      type: spec.type,
      dice: p?.dice ?? null,
      fromCell: p?.fromCell ?? null,
      landedCell: p?.landedCell ?? null,
      finalCell: p?.finalCell ?? null,
      transitionType: p?.transitionType ?? null,
      source: 'manual',
      manualOverride: spec.manualOverride ?? false,
      supersedesEventId: spec.supersedesEventId ?? null,
      ruleVersion: ctx.rules.rulesVersion,
      durationMs: last ? activeMsBetween(session.pauseIntervals, Date.parse(last.timestampUTC), Date.parse(at)) : null,
      comment: spec.comment ?? '',
    });
    const updated: Session = structuredClone(session);
    spec.mutate?.(updated, at);
    updated.revision += 1;
    await db.events.add(ev);
    await db.sessions.put(Session.parse(updated));
    await spec.after?.(ev, at);
    return ev;
  });
}

const requireActive = (s: Session) => {
  if (s.status === 'paused') throw new RepoError('Сессия на паузе — сначала продолжите её');
  if (s.status !== 'active') throw new RepoError('Сессия не активна');
};

const requireParticipant = (s: Session, participantId: string) => {
  if (!s.participantIds.includes(participantId)) throw new RepoError('Участник не принадлежит этой сессии');
};

export function startSession(ctx: RepoContext, sessionId: string) {
  return append(ctx, sessionId, {
    type: 'session_started', participantId: null,
    mutate: (s, at) => { s.status = 'active'; s.startedAt = at; },
  }, (s) => { if (s.status !== 'draft') throw new RepoError('Сессия уже начата'); });
}

export function pauseSession(ctx: RepoContext, sessionId: string) {
  return append(ctx, sessionId, {
    type: 'session_paused', participantId: null,
    mutate: (s, at) => { s.status = 'paused'; s.pauseIntervals.push({ start: at, end: null }); },
  }, (s) => { if (s.status !== 'active') throw new RepoError('Пауза возможна только в активной сессии'); });
}

export function resumeSession(ctx: RepoContext, sessionId: string) {
  return append(ctx, sessionId, {
    type: 'session_resumed', participantId: null,
    mutate: (s, at) => { s.status = 'active'; s.pauseIntervals[s.pauseIntervals.length - 1].end = at; },
  }, (s) => { if (s.status !== 'paused') throw new RepoError('Сессия не на паузе'); });
}

/**
 * Ends the session. Status is "completed" only if every participant reached the
 * goal; otherwise "ended_early" (explicitly incomplete).
 */
export function endSession(ctx: RepoContext, sessionId: string, comment = '') {
  return append(ctx, sessionId, { type: 'session_ended', participantId: null, comment }, (s, events) => {
    if (s.status !== 'active' && s.status !== 'paused') throw new RepoError('Сессия не идёт');
    const allDone = s.participantIds.every((pid) => replay(events, pid, ctx.rules).status === 'completed');
    return {
      mutate: (sess: Session, at: string) => {
        const open = sess.pauseIntervals[sess.pauseIntervals.length - 1];
        if (open && open.end === null) open.end = at;
        sess.status = allDone ? 'completed' : 'ended_early';
        sess.endedAt = at;
      },
    };
  });
}

/** Proposal preview for the UI (no write). */
export function previewRoll(ctx: RepoContext, events: readonly GameEvent[], participantId: string, dice: number): MoveProposal {
  return proposeRoll(replay(events, participantId, ctx.rules), dice, ctx.rules);
}

export function recordRoll(
  ctx: RepoContext, sessionId: string, participantId: string, dice: number,
  opts: { overrideFinalCell?: number; comment?: string } = {},
) {
  return append(ctx, sessionId, { type: 'roll', participantId, comment: opts.comment }, (s, events) => {
    requireActive(s);
    requireParticipant(s, participantId);
    requireJourneyOpen(ctx, events, participantId);
    try {
      let proposal = proposeRoll(replay(events, participantId, ctx.rules), dice, ctx.rules);
      let manualOverride = false;
      if (opts.overrideFinalCell !== undefined && opts.overrideFinalCell !== proposal.finalCell) {
        proposal = overrideFinalCell(proposal, opts.overrideFinalCell, ctx.rules);
        manualOverride = true;
      }
      return { proposal, manualOverride };
    } catch (e) {
      if (e instanceof JournalError) throw new RepoError(e.message);
      throw e;
    }
  });
}

export function recordCell(ctx: RepoContext, sessionId: string, participantId: string, cell: number, comment = '') {
  return append(ctx, sessionId, { type: 'cell_recorded', participantId, comment, manualOverride: true }, (s, events) => {
    requireActive(s);
    requireParticipant(s, participantId);
    requireJourneyOpen(ctx, events, participantId);
    try {
      return { proposal: proposeCellRecord(replay(events, participantId, ctx.rules), cell, ctx.rules) };
    } catch (e) {
      if (e instanceof JournalError) throw new RepoError(e.message);
      throw e;
    }
  });
}

const requireJourneyOpen = (ctx: RepoContext, events: GameEvent[], participantId: string) => {
  const j = journeyCompletion(events, participantId, ctx.rules);
  if (j.endedBy === 'participant_finished') throw new RepoError('Путь участника завершён досрочно: новые ходы невозможны (завершение можно отменить)');
};

/**
 * Cancels a move, or an individual early completion, by a compensating event.
 * The original stays in the journal; state, statistics, final-intent validity and
 * report staleness are recomputed from the journal.
 */
export function voidEvent(ctx: RepoContext, sessionId: string, eventId: string, comment = '') {
  return append(ctx, sessionId, {
    type: 'void', participantId: null, supersedesEventId: eventId, comment, manualOverride: true,
  }, (s, events) => {
    const target = events.find((e) => e.id === eventId);
    if (!target) throw new RepoError('Событие не найдено');
    if (target.type === 'participant_finished') {
      if (s.status !== 'active' && s.status !== 'paused') throw new RepoError('Сессия закрыта: отменить завершение пути нельзя');
    } else {
      requireActive(s);
      if (target.type !== 'roll' && target.type !== 'cell_recorded') throw new RepoError('Отменять можно только ходы и досрочное завершение пути');
    }
    if (events.some((e) => e.type === 'void' && e.supersedesEventId === eventId)) throw new RepoError('Событие уже отменено');
    return { participantId: target.participantId };
  });
}

/**
 * The participant ends their own journey before reaching 68 (individual, group-safe).
 * Other participants continue. Allowed while the session is active or paused.
 */
export function finishParticipantJourney(ctx: RepoContext, sessionId: string, participantId: string, reason = '') {
  return append(ctx, sessionId, { type: 'participant_finished', participantId, comment: reason }, (s, events) => {
    requireParticipant(s, participantId);
    if (s.status !== 'active' && s.status !== 'paused') throw new RepoError('Сессия не идёт');
    const j = journeyCompletion(events, participantId, ctx.rules);
    if (j.ended) throw new RepoError('Путь участника уже завершён');
  });
}

// ---------------------------------------------------------------------------
// Participants, self-assessment, intents, discussion themes
// ---------------------------------------------------------------------------

/**
 * Final intent, main insight, answer, open questions and next actions live only in
 * the Final Intent record (single source); the legacy participant fields are read-only.
 */
export type ParticipantUpdate = Partial<Pick<Participant,
  'finalRatings' | 'consentAI' | 'consentSharing' | 'allowReportExport'>>;

const UPDATABLE_FIELDS = new Set<string>(['finalRatings', 'consentAI', 'consentSharing', 'allowReportExport']);

async function bumpRevision(ctx: RepoContext, sessionId: string) {
  await ctx.db.sessions.where('id').equals(sessionId).modify((s) => { s.revision += 1; });
}

export async function updateParticipant(ctx: RepoContext, participantId: string, patch: ParticipantUpdate): Promise<Participant> {
  for (const f of Object.keys(patch)) {
    if (!UPDATABLE_FIELDS.has(f)) throw new RepoError(`Поле ${f} нельзя изменить этим действием`);
  }
  const { db } = ctx;
  return db.transaction('rw', db.participants, db.sessions, async () => {
    const p = await db.participants.get(participantId);
    if (!p) throw new RepoError('Участник не найден');
    const next = Participant.parse({ ...p, ...patch });
    await db.participants.put(next);
    await bumpRevision(ctx, p.sessionId);
    return next;
  });
}

/** "Before" self-assessment: editable only until the participant's first recorded move. */
export async function setInitialAssessment(ctx: RepoContext, participantId: string, values: SelfAssessment): Promise<Participant> {
  const { db } = ctx;
  return db.transaction('rw', db.participants, db.sessions, db.events, async () => {
    const p = await db.participants.get(participantId);
    if (!p) throw new RepoError('Участник не найден');
    const moved = await db.events.where('participantId').equals(participantId)
      .filter((e) => e.type === 'roll' || e.type === 'cell_recorded').count();
    if (moved > 0) throw new RepoError('Самооценку «до игры» можно менять только до первого хода');
    const next = Participant.parse({ ...p, initialRatings: SelfAssessment.parse(values) });
    await db.participants.put(next);
    await bumpRevision(ctx, p.sessionId);
    return next;
  });
}

export interface IntentInput {
  newIntent: string;
  reason?: string;
  insight?: string;
  facilitatorComment?: string;
  /** The participant confirmed this wording (required). */
  confirmedByParticipant: boolean;
}

export interface FinalIntentInput extends IntentInput {
  answerToInitialQuestion?: string;
  openQuestions?: string;
  nextActions?: string;
}

/** Latest valid wording: intermediates and final versions that are still actual; else the initial intent. */
function currentWording(p: Participant, intents: IntentRecord[], events: GameEvent[], rules: BoardRules): string {
  const seq = new Map(events.map((e) => [e.id, e.sequence]));
  const validity = finalIntentValidity(intents, events, p.id, rules);
  const usable = intents
    .filter((i) => i.participantId === p.id && (i.kind === 'intermediate' || validity.get(i.id) !== 'not_actual'))
    .sort((a, b) => (seq.get(a.eventId) ?? 0) - (seq.get(b.eventId) ?? 0));
  return usable.length ? usable[usable.length - 1].newIntent : p.initialIntent;
}

async function recordIntent(ctx: RepoContext, sessionId: string, participantId: string, kind: 'intermediate' | 'final', input: FinalIntentInput) {
  if (!input.confirmedByParticipant) throw new RepoError('Формулировку должен подтвердить участник');
  if (!input.newIntent.trim()) throw new RepoError('Введите формулировку запроса');
  return append(ctx, sessionId, {
    type: kind === 'final' ? 'intent_finalized' : 'intent_updated', participantId,
  }, (s, events) => {
    requireParticipant(s, participantId);
    if (s.status === 'draft') throw new RepoError('Сессия ещё не начата');
    const j = journeyCompletion(events, participantId, ctx.rules);
    if (kind === 'intermediate' && j.ended) {
      throw new RepoError('Путь участника завершён: промежуточные уточнения записываются только во время игры');
    }
    if (kind === 'final' && !j.ended) {
      throw new RepoError(j.status === 'PAUSED'
        ? 'Пауза не является завершением: во время паузы доступны только промежуточные уточнения'
        : 'Финальный запрос доступен после завершения пути участника (68 после входа, досрочное завершение или окончание сессии)');
    }
    return {
      after: async (ev: GameEvent, at: string) => {
        const p = (await ctx.db.participants.get(participantId))!;
        const intents = await ctx.db.intents.where('participantId').equals(participantId).toArray();
        const allEvents = [...events, ev];
        const seq = new Map(allEvents.map((e) => [e.id, e.sequence]));
        const previousIntent = currentWording(p, intents, allEvents, ctx.rules);
        const base = {
          id: newId(ctx), sessionId, participantId, eventId: ev.id, createdAt: at,
          moveNumber: j.state.route.length, currentCell: j.state.position,
          previousIntent, newIntent: input.newIntent.trim(),
          reason: input.reason?.trim() ?? '', insight: input.insight?.trim() ?? '',
          facilitatorComment: input.facilitatorComment?.trim() ?? '',
          confirmedByParticipant: true as const,
        };
        if (kind === 'intermediate') {
          await ctx.db.intents.add(IntermediateIntentRecord.parse({ ...base, kind }));
          return;
        }
        const inter = intents.filter((i) => i.kind === 'intermediate')
          .sort((a, b) => (seq.get(a.eventId) ?? 0) - (seq.get(b.eventId) ?? 0));
        await ctx.db.intents.add(FinalIntentRecord.parse({
          ...base, kind,
          initialIntent: p.initialIntent,
          lastIntermediateIntent: inter.length ? inter[inter.length - 1].newIntent : null,
          answerToInitialQuestion: input.answerToInitialQuestion?.trim() ?? '',
          openQuestions: input.openQuestions?.trim() ?? '',
          nextActions: input.nextActions?.trim() ?? '',
          journeyStatus: j.status as 'COMPLETED' | 'INCOMPLETE',
          migratedFrom: null,
        }));
      },
    };
  });
}

/** Intermediate intent while the participant's journey is in progress or paused (voluntary, unlimited). */
export function addIntermediateIntent(ctx: RepoContext, sessionId: string, participantId: string, input: IntentInput) {
  return recordIntent(ctx, sessionId, participantId, 'intermediate', input);
}

/**
 * Final intent (voluntary) once the participant's own journey has ended. Each call
 * adds a new version; earlier versions are kept (validity is derived on read).
 */
export function setFinalIntent(ctx: RepoContext, sessionId: string, participantId: string, input: FinalIntentInput) {
  return recordIntent(ctx, sessionId, participantId, 'final', input);
}

/** Facilitator confirms which topics were discussed for a move (latest record wins). */
export async function setDiscussionTopics(ctx: RepoContext, sessionId: string, participantId: string, eventId: string, topics: TopicKey[]): Promise<DiscussionRecord> {
  const { db } = ctx;
  return db.transaction('rw', db.discussions, db.sessions, db.events, async () => {
    const ev = await db.events.get(eventId);
    if (!ev || ev.sessionId !== sessionId || ev.participantId !== participantId || (ev.type !== 'roll' && ev.type !== 'cell_recorded')) {
      throw new RepoError('Темы обсуждения можно указать только для хода этого участника');
    }
    const rec = DiscussionRecord.parse({ id: newId(ctx), sessionId, participantId, eventId, topics: [...new Set(topics)], confirmedAt: nowIso(ctx) });
    await db.discussions.add(rec);
    await bumpRevision(ctx, sessionId);
    return rec;
  });
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

export async function addReflection(ctx: RepoContext, input: {
  sessionId: string; participantId: string; eventId: string | null;
  authorRole: 'player' | 'facilitator'; text: string; visibility: ReflectionVisibility;
  permissions?: Partial<NotePermissions>; authorConsent?: boolean;
}): Promise<Reflection> {
  const { db } = ctx;
  const permissions = { ...defaultPermissions(), ...input.permissions };
  assertConsent(permissions, input.authorConsent);
  return db.transaction('rw', db.reflections, db.sessions, db.events, async () => {
    const s = await db.sessions.get(input.sessionId);
    if (!s) throw new RepoError('Сессия не найдена');
    requireParticipant(s, input.participantId);
    if (input.eventId) {
      const ev = await db.events.get(input.eventId);
      if (!ev || ev.sessionId !== input.sessionId || ev.participantId !== input.participantId) {
        throw new RepoError('Событие не относится к этому участнику');
      }
    }
    const at = nowIso(ctx);
    const r = Reflection.parse({
      id: newId(ctx),
      sessionId: input.sessionId, participantId: input.participantId, eventId: input.eventId,
      authorRole: input.authorRole, text: input.text, visibility: input.visibility,
      permissions,
      permissionsUpdatedAt: input.permissions ? at : null,
      authorId: input.authorRole === 'facilitator' ? s.facilitatorId : input.participantId,
      createdAt: at,
    });
    await db.reflections.add(r);
    await db.sessions.update(s.id, { revision: s.revision + 1 });
    return r;
  });
}

/** "include" widens access beyond visibility, so it needs the author's explicit consent. */
function assertConsent(perms: NotePermissions, authorConsent?: boolean) {
  if (Object.values(perms).includes('include') && authorConsent !== true) {
    throw new RepoError('Расширение доступа к заметке требует явного согласия автора');
  }
}

/** Changes a note's permissions; the text and visibility are never changed. */
export async function updateNotePermissions(ctx: RepoContext, noteId: string, permissions: NotePermissions, authorConsent = false): Promise<Reflection> {
  assertConsent(permissions, authorConsent);
  const { db } = ctx;
  return db.transaction('rw', db.reflections, db.sessions, async () => {
    const r = await db.reflections.get(noteId);
    if (!r) throw new RepoError('Заметка не найдена');
    const next = Reflection.parse({ ...r, permissions: NotePermissions.parse(permissions), permissionsUpdatedAt: nowIso(ctx) });
    await db.reflections.put(next);
    await bumpRevision(ctx, r.sessionId);
    return next;
  });
}

// ---------------------------------------------------------------------------
// Export / import
// ---------------------------------------------------------------------------

export async function exportData(ctx: RepoContext, sessionIds?: string[]): Promise<ExportFileT> {
  const { db } = ctx;
  const sessions = sessionIds ? (await db.sessions.bulkGet(sessionIds)).filter((s): s is Session => !!s) : await db.sessions.toArray();
  const ids = sessions.map((s) => s.id);
  const [participants, events, reflections, intents, discussions, reports] = await Promise.all([
    db.participants.where('sessionId').anyOf(ids).toArray(),
    db.events.where('sessionId').anyOf(ids).toArray(),
    db.reflections.where('sessionId').anyOf(ids).toArray(),
    db.intents.where('sessionId').anyOf(ids).toArray(),
    db.discussions.where('sessionId').anyOf(ids).toArray(),
    db.reports.where('sessionId').anyOf(ids).toArray(),
  ]);
  return ExportFile.parse({
    format: EXPORT_FORMAT,
    formatVersion: EXPORT_FORMAT_VERSION,
    exportedAt: nowIso(ctx),
    appVersion: APP_VERSION,
    contentVersion: ctx.contentVersion,
    sessions, participants, events, reflections, intents, discussions, reports,
  });
}

export interface ImportResult {
  sessions: number;
  events: number;
  warnings: string[];
}

/** Validates schema, version and referential integrity; imports atomically or not at all. Format 1 is migrated. */
export async function importData(ctx: RepoContext, raw: unknown): Promise<ImportResult> {
  if (typeof raw !== 'object' || raw === null) throw new RepoError('Файл не является JSON-объектом');
  const header = raw as { format?: unknown; formatVersion?: unknown };
  if (header.format !== EXPORT_FORMAT) throw new RepoError('Неизвестный формат файла');
  let warnings: string[] = [];
  if (header.formatVersion === 1 || header.formatVersion === 2) {
    try {
      if (header.formatVersion === 1) ({ file: raw, warnings } = migrateExportV1toV2(raw));
      const r = migrateExportV2toV3(raw);
      raw = r.file;
      warnings = [...warnings, ...r.warnings];
    } catch (e) {
      const issue = (e as { issues?: { path: PropertyKey[]; message: string }[] }).issues?.[0];
      throw new RepoError(`Файл не прошёл проверку схемы: ${issue ? `${issue.path.join('.')} — ${issue.message}` : (e as Error).message}`);
    }
  } else if (header.formatVersion !== EXPORT_FORMAT_VERSION) {
    throw new RepoError(`Неподдерживаемая версия формата: ${String(header.formatVersion)}`);
  }
  const parsed = ExportFile.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new RepoError(`Файл не прошёл проверку схемы: ${first.path.join('.')} — ${first.message}`);
  }
  const data = parsed.data;
  checkIntegrity(data);
  const { db } = ctx;
  await db.transaction('rw', [db.sessions, db.participants, db.events, db.reflections, db.intents, db.discussions, db.reports], async () => {
    const existing = await db.sessions.bulkGet(data.sessions.map((s) => s.id));
    const dup = existing.find((s) => s);
    if (dup) throw new RepoError(`Сессия «${dup.title || dup.id}» уже есть в базе`);
    await db.sessions.bulkAdd(data.sessions);
    await db.participants.bulkAdd(data.participants);
    await db.events.bulkAdd(data.events);
    await db.reflections.bulkAdd(data.reflections);
    await db.intents.bulkAdd(data.intents);
    await db.discussions.bulkAdd(data.discussions);
    await db.reports.bulkAdd(data.reports);
  });
  return { sessions: data.sessions.length, events: data.events.length, warnings };
}

function checkIntegrity(d: ExportFileT) {
  const sessionIds = new Set(d.sessions.map((s) => s.id));
  const participants = new Map(d.participants.map((p) => [p.id, p]));
  const events = new Map(d.events.map((e) => [e.id, e]));
  const fail = (msg: string) => { throw new RepoError(`Нарушена целостность данных: ${msg}`); };
  const unique = (xs: { id: string }[], what: string) => { if (new Set(xs.map((x) => x.id)).size !== xs.length) fail(`повторяющиеся id: ${what}`); };
  unique(d.sessions, 'сессии'); unique(d.participants, 'участники'); unique(d.events, 'события');
  unique(d.reflections, 'заметки'); unique(d.intents, 'запросы'); unique(d.discussions, 'темы'); unique(d.reports, 'отчёты');
  for (const s of d.sessions) {
    for (const pid of s.participantIds) if (participants.get(pid)?.sessionId !== s.id) fail(`участник ${pid}`);
    const seqs = d.events.filter((e) => e.sessionId === s.id).map((e) => e.sequence);
    if (new Set(seqs).size !== seqs.length) fail(`повторяющиеся номера событий в сессии ${s.id}`);
  }
  for (const p of d.participants) if (!sessionIds.has(p.sessionId)) fail(`участник ${p.id} без сессии`);
  for (const e of d.events) {
    if (!sessionIds.has(e.sessionId)) fail(`событие ${e.id} без сессии`);
    if (e.participantId && participants.get(e.participantId)?.sessionId !== e.sessionId) fail(`событие ${e.id}`);
    if (e.supersedesEventId && events.get(e.supersedesEventId)?.sessionId !== e.sessionId) fail(`отмена ${e.id}`);
  }
  const belongs = (x: { sessionId: string; participantId: string }) => participants.get(x.participantId)?.sessionId === x.sessionId;
  for (const r of d.reflections) {
    if (!belongs(r)) fail(`заметка ${r.id}`);
    if (r.eventId && events.get(r.eventId)?.participantId !== r.participantId) fail(`заметка ${r.id}`);
  }
  for (const i of d.intents) if (!belongs(i) || events.get(i.eventId)?.participantId !== i.participantId) fail(`запрос ${i.id}`);
  for (const t of d.discussions) if (!belongs(t) || events.get(t.eventId)?.participantId !== t.participantId) fail(`темы ${t.id}`);
  for (const r of d.reports) if (!belongs(r)) fail(`отчёт ${r.id}`);
}
