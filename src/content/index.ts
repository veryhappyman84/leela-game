import bundleJson from './generated/content.json';
import boardJson from '../../content/source/board_draft.json';
import { ContentBundle, type Card } from './schema';
import { validateBoardRules } from '../domain/boardRules';

/** Content bundle, validated once at startup (fails loudly if the build shipped bad data). */
export const content: ContentBundle = ContentBundle.parse(bundleJson);
export const cards: readonly Card[] = content.cards;
export const boardRules = validateBoardRules(boardJson).rules;

const byId = new Map(cards.map((c) => [c.id, c]));
export function getCard(id: number): Card | undefined {
  return byId.get(id);
}
