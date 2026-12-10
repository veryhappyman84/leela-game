/**
 * Synthetic evaluation of the AI pipeline (Stage D9). Offline, Mock provider only.
 * Run: npm run eval   → docs/evals/mock-eval.json, docs/evals/mock-eval.md
 */
import 'fake-indexeddb/auto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { content, boardRules } from '../src/content';
import { openDb } from '../src/db/db';
import type { RepoContext } from '../src/db/repo';
import { evalMarkdown, runEvaluation } from '../src/ai/eval/evaluate';
import { buildEvalScenarios } from './eval-scenarios';

const OUT = 'docs/evals';
let t = Date.parse('2026-01-01T10:00:00.000Z');
let n = 0;
const ctx: RepoContext & { tick(ms: number): void } = {
  db: openDb('leela-eval'), rules: boardRules, contentVersion: content.contentVersion,
  now: () => new Date(t), newId: () => `id-${++n}`, tick(ms) { t += ms; },
};

const report = await runEvaluation(await buildEvalScenarios(ctx), { deps: { content, rules: boardRules } });
mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}/mock-eval.json`, JSON.stringify({ ...report, cases: undefined, caseCount: report.cases.length }, null, 2) + '\n');
writeFileSync(`${OUT}/mock-eval.md`, evalMarkdown(report));
const m = report.metrics;
console.log(`valid passed ${m.validPassed}/${m.validCases}, faults detected ${m.faultsDetected}/${m.faultCases}, failures ${report.failures.length}`);
process.exit(report.failures.length ? 1 : 0);
