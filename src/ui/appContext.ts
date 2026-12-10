import { openDb } from '../db/db';
import type { RepoContext } from '../db/repo';
import { boardRules, content } from '../content';

/** Single app-wide repository context (one IndexedDB connection). */
export const repoCtx: RepoContext = {
  db: openDb(),
  rules: boardRules,
  contentVersion: content.contentVersion,
};
