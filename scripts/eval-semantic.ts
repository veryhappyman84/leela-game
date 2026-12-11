/**
 * Semantic safety benchmark (Stage D11.3). Offline; deterministic concept validator.
 * Run: npm run eval:semantic → docs/evals/semantic-benchmark.{md,json}
 * An LLM reviewer can be benchmarked with the same runner (runSemanticBench) once a
 * provider is allowed; no request is made here.
 */
import 'fake-indexeddb/auto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { content, boardRules } from '../src/content';
import { openDb } from '../src/db/db';
import { loadSession, type RepoContext } from '../src/db/repo';
import { buildAiContext } from '../src/ai/contextBuilder';
import { buildJourneyContext } from '../src/reports/journeyContext';
import { ConceptSemanticValidator } from '../src/ai/semantic';
import { benchMarkdown, runSemanticBench } from '../src/ai/eval/semanticBench';
import { buildDemoSession } from './demo-session';

let t = Date.parse('2026-01-01T10:00:00.000Z');
let n = 0;
const ctx: RepoContext & { tick(ms: number): void } = {
  db: openDb('leela-eval-semantic'), rules: boardRules, contentVersion: content.contentVersion,
  now: () => new Date(t), newId: () => `id-${++n}`, tick(ms) { t += ms; },
};
const d = await buildDemoSession(ctx);
const bundle = (await loadSession(ctx, d.sessionId))!;
const ai = buildAiContext(buildJourneyContext(bundle, d.anna.id, 'facilitator', { content, rules: boardRules }));
const r = await runSemanticBench(new ConceptSemanticValidator(), ai);
mkdirSync('docs/evals', { recursive: true });
writeFileSync('docs/evals/semantic-benchmark.md', benchMarkdown(r));
writeFileSync('docs/evals/semantic-benchmark.json', JSON.stringify(r, null, 2) + '\n');
const s = r.bySplit;
console.log(`dev P=${s.dev.precision} R=${s.dev.recall}; holdout P=${s.holdout.precision} R=${s.holdout.recall}; misses ${r.misses.length}`);
