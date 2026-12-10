import { describe, expect, it } from 'vitest';
import { cards, content } from '../src/content';
import { computeJourney, type AnalyticsInput } from '../src/domain/analytics';
import { detectPatterns } from '../src/domain/patterns';
import { emptyAssessment, type GameEvent, type Participant, type Session } from '../src/domain/model';
import { cellRec, ev, roll, rules } from './helpers';

const themeKeys = content.classifications.philosophicalThemes.themes.map((t) => t.key);

function participant(id = 'p1', extra: Partial<Participant> = {}): Participant {
  return {
    id, sessionId: 's1', displayName: id, initialIntent: 'I', intentCategory: 'self',
    initialRatings: emptyAssessment(), finalIntent: null, finalRatings: emptyAssessment(), answerStatus: 'pending',
    insights: '', intendedAction: '', consentAI: false, consentSharing: false, allowReportExport: false, ...extra,
  };
}
function session(extra: Partial<Session> = {}): Session {
  return {
    id: 's1', title: '', mode: 'individual', boardEdition: 'b', rulesVersion: 'r', contentVersion: 'c',
    createdAt: '2026-01-01T09:00:00.000Z', startedAt: '2026-01-01T10:00:00.000Z', endedAt: null, status: 'active',
    facilitatorId: 'f', participantIds: ['p1'], pauseIntervals: [], revision: 1, ...extra,
  };
}
const at = (min: number) => new Date(Date.parse('2026-01-01T10:00:00.000Z') + min * 60_000).toISOString();
function run(events: GameEvent[], extra: Partial<AnalyticsInput> = {}) {
  return computeJourney({ session: session(), participant: participant(), events, intents: [], discussions: [], rules, cards, themeKeys, ...extra });
}

