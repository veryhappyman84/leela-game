import type { JourneyAnalytics } from './analytics';
import type { IntentRecord } from './model';

/**
 * Deterministic, descriptive pattern detection (Stage C §4). These are counts
 * and orderings of what was recorded — never psychological conclusions.
 */

export interface Patterns {
  repeatedCells: { cell: number; count: number }[];
  repeatedTransitions: { from: number; to: number; count: number; status: 'confirmed' | 'manual' }[];
  recurringThemes: { theme: string; count: number; share: number }[];
  frequentLevels: { level: number; count: number; share: number }[];
  longestDwells: { eventId: string; sequence: number; cell: number; dwellMs: number }[];
  intentChanges: { kind: IntentRecord['kind']; moveNumber: number; cell: number | null; from: string; to: string; at: string; reason: string }[];
}

const share = (n: number, total: number) => (total ? Math.round((n / total) * 1000) / 1000 : 0);

export function detectPatterns(a: JourneyAnalytics, intents: readonly IntentRecord[]): Patterns {
  const { stats, steps } = a;

  const transitions = new Map<string, { from: number; to: number; count: number; status: 'confirmed' | 'manual' }>();
  for (const s of steps) {
    if ((s.transitionStatus === 'confirmed' || s.transitionStatus === 'manual') && s.landedCell !== null && s.finalCell !== null) {
      const k = `${s.landedCell}>${s.finalCell}:${s.transitionStatus}`;
      const t = transitions.get(k) ?? { from: s.landedCell, to: s.finalCell, count: 0, status: s.transitionStatus };
      t.count += 1;
      transitions.set(k, t);
    }
  }

  const total = stats.gameplayVisits;
  const levels = Object.entries(stats.levelDistribution).map(([l, c]) => ({ level: Number(l), count: c }));
  const maxLevel = Math.max(0, ...levels.map((l) => l.count));

  return {
    repeatedCells: stats.cellFrequency.filter((c) => c.count >= 2)
      .map((c) => ({ cell: c.key, count: c.count }))
      .sort((x, y) => y.count - x.count || x.cell - y.cell),
    repeatedTransitions: [...transitions.values()].filter((t) => t.count >= 2)
      .sort((x, y) => y.count - x.count || x.from - y.from),
    recurringThemes: Object.entries(stats.philosophicalThemeDistribution)
      .filter(([, c]) => c >= 2)
      .map(([theme, count]) => ({ theme, count, share: share(count, total) }))
      .sort((x, y) => y.count - x.count || x.theme.localeCompare(y.theme)),
    frequentLevels: maxLevel === 0 ? [] : levels.filter((l) => l.count === maxLevel)
      .map((l) => ({ ...l, share: share(l.count, total) })),
    longestDwells: steps.filter((s) => s.dwellMs !== null && s.gameplayCells.length > 0)
      .map((s) => ({ eventId: s.eventId, sequence: s.sequence, cell: s.finalCell!, dwellMs: s.dwellMs! }))
      .sort((x, y) => y.dwellMs - x.dwellMs || x.sequence - y.sequence)
      .slice(0, 3),
    intentChanges: intents.map((i) => ({
      kind: i.kind, moveNumber: i.moveNumber, cell: i.currentCell, from: i.previousIntent, to: i.newIntent, at: i.createdAt, reason: i.reason,
    })),
  };
}
