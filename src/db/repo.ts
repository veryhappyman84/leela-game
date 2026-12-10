import type { BoardRules } from '../domain/boardRules';
import {
  ExportFile,
  EXPORT_FORMAT,
  EXPORT_FORMAT_VERSION,
  GameEvent,
  Participant,
  Reflection,
  Session,
  type EventType,
  type ExportFile as ExportFileT,
  type IntentCategory,
} from '../domain/model';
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
import { activeMsBetween } from './time';
import type { z } from 'zod';

export const APP_VERSION = '0.2.0';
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
  initialRatings?: Record<string, number | null>;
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
      initialRatings: p.initialRatings ?? {},
      finalIntent: null,
      finalRatings: {},
      answerStatus: 'pending',
      insights: '',
      intendedAction: '',
      consentAI: false,
      consentSharing: false,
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
  return { session, participants, events: [], reflections: [] };
}

export async function loadSession(ctx: RepoContext, sessionId: string): Promise<SessionBundle | null> {
  const session = await ctx.db.sessions.get(sessionId);
  if (!session) return null;
  const [participants, events, reflections] = await Promise.all([
    ctx.db.participants.where('sessionId').equals(sessionId).toArray(),
    ctx.db.events.where('sessionId').equals(sessionId).sortBy('sequence'),
    ctx.db.reflections.where('sessionId').equals(sessionId).sortBy('createdAt'),
  ]);
  const order = new Map(session.participantIds.map((id, i) => [id, i]));
  participants.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  return { session, participants, events, reflections };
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
}

/** The guard validates the current state and may return the computed parts of the event. */
type Guard = (s: Session, events: GameEvent[]) => Partial<AppendSpec> | void;

async function append(ctx: RepoContext, sessionId: string, baseSpec: AppendSpec, guard: Guard): Promise<GameEvent> {
  const { db } = ctx;
  return db.transaction('rw', db.sessions, db.events, async () => {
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
    try {
      return { proposal: proposeCellRecord(replay(events, participantId, ctx.rules), cell, ctx.rules) };
    } catch (e) {
      if (e instanceof JournalError) throw new RepoError(e.message);
      throw e;
    }
  });
}

/** Cancels a move by a compensating event. The original stays in the journal. */
export function voidEvent(ctx: RepoContext, sessionId: string, eventId: string, comment = '') {
  return append(ctx, sessionId, {
    type: 'void', participantId: null, supersedesEventId: eventId, comment, manualOverride: true,
  }, (s, events) => {
    requireActive(s);
    const target = events.find((e) => e.id === eventId);
    if (!target) throw new RepoError('Событие не найдено');
    if (target.type !== 'roll' && target.type !== 'cell_recorded') throw new RepoError('Отменять можно только ходы');
    if (events.some((e) => e.type === 'void' && e.supersedesEventId === eventId)) throw new RepoError('Событие уже отменено');
    return { participantId: target.participantId };
  });
}

// ---------------------------------------------------------------------------
// Participants and reflections
// ---------------------------------------------------------------------------

export type ParticipantFinalUpdate = Partial<Pick<Participant,
  'finalIntent' | 'finalRatings' | 'answerStatus' | 'insights' | 'intendedAction' | 'consentAI' | 'consentSharing'>>;

const IMMUTABLE_FIELDS = ['id', 'sessionId', 'initialIntent', 'intentCategory', 'initialRatings'] as const;

export async function updateParticipant(ctx: RepoContext, participantId: string, patch: ParticipantFinalUpdate): Promise<Participant> {
  for (const f of IMMUTABLE_FIELDS) {
    if (f in patch) throw new RepoError(`Поле ${f} изменять нельзя`);
  }
  const { db } = ctx;
  return db.transaction('rw', db.participants, db.sessions, async () => {
    const p = await db.participants.get(participantId);
    if (!p) throw new RepoError('Участник не найден');
    const next = Participant.parse({ ...p, ...patch });
    await db.participants.put(next);
    await db.sessions.where('id').equals(p.sessionId).modify((s) => { s.revision += 1; });
    return next;
  });
}

