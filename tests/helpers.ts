import { readFileSync } from 'node:fs';
import { validateBoardRules } from '../src/domain/boardRules';
import { SOURCE_BOARD } from '../scripts/content-paths';
import type { GameEvent } from '../src/domain/model';
import { openDb } from '../src/db/db';
import type { RepoContext } from '../src/db/repo';

export const rules = validateBoardRules(JSON.parse(readFileSync(SOURCE_BOARD, 'utf8'))).rules;

let seq = 0;
export function ev(partial: Partial<GameEvent> & Pick<GameEvent, 'type'>): GameEvent {
  seq += 1;
  return {
    id: partial.id ?? `e${seq}`,
    sessionId: 's1',
    participantId: 'p1',
    sequence: seq,
    timestampUTC: '2026-01-01T00:00:00.000Z',
    dice: null, fromCell: null, landedCell: null, finalCell: null, transitionType: null,
    source: 'manual', manualOverride: false, supersedesEventId: null,
    ruleVersion: rules.rulesVersion, durationMs: null, comment: '',
    ...partial,
  };
}
export const roll = (dice: number, extra: Partial<GameEvent> = {}) => ev({ type: 'roll', dice, ...extra });
export const cellRec = (cell: number, extra: Partial<GameEvent> = {}) =>
  ev({ type: 'cell_recorded', finalCell: cell, manualOverride: true, ...extra });

/** Repo context with a fresh DB and a controllable clock. */
export function makeCtx(name = `test-${Math.random()}`) {
  let t = Date.parse('2026-01-01T10:00:00.000Z');
  let n = 0;
  const ctx: RepoContext & { tick(ms: number): void } = {
    db: openDb(name),
    rules,
    contentVersion: '1.2-draft',
    now: () => new Date(t),
    newId: () => `id-${++n}`,
    tick(ms: number) { t += ms; },
  };
  return ctx;
}
