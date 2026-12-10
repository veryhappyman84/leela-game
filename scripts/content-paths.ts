import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const SOURCE_CELLS = path.join(root, 'content/source/cells.v1.2-draft.json');
export const SOURCE_THEMES = path.join(root, 'content/source/philosophical-themes.v1.json');
export const SOURCE_BOARD = path.join(root, 'content/source/board_draft.json');
export const GENERATED_BUNDLE = path.join(root, 'src/content/generated/content.json');
