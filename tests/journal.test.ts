import { describe, expect, it } from 'vitest';
import { proposeRoll, replay, initialParticipantState } from '../src/domain/journal';
import { cellRec, ev, roll, rules } from './helpers';

const play = (...events: ReturnType<typeof roll>[]) => replay(events, 'p1', rules);

describe('journal engine (manual mode, confirmed rules only)', () => {
  it('rolls 1..5 before entry do not move and are logged as blocked entry', () => {
    const s = play(roll(1), roll(2), roll(3), roll(4), roll(5));
    expect(s.status).toBe('waiting');
    expect(s.position).toBeNull();
    expect(s.route).toHaveLength(5);
    expect(s.route.every((r) => r.transitionType === 'blocked_entry' && r.cells.length === 0)).toBe(true);
  });

  it('a 6 registers birth (1) and position 6', () => {
    const s = play(roll(3), roll(6));
    expect(s.status).toBe('playing');
    expect(s.position).toBe(6);
    expect(s.route[1]).toMatchObject({ transitionType: 'entry', cells: [1, 6] });
  });

  it('66 + 2 completes the game', () => {
    const s = play(roll(6), cellRec(66), roll(2));
    expect(s.status).toBe('completed');
    expect(s.position).toBe(68);
  });

  it('67 + 6 does not move (overshoot)', () => {
    const s = play(roll(6), cellRec(67), roll(6));
    expect(s.position).toBe(67);
    expect(s.route[2]).toMatchObject({ transitionType: 'overshoot', landedCell: null, finalCell: 67 });
  });

  it('71 + 1 → 72 → 51 (confirmed snake)', () => {
    const s = play(roll(6), cellRec(71), roll(1));
    expect(s.position).toBe(51);
    expect(s.route[2]).toMatchObject({ transitionType: 'snake', landedCell: 72, finalCell: 51, cells: [72, 51] });
  });

  it('54 → 68 completes via the confirmed arrow', () => {
    const s = play(roll(6), cellRec(50), roll(4));
    expect(s.status).toBe('completed');
    expect(s.route[2]).toMatchObject({ transitionType: 'arrow', landedCell: 54, finalCell: 68 });
  });

  it('55 → 3 (confirmed snake)', () => {
    const s = play(roll(6), cellRec(52), roll(3));
    expect(s.position).toBe(3);
    expect(s.route[2].transitionType).toBe('snake');
  });

  it('does not invent transitions on unconfirmed cells', () => {
    const p = proposeRoll({ ...initialParticipantState(), status: 'playing', position: 10 }, 2, rules);
    expect(p).toMatchObject({ landedCell: 12, finalCell: 12, transitionType: 'move', transitionUnknown: true });
  });

  it('rejects moves after completion', () => {
    const done = play(roll(6), cellRec(66), roll(2));
    expect(() => proposeRoll(done, 1, rules)).toThrow(/завершена/);
    const s = play(roll(6), cellRec(66), roll(2), roll(1));
    expect(s.position).toBe(68);
    expect(s.ineffectiveEventIds).toHaveLength(1);
  });

  it('does not complete before entry', () => {
    expect(() => play(cellRec(68))).not.toThrow();
    const s = play(cellRec(68));
    expect(s.status).toBe('waiting');
    expect(s.ineffectiveEventIds).toHaveLength(1);
  });

  it('a void event cancels a move and recomputes the route; original stays', () => {
    const r1 = roll(6);
    const r2 = roll(4, { id: 'bad' });
    const v = ev({ type: 'void', supersedesEventId: 'bad' });
    const r3 = roll(2);
    const s = replay([r1, r2, v, r3], 'p1', rules);
    expect(s.voidedEventIds).toEqual(['bad']);
    expect(s.position).toBe(8);
    expect(s.route.map((r) => r.eventId)).not.toContain('bad');
  });

  it('manual override keeps the facilitator-confirmed final cell', () => {
    const s = play(roll(6), roll(4, { manualOverride: true, finalCell: 20 }));
    expect(s.position).toBe(20);
    expect(s.route[1]).toMatchObject({ landedCell: 10, finalCell: 20, transitionType: 'arrow', manualOverride: true });
  });

  it('isolates participants', () => {
    const a = roll(6, { participantId: 'A' });
    const b = roll(3, { participantId: 'B' });
    expect(replay([a, b], 'A', rules).position).toBe(6);
    expect(replay([a, b], 'B', rules).status).toBe('waiting');
  });
});