export async function addReflection(ctx: RepoContext, input: {
  sessionId: string; participantId: string; eventId: string | null;
  authorRole: 'player' | 'facilitator'; text: string; visibility: 'private' | 'facilitator' | 'group';
}): Promise<Reflection> {
  const { db } = ctx;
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
    const r = Reflection.parse({
      id: newId(ctx),
      ...input,
      authorId: input.authorRole === 'facilitator' ? s.facilitatorId : input.participantId,
      createdAt: nowIso(ctx),
    });
    await db.reflections.add(r);
    await db.sessions.update(s.id, { revision: s.revision + 1 });
    return r;
  });
}

// ---------------------------------------------------------------------------
// Export / import
// ---------------------------------------------------------------------------

export async function exportData(ctx: RepoContext, sessionIds?: string[]): Promise<ExportFileT> {
  const { db } = ctx;
  const sessions = sessionIds ? (await db.sessions.bulkGet(sessionIds)).filter((s): s is Session => !!s) : await db.sessions.toArray();
  const ids = sessions.map((s) => s.id);
  const [participants, events, reflections] = await Promise.all([
    db.participants.where('sessionId').anyOf(ids).toArray(),
    db.events.where('sessionId').anyOf(ids).toArray(),
    db.reflections.where('sessionId').anyOf(ids).toArray(),
  ]);
  const pids = new Set(participants.map((p) => p.id));
  const reports = (await db.reports.toArray()).filter((r) => pids.has(r.participantId));
  return ExportFile.parse({
    format: EXPORT_FORMAT,
    formatVersion: EXPORT_FORMAT_VERSION,
    exportedAt: nowIso(ctx),
    appVersion: APP_VERSION,
    contentVersion: ctx.contentVersion,
    sessions, participants, events, reflections, reports,
  });
}

export interface ImportResult {
  sessions: number;
  events: number;
}

/** Validates schema, version and referential integrity; imports atomically or not at all. */
export async function importData(ctx: RepoContext, raw: unknown): Promise<ImportResult> {
  if (typeof raw !== 'object' || raw === null) throw new RepoError('Файл не является JSON-объектом');
  const header = raw as { format?: unknown; formatVersion?: unknown };
  if (header.format !== EXPORT_FORMAT) throw new RepoError('Неизвестный формат файла');
  if (header.formatVersion !== EXPORT_FORMAT_VERSION) {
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
  await db.transaction('rw', [db.sessions, db.participants, db.events, db.reflections, db.reports], async () => {
    const existing = await db.sessions.bulkGet(data.sessions.map((s) => s.id));
    const dup = existing.find((s) => s);
    if (dup) throw new RepoError(`Сессия «${dup.title || dup.id}» уже есть в базе`);
    await db.sessions.bulkAdd(data.sessions);
    await db.participants.bulkAdd(data.participants);
    await db.events.bulkAdd(data.events);
    await db.reflections.bulkAdd(data.reflections);
    await db.reports.bulkAdd(data.reports);
  });
  return { sessions: data.sessions.length, events: data.events.length };
}

function checkIntegrity(d: ExportFileT) {
  const sessionIds = new Set(d.sessions.map((s) => s.id));
  const participants = new Map(d.participants.map((p) => [p.id, p]));
  const events = new Map(d.events.map((e) => [e.id, e]));
  const fail = (msg: string) => { throw new RepoError(`Нарушена целостность данных: ${msg}`); };
  if (sessionIds.size !== d.sessions.length) fail('повторяющиеся id сессий');
  if (participants.size !== d.participants.length) fail('повторяющиеся id участников');
  if (events.size !== d.events.length) fail('повторяющиеся id событий');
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
  for (const r of d.reflections) {
    if (participants.get(r.participantId)?.sessionId !== r.sessionId) fail(`заметка ${r.id}`);
    if (r.eventId && events.get(r.eventId)?.participantId !== r.participantId) fail(`заметка ${r.id}`);
  }
  for (const r of d.reports) if (!participants.has(r.participantId)) fail(`отчёт ${r.id}`);
}
