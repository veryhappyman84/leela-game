/** Builds src/ai/prompts/generated.json from prompts/*.md and updates prompts/versions.lock.json. */
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { checkLock, parsePromptFile, type PromptLock } from '../src/ai/prompts/parse';

const DIR = 'prompts';
const LOCK = `${DIR}/versions.lock.json`;
const OUT = 'src/ai/prompts/generated.json';

export function readPrompts() {
  return readdirSync(DIR).filter((f) => f.endsWith('.md') && f !== 'README.md').sort()
    .map((f) => parsePromptFile(readFileSync(`${DIR}/${f}`, 'utf8'), f));
}

if (process.argv[1]?.endsWith('build-prompts.ts')) {
  const entries = readPrompts();
  const lock: PromptLock = existsSync(LOCK) ? JSON.parse(readFileSync(LOCK, 'utf8')) : {};
  const errors = checkLock(entries, lock);
  if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
  for (const e of entries) lock[`${e.id}@${e.version}`] = e.sha256;
  const sorted = Object.fromEntries(Object.entries(lock).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(LOCK, JSON.stringify(sorted, null, 2) + '\n');
  writeFileSync(OUT, JSON.stringify({ schema: 'leela-prompts', prompts: entries }, null, 2) + '\n');
  console.log(`Prompts: ${entries.length} → ${OUT}`);
}
