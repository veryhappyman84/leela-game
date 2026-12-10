import type { BoardRules } from './boardRules';
import type { Card, TopicKey } from '../content/schema';
import { TOPIC_KEYS } from '../content/schema';
import {
  SELF_ASSESSMENT_KEYS,
  type DiscussionRecord,
  type GameEvent,
  type IntentRecord,
  type Participant,
  type SelfAssessmentKey,
  type Session,
} from './model';
import { replay, type ParticipantStatus, type RouteStep } from './journal';
import { activeMsBetween } from '../db/time';
import { journeyCompletion } from './journeyStatus';
import type { JourneyStatus } from './model';

/**
 * Deterministic journey analytics (Stage C §2, §4). Pure: the same journal
 * revision always yields the same result. "Now" is never read: open sessions
 * are measured up to their last event.
 */

export interface AnalyticsInput {
  session: Session;
  participant: Participant;
  /** All events of the session (other participants are filtered out). */
  events: readonly GameEvent[];
  intents: readonly IntentRecord[];
  discussions: readonly DiscussionRecord[];
  rules: BoardRules;
  cards: readonly Card[];
  themeKeys: readonly string[];
}

export type TransitionStatus =
  | 'no_move' // blocked entry / overshoot
  | 'none' // plain move
  | 'confirmed' // snake/arrow from the confirmed table
  | 'manual' // facilitator-recorded snake/arrow (unverified)
  | 'manual_position'; // actual cell recorded without a roll

export interface JourneyStep extends RouteStep {
  timestampUTC: string;
  /** Symbolic cells (Cell 1 "Birth" at entry) — not gameplay landings. */
  symbolicCells: number[];
  /** Actual gameplay visits: landing and end of transition counted separately. */
  gameplayCells: number[];
  transitionStatus: TransitionStatus;
  /** Confirmed discussion topics (latest record for the event); [] if none confirmed. */
  discussionTopics: TopicKey[];
  /** Active time until the participant's next effective move (pauses excluded); null if not measurable. */
  dwellMs: number | null;
}

export interface Count<K> { key: K; count: number }

export interface AssessmentDiff {
  key: SelfAssessmentKey;
  before: number | null;
  after: number | null;
  /** Only when both values exist. */
  diff: number | null;
}

export interface JourneyStats {
  totalRolls: number;
  entryAttempts: number;
  failedEntryAttempts: number;
  /** Active time from session start to the successful entry roll; null if no entry. */
  timeBeforeEntryMs: number | null;
  sixes: number;
  diceDistribution: Record<1 | 2 | 3 | 4 | 5 | 6, number>;
  gameplayVisits: number;
  symbolicEntryEvents: number;
  uniqueCells: number;
  repeatedVisits: number;
  cellFrequency: Count<number>[];
  topCells: Count<number>[];
  confirmedSnakes: number;
  confirmedArrows: number;
  manualTransitions: number;
  manualPositionRecords: number;
  cancelledEvents: number;
  ineffectiveEvents: number;
  levelDistribution: Record<number, number>;
  philosophicalThemeDistribution: Record<string, number>;
  /** Symbolic entry (Cell 1) counted separately from gameplay themes. */
  symbolicThemeDistribution: Record<string, number>;
  discussionThemeDistribution: Record<TopicKey, number>;
  movesWithConfirmedDiscussion: number;
  highestCellAfterEntry: number | null;
  finalPosition: number | null;
  participantStatus: ParticipantStatus;
  sessionStatus: Session['status'];
  /** Participant reached the goal. */
  journeyComplete: boolean;
  /** Individual journey status (IN_PROGRESS / PAUSED / COMPLETED / INCOMPLETE). */
  journeyStatus: JourneyStatus;
  journeyEndedBy: 'goal' | 'participant_finished' | 'session_ended' | null;
  /** Individual completions that were cancelled (void of participant_finished). */
  cancelledCompletions: number;
  sessionDurationMs: number;
  activeDurationMs: number;
  pauseDurationMs: number;
  participantActiveMs: number | null;
  intermediateIntentCount: number;
  selfAssessment: AssessmentDiff[];
  /** Point in time the durations are measured to (endedAt or last event). */
  measuredAt: string | null;
}

