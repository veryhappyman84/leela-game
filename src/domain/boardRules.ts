import { z } from 'zod';

/**
 * Raw board configuration from the package (`board_draft.json`).
 * Status "incomplete_..." means the full snake/arrow table and the special
 * series-of-sixes rules are NOT verified: automatic classic play must stay off.
 */
export const BoardDraftSource = z.strictObject({
  status: z.string().min(1),
  confirmed_examples: z.record(z.string().regex(/^\d+$/), z.number().int()),
  entryRoll: z.number().int().min(1).max(6),
  entryCell: z.number().int().min(1),
  goal: z.number().int().min(1),
  maxCell: z.number().int().min(1),
});

export interface BoardRules {
  boardEdition: string;
  rulesVersion: string;
  status: 'incomplete' | 'verified';
  /** Only true once a complete, licensed transition table has been verified. */
  automaticModeAllowed: boolean;
  /** Cell a waiting player is shown on before entry (not counted as a visit). */
  waitingCell: number;
  /** Cell registered as "birth" when the entry roll is made. */
  birthCell: number;
  entryRoll: number;
  entryCell: number;
  goal: number;
  maxCell: number;
  /**
   * Transitions confirmed in the accessible text (from → to). This is NOT the
   * full table; any cell missing here is "unknown", not "no transition".
   */
  confirmedTransitions: ReadonlyMap<number, number>;
}

export function validateBoardRules(raw: unknown): { rules: BoardRules; warnings: string[] } {
  const src = BoardDraftSource.parse(raw);
  const warnings: string[] = [];
  const verified = src.status === 'verified';
  if (!verified) warnings.push(`board status "${src.status}": automatic classic mode disabled, manual journal only`);
  const confirmed = new Map<number, number>();
  for (const [from, to] of Object.entries(src.confirmed_examples)) {
    const f = Number(from);
    if (f < 1 || f > src.maxCell || to < 1 || to > src.maxCell || f === to) {
      throw new Error(`invalid transition ${from}→${to}`);
    }
    confirmed.set(f, to);
  }
  if (src.goal > src.maxCell || src.entryCell > src.maxCell) throw new Error('goal/entryCell outside board');
  return {
    warnings,
    rules: {
      boardEdition: 'johari-72-unverified',
      rulesVersion: verified ? 'verified-1' : 'draft-1.2-partial',
      status: verified ? 'verified' : 'incomplete',
      automaticModeAllowed: verified,
      waitingCell: src.goal,
      birthCell: 1,
      entryRoll: src.entryRoll,
      entryCell: src.entryCell,
      goal: src.goal,
      maxCell: src.maxCell,
      confirmedTransitions: confirmed,
    },
  };
}
