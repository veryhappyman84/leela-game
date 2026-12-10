import type { BoardRules } from './boardRules';
import type { GameEvent, TransitionType } from './model';

/**
 * Pure, deterministic journal engine for ONE participant (ADR-0003, ADR-0004).
 * It applies only the rules given in the package; it never guesses unknown
 * snakes/arrows.
 */

export type ParticipantStatus = 'waiting' | 'playing' | 'completed';

export interface RouteStep {
  eventId: string;
  sequence: number;
  dice: number | null;
  transitionType: TransitionType;
  fromCell: number | null;
  landedCell: number | null;
  finalCell: number | null;
  /** Cells the token actually occupied in this step, in order (no duplicates in a row). */
  cells: number[];
  manualOverride: boolean;
}

export interface ParticipantState {
  status: ParticipantStatus;
  /** Current cell; null while waiting for entry. */
  position: number | null;
  route: RouteStep[];
  /** IDs of events cancelled by a `void` event. */
  voidedEventIds: string[];
  /** Events that became invalid after a correction (e.g. a move after completion). */
  ineffectiveEventIds: string[];
}

export const initialParticipantState = (): ParticipantState => ({
  status: 'waiting',
  position: null,
  route: [],
  voidedEventIds: [],
  ineffectiveEventIds: [],
});

export interface MoveProposal {
  dice: number | null;
  fromCell: number | null;
  landedCell: number | null;
  finalCell: number | null;
  transitionType: TransitionType;
  cells: number[];
  /** True when finalCell comes from a confirmed transition in the board config. */
  confirmedTransition: boolean;
  /** True when the landing cell has no confirmed rule (may still hold a snake/arrow on the real board). */
  transitionUnknown: boolean;
}

export class JournalError extends Error {}

function classify(landed: number, final: number): TransitionType {
  if (final > landed) return 'arrow';
  if (final < landed) return 'snake';
  return 'move';
}

function stepCells(...cells: (number | null)[]): number[] {
  const out: number[] = [];
  for (const c of cells) if (c !== null && out[out.length - 1] !== c) out.push(c);
  return out;
}

/** What the rules say should happen for this die value. Throws if no move is allowed. */
export function proposeRoll(state: ParticipantState, dice: number, rules: BoardRules): MoveProposal {
  if (!Number.isInteger(dice) || dice < 1 || dice > 6) throw new JournalError('Значение кубика должно быть от 1 до 6');
  if (state.status === 'completed') throw new JournalError('Игра участника завершена: новые ходы невозможны');

  if (state.status === 'waiting') {
    if (dice !== rules.entryRoll) {
      return {
        dice, fromCell: null, landedCell: null, finalCell: null,
        transitionType: 'blocked_entry', cells: [], confirmedTransition: false, transitionUnknown: false,
      };
    }
    const landed = rules.entryCell;
    const confirmed = rules.confirmedTransitions.get(landed);
    const final = confirmed ?? landed;
    return {
      dice, fromCell: null, landedCell: landed, finalCell: final,
      transitionType: 'entry',
      cells: stepCells(rules.birthCell, landed, final),
      confirmedTransition: confirmed !== undefined,
      transitionUnknown: confirmed === undefined,
    };
  }

  const from = state.position!;
  const target = from + dice;
  if (target > rules.maxCell) {
    return {
      dice, fromCell: from, landedCell: null, finalCell: from,
      transitionType: 'overshoot', cells: [], confirmedTransition: false, transitionUnknown: false,
    };
  }
  const confirmed = rules.confirmedTransitions.get(target);
  const final = confirmed ?? target;
  return {
    dice, fromCell: from, landedCell: target, finalCell: final,
    transitionType: classify(target, final),
    cells: stepCells(target, final),
    confirmedTransition: confirmed !== undefined,
    transitionUnknown: confirmed === undefined && target !== rules.goal,
  };
}

/**
 * Applies a facilitator's correction of the final cell to a proposal (physical
 * board shows a snake/arrow the draft config does not know).
 */
