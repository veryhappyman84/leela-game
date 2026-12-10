import type { BoardRules } from './boardRules';
import { replay, type ParticipantState } from './journal';
import type { FinalIntentRecord, GameEvent, IntentRecord, JourneyStatus } from './model';

/**
 * Individual journey completion (Intent Evolution decision, data model v3).
 * Pure functions over the journal; computed per participant, so in a group each
 * participant's status is independent of the others.
 *
 * COMPLETED  — the participant reached 68 after a successful entry.
 * INCOMPLETE — the participant finished their own journey early (effective
 *              `participant_finished`), or the session ended before 68.
 * PAUSED     — the session is paused (a pause is never a completion).
 * IN_PROGRESS — otherwise (including a session that has not started yet).
 *
 * Waiting on 68 before entry is not a completion (the journal engine keeps the
 * status `waiting` there).
 */

export interface JourneyCompletion {
  status: JourneyStatus;
  /** Why the journey ended; null while it is in progress or paused. */
  endedBy: 'goal' | 'participant_finished' | 'session_ended' | null;
  /** The effective participant_finished event, if any. */
  finishEventId: string | null;
  /** True when no further moves may be recorded for this participant. */
  ended: boolean;
  state: ParticipantState;
}

function upTo(events: readonly GameEvent[], sequence?: number): GameEvent[] {
  const sorted = [...events].sort((a, b) => a.sequence - b.sequence);
  return sequence === undefined ? sorted : sorted.filter((e) => e.sequence <= sequence);
}

const voidedIds = (events: readonly GameEvent[]) =>
  new Set(events.filter((e) => e.type === 'void' && e.supersedesEventId).map((e) => e.supersedesEventId!));

/** The participant's latest participant_finished event that was not cancelled. */
export function effectiveFinish(events: readonly GameEvent[], participantId: string): GameEvent | null {
  const voided = voidedIds(events);
  const fin = events
    .filter((e) => e.type === 'participant_finished' && e.participantId === participantId && !voided.has(e.id))
    .sort((a, b) => a.sequence - b.sequence);
  return fin[fin.length - 1] ?? null;
}

/** Session phase derived from lifecycle events only (so it can be evaluated at any past point). */
export function sessionPhase(events: readonly GameEvent[]): 'draft' | 'active' | 'paused' | 'ended' {
  let phase: 'draft' | 'active' | 'paused' | 'ended' = 'draft';
  for (const e of events) {
    if (e.type === 'session_started' || e.type === 'session_resumed') phase = 'active';
    else if (e.type === 'session_paused') phase = 'paused';
    else if (e.type === 'session_ended') phase = 'ended';
  }
  return phase;
}

/** Journey status of one participant, optionally as it was right after event `atSequence`. */
export function journeyCompletion(
  allEvents: readonly GameEvent[], participantId: string, rules: BoardRules, atSequence?: number,
): JourneyCompletion {
  const events = upTo(allEvents, atSequence);
  const state = replay(events, participantId, rules);
  const phase = sessionPhase(events);
  if (state.status === 'completed') {
    return { status: 'COMPLETED', endedBy: 'goal', finishEventId: null, ended: true, state };
  }
  const fin = effectiveFinish(events, participantId);
  if (fin) return { status: 'INCOMPLETE', endedBy: 'participant_finished', finishEventId: fin.id, ended: true, state };
  if (phase === 'ended') return { status: 'INCOMPLETE', endedBy: 'session_ended', finishEventId: null, ended: true, state };
  if (phase === 'paused') return { status: 'PAUSED', endedBy: null, finishEventId: null, ended: false, state };
  return { status: 'IN_PROGRESS', endedBy: null, finishEventId: null, ended: false, state };
}

export type FinalIntentValidity = 'current' | 'superseded' | 'not_actual';

/**
 * Status of each final intent version:
 *  - not_actual — the completion it was based on no longer holds: the journey is
 *    not ended now, or an event recorded before it was cancelled afterwards
 *    (e.g. the individual completion or the move that reached 68);
 *  - superseded — a later version is valid;
 *  - current — the latest valid version.
 * Records are never deleted or rewritten; this is derived on read.
 */
export function finalIntentValidity(
  intents: readonly IntentRecord[], events: readonly GameEvent[], participantId: string, rules: BoardRules,
): Map<string, FinalIntentValidity> {
  const seq = new Map(events.map((e) => [e.id, e.sequence]));
  const now = journeyCompletion(events, participantId, rules);
  const voids = events.filter((e) => e.type === 'void' && e.supersedesEventId);
  const finals = intents
    .filter((i): i is FinalIntentRecord => i.kind === 'final' && i.participantId === participantId)
    .sort((a, b) => (seq.get(a.eventId) ?? 0) - (seq.get(b.eventId) ?? 0));
  const out = new Map<string, FinalIntentValidity>();
  const valid: string[] = [];
  for (const f of finals) {
    const s = seq.get(f.eventId) ?? 0;
    const undermined = voids.some((v) => v.sequence > s && (seq.get(v.supersedesEventId!) ?? Infinity) < s
      && events.find((e) => e.id === v.supersedesEventId)?.participantId === participantId);
    if (!now.ended || undermined) out.set(f.id, 'not_actual');
    else valid.push(f.id);
  }
  valid.forEach((idv, i) => out.set(idv, i === valid.length - 1 ? 'current' : 'superseded'));
  return out;
}

/** The current final intent record, if any. */
export function currentFinalIntent(
  intents: readonly IntentRecord[], events: readonly GameEvent[], participantId: string, rules: BoardRules,
): FinalIntentRecord | null {
  const v = finalIntentValidity(intents, events, participantId, rules);
  return (intents.find((i) => i.kind === 'final' && v.get(i.id) === 'current') as FinalIntentRecord | undefined) ?? null;
}
