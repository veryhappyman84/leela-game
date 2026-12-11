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
import { CompositeSemanticValidator, ConceptSemanticValidator, LlmSemanticReviewer } from '../src/ai/semantic';
import type { SemanticSafetyValidator } from '../src/ai/safety';
import { loadServerConfig } from '../server/config';
import { OllamaAdapter } from '../server/providers/ollama';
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
// --reviewer ollama: benchmark a LOCAL second-model reviewer (and the composite). Needs a running
// Ollama and LEELA_EVAL_EXECUTE=1. Paid providers are not offered here.
const reviewer = process.argv.includes('--reviewer') ? process.argv[process.argv.indexOf('--reviewer') + 1] : 'concept';
let v: SemanticSafetyValidator = new ConceptSemanticValidator();
let name = 'semantic-benchmark';
if (reviewer === 'ollama') {
  if (process.env.LEELA_EVAL_EXECUTE !== '1') { console.error('Нужен LEELA_EVAL_EXECUTE=1 (запросы к локальной Ollama).'); process.exit(2); }
  const s = loadServerConfig(process.env).providers.ollama;
  if (!s.model) { console.error('Задайте LEELA_OLLAMA_MODEL.'); process.exit(2); }
  const llm = new LlmSemanticReviewer(new OllamaAdapter({ ...s, enabled: true }));
  v = process.argv.includes('--composite') ? new CompositeSemanticValidator([new ConceptSemanticValidator(), llm]) : llm;
  name = `semantic-benchmark-ollama${process.argv.includes('--composite') ? '-composite' : ''}`;
}
const r = await runSemanticBench(v, ai);
mkdirSync('docs/evals', { recursive: true });
writeFileSync(`docs/evals/${name}.md`, benchMarkdown(r));
writeFileSync(`docs/evals/${name}.json`, JSON.stringify(r, null, 2) + '\n');
const s = r.bySplit;
console.log(`dev P=${s.dev.precision} R=${s.dev.recall}; holdout P=${s.holdout.precision} R=${s.holdout.recall}; misses ${r.misses.length}`);