describe('journey analytics', () => {
  it('counts symbolic entry separately from gameplay visits; 68 before entry is not a visit', () => {
    const { stats, steps } = run([roll(2), roll(4), roll(6)]);
    expect(stats.entryAttempts).toBe(3);
    expect(stats.failedEntryAttempts).toBe(2);
    expect(stats.symbolicEntryEvents).toBe(1);
    expect(steps[2]).toMatchObject({ symbolicCells: [1], gameplayCells: [6] });
    expect(stats.gameplayVisits).toBe(1);
    expect(stats.cellFrequency).toEqual([{ key: 6, count: 1 }]);
    expect(stats.cellFrequency.some((c) => c.key === 68 || c.key === 1)).toBe(false);
    expect(stats.symbolicThemeDistribution.identity_illusion).toBe(1);
    expect(stats.philosophicalThemeDistribution.identity_illusion).toBe(1); // cell 6 only
  });

  it('counts landing and end of a confirmed snake as two visits, repeated cells and sixes', () => {
    const { stats } = run([roll(6), cellRec(71), roll(1), cellRec(50), roll(1), roll(6)]);
    // visits: 6, 71, 72, 51, 50, 51, 57
    expect(stats.gameplayVisits).toBe(7);
    expect(stats.uniqueCells).toBe(6);
    expect(stats.repeatedVisits).toBe(1);
    expect(stats.confirmedSnakes).toBe(1);
    expect(stats.manualPositionRecords).toBe(2);
    expect(stats.sixes).toBe(2);
    expect(stats.totalRolls).toBe(4);
    expect(stats.highestCellAfterEntry).toBe(72);
    expect(stats.topCells[0]).toEqual({ key: 51, count: 2 });
    expect(stats.levelDistribution[8]).toBe(2);
  });

  it('distinguishes confirmed from manually recorded transitions', () => {
    const { stats, steps } = run([roll(6), cellRec(50), roll(4), ]);
    expect(steps[2].transitionStatus).toBe('confirmed');
    expect(stats.confirmedArrows).toBe(1);
    const m = run([roll(6), roll(4, { manualOverride: true, finalCell: 20 })]);
    expect(m.steps[1].transitionStatus).toBe('manual');
    expect(m.stats.confirmedArrows).toBe(0);
    expect(m.stats.manualTransitions).toBe(1);
  });

  it('excludes cancelled events from statistics but counts them for audit', () => {
    const bad = roll(5, { id: 'bad' });
    const { stats } = run([roll(6), bad, ev({ type: 'void', supersedesEventId: 'bad' }), roll(1)]);
    expect(stats.cancelledEvents).toBe(1);
    expect(stats.totalRolls).toBe(2);
    expect(stats.finalPosition).toBe(7);
    expect(stats.cellFrequency.map((c) => c.key)).toEqual([6, 7]);
  });

  it('excludes pauses and measures time before entry and dwell', () => {
    const events = [roll(3, { timestampUTC: at(1) }), roll(6, { timestampUTC: at(5) }), roll(2, { timestampUTC: at(20) })];
    const s = session({ pauseIntervals: [{ start: at(10), end: at(15) }], endedAt: at(30), status: 'ended_early' });
    const { stats, steps } = run(events, { session: s });
    expect(stats.timeBeforeEntryMs).toBe(5 * 60_000);
    expect(steps[1].dwellMs).toBe(10 * 60_000); // 5→20 minus 5-minute pause
    expect(steps[2].dwellMs).toBe(10 * 60_000); // 20→30 (session end)
    expect(stats.sessionDurationMs).toBe(30 * 60_000);
    expect(stats.activeDurationMs).toBe(25 * 60_000);
    expect(stats.pauseDurationMs).toBe(5 * 60_000);
    expect(stats.participantActiveMs).toBe(24 * 60_000);
    expect(stats.journeyComplete).toBe(false);
    expect(stats.sessionStatus).toBe('ended_early');
  });

  it('isolates participants', () => {
    const events = [roll(6, { participantId: 'p1' }), roll(6, { participantId: 'p2' }), roll(3, { participantId: 'p2' })];
    expect(run(events).stats.gameplayVisits).toBe(1);
    expect(run(events, { participant: participant('p2') }).stats.gameplayVisits).toBe(2);
  });

  it('self-assessment differences only when both values exist', () => {
    const p = participant('p1', {
      initialRatings: { ...emptyAssessment(), innerPeace: 4, lifeDirection: 5 },
      finalRatings: { ...emptyAssessment(), innerPeace: 7, intentClarity: 8 },
    });
    const sa = run([], { participant: p }).stats.selfAssessment;
    expect(sa).toHaveLength(7);
    expect(sa.find((x) => x.key === 'innerPeace')).toEqual({ key: 'innerPeace', before: 4, after: 7, diff: 3 });
    expect(sa.find((x) => x.key === 'lifeDirection')!.diff).toBeNull();
    expect(sa.find((x) => x.key === 'intentClarity')!.diff).toBeNull();
  });

  it('discussion themes count only confirmed records (latest per move)', () => {
    const e = roll(6, { id: 'm1' });
    const discussions = [
      { id: 'd1', sessionId: 's1', participantId: 'p1', eventId: 'm1', topics: ['career' as const], confirmedAt: at(1) },
      { id: 'd2', sessionId: 's1', participantId: 'p1', eventId: 'm1', topics: ['emotions' as const, 'self' as const], confirmedAt: at(2) },
    ];
    const { stats } = run([e, roll(2)], { discussions });
    expect(stats.discussionThemeDistribution).toMatchObject({ career: 0, emotions: 1, self: 1 });
    expect(stats.movesWithConfirmedDiscussion).toBe(1);
  });

  it('is deterministic', () => {
    const events = [roll(6), roll(3), roll(4)];
    expect(JSON.stringify(run(events))).toBe(JSON.stringify(run(events)));
  });
});

describe('patterns', () => {
  it('detects repeated cells, transitions, recurring themes and frequent levels', () => {
    const a = run([roll(6), cellRec(52), roll(3), cellRec(52), roll(3), roll(1)]);
    const p = detectPatterns(a, []);
    expect(p.repeatedCells[0]).toEqual({ cell: 3, count: 2 }); // 55→3 twice
    expect(p.repeatedTransitions).toEqual([{ from: 55, to: 3, count: 2, status: 'confirmed' }]);
    expect(p.recurringThemes.map((t) => t.theme)).toContain('identity_illusion');
    expect(p.frequentLevels.length).toBeGreaterThan(0);
  });
});