export interface JourneyAnalytics {
  steps: JourneyStep[];
  stats: JourneyStats;
}

const ms = (iso: string) => Date.parse(iso);

function zeroRecord<K extends string | number>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
}

function classifyStatus(step: RouteStep, rules: BoardRules): TransitionStatus {
  switch (step.transitionType) {
    case 'blocked_entry':
    case 'overshoot':
      return 'no_move';
    case 'manual_position':
      return 'manual_position';
    case 'move':
      return 'none';
    case 'entry':
    case 'arrow':
    case 'snake': {
      if (step.landedCell === null || step.finalCell === step.landedCell) return 'none';
      if (step.manualOverride) return 'manual';
      return rules.confirmedTransitions.get(step.landedCell) === step.finalCell ? 'confirmed' : 'manual';
    }
  }
}

export function sessionMeasuredAt(session: Session, events: readonly GameEvent[]): string | null {
  if (!session.startedAt) return null;
  if (session.endedAt) return session.endedAt;
  const last = events.reduce<string | null>((m, e) => (m === null || e.timestampUTC > m ? e.timestampUTC : m), null);
  return last ?? session.startedAt;
}

export function computeJourney(input: AnalyticsInput): JourneyAnalytics {
  const { session, participant, events, rules, cards } = input;
  const pid = participant.id;
  const state = replay(events, pid, rules);
  const byId = new Map(events.map((e) => [e.id, e]));
  const cardById = new Map(cards.map((c) => [c.id, c]));
  const pauses = session.pauseIntervals;
  const measuredAt = sessionMeasuredAt(session, events);
  const completion = journeyCompletion(events, pid, rules);
  const isMove = (e: GameEvent | undefined) => e?.type === 'roll' || e?.type === 'cell_recorded';

  // Latest confirmed discussion record per event.
  const discussion = new Map<string, DiscussionRecord>();
  for (const d of [...input.discussions].filter((d) => d.participantId === pid).sort((a, b) => a.confirmedAt.localeCompare(b.confirmedAt))) {
    discussion.set(d.eventId, d);
  }

  const steps: JourneyStep[] = state.route.map((r, i) => {
    const ev = byId.get(r.eventId)!;
    const symbolic = r.transitionType === 'entry' ? r.cells.slice(0, 1) : [];
    const gameplay = r.transitionType === 'entry' ? r.cells.slice(1) : r.cells;
    const next = state.route[i + 1];
    let dwellMs: number | null = null;
    const end = next ? byId.get(next.eventId)!.timestampUTC : session.endedAt;
    if (end) dwellMs = activeMsBetween(pauses, ms(ev.timestampUTC), ms(end));
    return {
      ...r,
      timestampUTC: ev.timestampUTC,
      symbolicCells: symbolic,
      gameplayCells: gameplay,
      transitionStatus: classifyStatus(r, rules),
      discussionTopics: discussion.get(r.eventId)?.topics ?? [],
      dwellMs,
    };
  });

  const rolls = steps.filter((s) => s.dice !== null);
  const entryAttempts = steps.filter((s) => s.transitionType === 'blocked_entry' || s.transitionType === 'entry');
  const entry = steps.find((s) => s.transitionType === 'entry' || (s.transitionType === 'manual_position' && s.fromCell === null));
  const diceDistribution = zeroRecord([1, 2, 3, 4, 5, 6] as const);
  for (const s of rolls) diceDistribution[s.dice as 1] += 1;

  const freq = new Map<number, number>();
  for (const s of steps) for (const c of s.gameplayCells) freq.set(c, (freq.get(c) ?? 0) + 1);
  const cellFrequency = [...freq.entries()].map(([key, count]) => ({ key, count })).sort((a, b) => a.key - b.key);
  const topCells = [...cellFrequency].sort((a, b) => b.count - a.count || a.key - b.key).slice(0, 5);
  const gameplayVisits = cellFrequency.reduce((n, c) => n + c.count, 0);

  const levelDistribution: Record<number, number> = zeroRecord([1, 2, 3, 4, 5, 6, 7, 8]);
  const themeDist = zeroRecord(input.themeKeys);
  const symbolicThemes = zeroRecord(input.themeKeys);
  for (const s of steps) {
    for (const c of s.gameplayCells) {
      const card = cardById.get(c)!;
      levelDistribution[card.level] += 1;
      for (const t of card.philosophicalThemes) themeDist[t] += 1;
    }
    for (const c of s.symbolicCells) for (const t of cardById.get(c)!.philosophicalThemes) symbolicThemes[t] += 1;
  }
  const discussionDist = zeroRecord(TOPIC_KEYS);
  let movesWithConfirmedDiscussion = 0;
  for (const s of steps) {
    if (s.discussionTopics.length) movesWithConfirmedDiscussion += 1;
    for (const t of s.discussionTopics) discussionDist[t] += 1;
  }

  const afterEntry = steps.flatMap((s) => s.gameplayCells);
  const own = events.filter((e) => e.participantId === pid);
  const start = session.startedAt ? ms(session.startedAt) : null;
  const sessionDurationMs = start !== null && measuredAt ? Math.max(0, ms(measuredAt) - start) : 0;
  const activeDurationMs = start !== null && measuredAt ? activeMsBetween(pauses, start, ms(measuredAt)) : 0;
  const lastStep = steps[steps.length - 1];
  const participantEnd = state.status === 'completed' ? lastStep?.timestampUTC : (session.endedAt ?? lastStep?.timestampUTC);

  return {
    steps,
    stats: {
      totalRolls: rolls.length,
      entryAttempts: entryAttempts.length,
      failedEntryAttempts: entryAttempts.filter((s) => s.transitionType === 'blocked_entry').length,
      timeBeforeEntryMs: entry && start !== null ? activeMsBetween(pauses, start, ms(entry.timestampUTC)) : null,
      sixes: rolls.filter((s) => s.dice === 6).length,
      diceDistribution,
      gameplayVisits,
      symbolicEntryEvents: steps.filter((s) => s.symbolicCells.length > 0).length,
      uniqueCells: freq.size,
      repeatedVisits: gameplayVisits - freq.size,
      cellFrequency,
      topCells,
      confirmedSnakes: steps.filter((s) => s.transitionStatus === 'confirmed' && s.transitionType === 'snake').length,
      confirmedArrows: steps.filter((s) => s.transitionStatus === 'confirmed' && s.transitionType === 'arrow').length,
      manualTransitions: steps.filter((s) => s.transitionStatus === 'manual').length,
      manualPositionRecords: steps.filter((s) => s.transitionStatus === 'manual_position').length,
      cancelledEvents: own.filter((e) => e.type === 'void' && isMove(byId.get(e.supersedesEventId ?? ''))).length,
      cancelledCompletions: own.filter((e) => e.type === 'void' && byId.get(e.supersedesEventId ?? '')?.type === 'participant_finished').length,
      ineffectiveEvents: state.ineffectiveEventIds.length,
      levelDistribution,
      philosophicalThemeDistribution: themeDist,
      symbolicThemeDistribution: symbolicThemes,
      discussionThemeDistribution: discussionDist,
      movesWithConfirmedDiscussion,
      highestCellAfterEntry: afterEntry.length ? Math.max(...afterEntry) : null,
      finalPosition: state.position,
      participantStatus: state.status,
      sessionStatus: session.status,
      journeyComplete: completion.status === 'COMPLETED',
      journeyStatus: completion.status,
      journeyEndedBy: completion.endedBy,
      sessionDurationMs,
      activeDurationMs,
      pauseDurationMs: Math.max(0, sessionDurationMs - activeDurationMs),
      participantActiveMs: steps.length && participantEnd
        ? activeMsBetween(pauses, ms(steps[0].timestampUTC), ms(participantEnd))
        : null,
      intermediateIntentCount: input.intents.filter((i) => i.participantId === pid && i.kind === 'intermediate').length,
      selfAssessment: SELF_ASSESSMENT_KEYS.map((key) => {
        const before = participant.initialRatings[key];
        const after = participant.finalRatings[key];
        return { key, before, after, diff: before !== null && after !== null ? after - before : null };
      }),
      measuredAt,
    },
  };
}
