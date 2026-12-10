import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { validateBoardRules } from '../src/domain/boardRules';
import { SOURCE_BOARD } from '../scripts/content-paths';

describe('board rules', () => {
  const { rules } = validateBoardRules(JSON.parse(readFileSync(SOURCE_BOARD, 'utf8')));

  it('keeps automatic classic mode disabled for the incomplete draft', () => {
    expect(rules.status).toBe('incomplete');
    expect(rules.automaticModeAllowed).toBe(false);
  });

  it('exposes only the confirmed examples', () => {
    expect([...rules.confirmedTransitions.entries()].sort((a, b) => a[0] - b[0])).toEqual([
      [54, 68],
      [55, 3],
      [72, 51],
    ]);
    expect(rules).toMatchObject({ entryRoll: 6, entryCell: 6, goal: 68, maxCell: 72, waitingCell: 68 });
  });

  it('rejects transitions outside the board', () => {
    expect(() =>
      validateBoardRules({ status: 'x', confirmed_examples: { '80': 1 }, entryRoll: 6, entryCell: 6, goal: 68, maxCell: 72 }),
    ).toThrow();
  });
});