export function overrideFinalCell(p: MoveProposal, finalCell: number, rules: BoardRules): MoveProposal {
  if (p.landedCell === null) throw new JournalError('В этом ходе фишка не попадает на клетку — корректировать нечего');
  if (!Number.isInteger(finalCell) || finalCell < 1 || finalCell > rules.maxCell) {
    throw new JournalError(`Клетка должна быть от 1 до ${rules.maxCell}`);
  }
  const transitionType = p.transitionType === 'entry' ? 'entry' : classify(p.landedCell, finalCell);
  const head = p.transitionType === 'entry' ? [p.cells[0]] : [];
  return {
    ...p,
    finalCell,
    transitionType,
    cells: stepCells(...head, p.landedCell, finalCell),
    confirmedTransition: false,
    transitionUnknown: false,
  };
}

/** Validates a direct "actual cell" record. */
export function proposeCellRecord(state: ParticipantState, cell: number, rules: BoardRules): MoveProposal {
  if (state.status === 'completed') throw new JournalError('Игра участника завершена: новые ходы невозможны');
  if (!Number.isInteger(cell) || cell < 1 || cell > rules.maxCell) throw new JournalError(`Клетка должна быть от 1 до ${rules.maxCell}`);
  if (state.status === 'waiting' && cell === rules.goal) {
    throw new JournalError('Завершение возможно только после входа в игру');
  }
  return {
    dice: null, fromCell: state.position, landedCell: cell, finalCell: cell,
    transitionType: 'manual_position', cells: [cell], confirmedTransition: false, transitionUnknown: false,
  };
}

function applyProposal(state: ParticipantState, ev: GameEvent, p: MoveProposal, rules: BoardRules): ParticipantState {
  const step: RouteStep = {
    eventId: ev.id, sequence: ev.sequence, dice: p.dice, transitionType: p.transitionType,
    fromCell: p.fromCell, landedCell: p.landedCell, finalCell: p.finalCell, cells: p.cells,
    manualOverride: ev.manualOverride,
  };
  let { status, position } = state;
  if (p.transitionType !== 'blocked_entry' && p.transitionType !== 'overshoot') {
    position = p.finalCell;
    status = 'playing';
    if (position === rules.goal) status = 'completed';
  }
  return { ...state, status, position, route: [...state.route, step] };
}

/**
 * Reducer: (state, event, rules) → state. Movement is re-derived from the die
 * value, so cancelling an earlier event recomputes everything after it.
 * Facilitator-confirmed cells (manualOverride / cell_recorded) are kept as facts.
 */
export function reduce(state: ParticipantState, ev: GameEvent, rules: BoardRules): ParticipantState {
  if (ev.type !== 'roll' && ev.type !== 'cell_recorded') return state;
  if (state.voidedEventIds.includes(ev.id)) return state;
  try {
    let p: MoveProposal;
    if (ev.type === 'cell_recorded') {
      p = proposeCellRecord(state, ev.finalCell!, rules);
    } else {
      p = proposeRoll(state, ev.dice!, rules);
      if (ev.manualOverride && ev.finalCell !== null && p.landedCell !== null) {
        p = overrideFinalCell(p, ev.finalCell, rules);
      }
    }
    return applyProposal(state, ev, p, rules);
  } catch (e) {
    if (e instanceof JournalError) {
      return { ...state, ineffectiveEventIds: [...state.ineffectiveEventIds, ev.id] };
    }
    throw e;
  }
}

/** Replays one participant's events (any order in input; sorted by sequence). */
export function replay(events: readonly GameEvent[], participantId: string, rules: BoardRules): ParticipantState {
  const own = events
    .filter((e) => e.participantId === participantId)
    .sort((a, b) => a.sequence - b.sequence);
  const voided = own.filter((e) => e.type === 'void' && e.supersedesEventId).map((e) => e.supersedesEventId!);
  let state: ParticipantState = { ...initialParticipantState(), voidedEventIds: voided };
  for (const ev of own) state = reduce(state, ev, rules);
  return state;
}
