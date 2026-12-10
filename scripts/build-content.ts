/**
 * Runs the content migration on the editorial source file and writes the
 * normalized bundle the app imports. Fails (exit 1) if validation fails.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { migrateSource } from '../src/content/migrations';
import { validateBundle } from '../src/content/validate';
import { GENERATED_BUNDLE, SOURCE_CELLS, SOURCE_THEMES } from './content-paths';

const raw = JSON.parse(readFileSync(SOURCE_CELLS, 'utf8'));
const bundle = migrateSource(raw, JSON.parse(readFileSync(SOURCE_THEMES, 'utf8')));
const report = validateBundle(bundle);
for (const w of report.warnings) console.warn(`warning: ${w}`);
if (!report.ok) {
  for (const e of report.errors) console.error(`error: ${e}`);
  process.exit(1);
}
mkdirSync(path.dirname(GENERATED_BUNDLE), { recursive: true });
writeFileSync(GENERATED_BUNDLE, JSON.stringify(bundle, null, 2) + '\n');
console.log(
  `content bundle written: ${report.stats.cards} cards, ${report.stats.questions} questions, ${report.stats.cues} cues`,
);
