/**
 * Content gate: validates the source file through its migration and checks that
 * the committed generated bundle is in sync with it. Exit code 1 on any error.
 */
import { readFileSync, existsSync } from 'node:fs';
import { migrateSource } from '../src/content/migrations';
import { validateBundle } from '../src/content/validate';
import { validateBoardRules } from '../src/domain/boardRules';
import { validateKb, rawKbEntries, rawKbSources } from '../src/kb';
import { GENERATED_BUNDLE, SOURCE_BOARD, SOURCE_CELLS, SOURCE_THEMES } from './content-paths';

let failed = false;
const bundle = migrateSource(JSON.parse(readFileSync(SOURCE_CELLS, 'utf8')), JSON.parse(readFileSync(SOURCE_THEMES, 'utf8')));
const report = validateBundle(bundle);
console.log('Content:', JSON.stringify(report.stats));
for (const w of report.warnings) console.warn(`warning: ${w}`);
for (const e of report.errors) console.error(`error: ${e}`);
if (!report.ok) failed = true;

if (!existsSync(GENERATED_BUNDLE)) {
  console.error('error: generated bundle missing — run `npm run content:build`');
  failed = true;
} else if (JSON.stringify(JSON.parse(readFileSync(GENERATED_BUNDLE, 'utf8'))) !== JSON.stringify(bundle)) {
  console.error('error: generated bundle is out of date — run `npm run content:build`');
  failed = true;
}

const board = validateBoardRules(JSON.parse(readFileSync(SOURCE_BOARD, 'utf8')));
console.log(`Board: status=${board.rules.status}, automatic classic mode allowed=${board.rules.automaticModeAllowed}`);
for (const w of board.warnings) console.warn(`warning: ${w}`);

const kbErrors = validateKb(rawKbSources, rawKbEntries, bundle.classifications.philosophicalThemes.themes.map((t) => t.key));
console.log(`Knowledge base: ${(rawKbEntries as { entries: unknown[] }).entries.length} entries, all marked as editorial draft`);
for (const e of kbErrors) console.error(`error: kb ${e}`);
if (kbErrors.length) failed = true;

console.log(failed ? 'RESULT: FAILED' : 'RESULT: OK');
process.exit(failed ? 1 : 0);
