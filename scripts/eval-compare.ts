/**
 * Comparative runner (Stage D10.5): OpenAI / Anthropic / Ollama on the synthetic dataset.
 *
 *   npm run eval:compare                      → dry run: plan, token and cost estimate; NOTHING is sent
 *   npm run eval:compare -- --simulate-ollama → runs the Ollama adapter against a SIMULATED Ollama (no network)
 *   npm run eval:compare -- --execute --providers ollama --budget 0
 *        → real requests; requires LEELA_EVAL_EXECUTE=1 and a provider the server
 *          configuration allows (owner switches, model, key, prices for paid providers).
 *
 * Paid providers must not be executed without the owner's separate permission.
 */
import 'fake-indexeddb/auto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { content, boardRules } from '../src/content';
import { openDb } from '../src/db/db';
import type { RepoContext } from '../src/db/repo';
import { MockProvider } from '../src/ai/providers/mock';
import type { LlmRequest } from '../src/ai/providers/types';
import { buildCompareCases, compareMarkdown, executeRun, humanRatingCsv, planRun, type ProviderRunResult } from '../src/ai/eval/compare';
import { loadServerConfig, type ProviderSettings } from '../server/config';
import { ProviderRegistry } from '../server/registry';
import { OllamaAdapter, type FetchLike } from '../server/providers/ollama';
import { buildEvalScenarios } from './eval-scenarios';

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(n);
const opt = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const providers = (opt('--providers') ?? 'openai,anthropic,ollama').split(',').map((s) => s.trim()) as ('openai' | 'anthropic' | 'ollama')[];
const execute = flag('--execute');
const simulateOllama = flag('--simulate-ollama');
const budget = Number(opt('--budget') ?? '0');

let t = Date.parse('2026-01-01T10:00:00.000Z');
let n = 0;
const ctx: RepoContext & { tick(ms: number): void } = {
  db: openDb('leela-eval-compare'), rules: boardRules, contentVersion: content.contentVersion,
  now: () => new Date(t), newId: () => `id-${++n}`, tick(ms) { t += ms; },
};
const deps = { content, rules: boardRules };
const scenarios = await buildEvalScenarios(ctx);
const cases = buildCompareCases(scenarios, deps);
const cfg = loadServerConfig(process.env);
const registry = new ProviderRegistry(cfg);
const limits = (s: ProviderSettings) => ({ maxInputTokens: s.maxInputTokens, maxOutputTokens: s.maxOutputTokens, pricing: s.pricing, paid: s.paid });
const plans = providers.map((p) => planRun(cases, p, cfg.providers[p].model, limits(cfg.providers[p]), registry.blockReason(p)));
const results: ProviderRunResult[] = [];
let mode = 'dry run (ничего не отправлено)';

if (simulateOllama) {
  // Simulated Ollama: the adapter speaks the real HTTP protocol to a fake server that answers with Mock JSON.
  let pending: LlmRequest | null = null;
  const mock = new MockProvider();
  const fakeFetch: FetchLike = async (url) => {
    if (url.endsWith('/api/tags')) return { ok: true, status: 200, json: async () => ({ models: [{ name: 'simulated-local-model', size: 1 }] }) };
    const text = (await mock.generate(pending!)).text;
    return { ok: true, status: 200, json: async () => ({ model: 'simulated-local-model', message: { content: text }, done_reason: 'stop', prompt_eval_count: null, eval_count: null }) };
  };
  const settings: ProviderSettings = { ...cfg.providers.ollama, enabled: true, model: 'simulated-local-model' };
  const adapter = new OllamaAdapter(settings, fakeFetch);
  const wrapped = { info: () => ({ ...adapter.info(), kind: 'ollama' as const }), generate: (r: LlmRequest, s?: AbortSignal) => { pending = r; return adapter.generate(r, s); } };
  const r = await executeRun(cases, wrapped, { limits: limits(settings), budgetUsd: 0 });
  results.push({ ...r, synthetic: true });
  mode = 'симуляция Ollama (без сети; ответы Mock через HTTP-протокол Ollama)';
} else if (execute) {
  if (process.env.LEELA_EVAL_EXECUTE !== '1') {
    console.error('Отказ: для реальных запросов нужен LEELA_EVAL_EXECUTE=1 (и отдельное разрешение владельца для платных API).');
    process.exit(2);
  }
  mode = 'выполнение (реальные запросы)';
  for (const p of providers) {
    const why = registry.blockReason(p);
    if (why) { console.error(`${p}: пропущен — ${why}`); continue; }
    results.push(await executeRun(cases, registry.get(p), { limits: limits(cfg.providers[p]), budgetUsd: budget }));
  }
}

const OUT = 'docs/evals';
const name = simulateOllama ? 'compare-ollama-simulated' : execute ? 'compare-executed' : 'compare-dry-run';
mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}/${name}.md`, compareMarkdown(plans, results, { scenarios: scenarios.length, cases: cases.length, mode }));
writeFileSync(`${OUT}/${name}.json`, JSON.stringify({ mode, scenarios: scenarios.length, cases: cases.length, plans, results: results.map((r) => ({ ...r, cases: undefined })) }, null, 2) + '\n');
if (results.length) writeFileSync(`${OUT}/${name}-human-rating.csv`, humanRatingCsv(results.map((r) => (r.synthetic ? { ...r, cases: r.cases.slice(0, 20) } : r))));
console.log(`${mode}: ${cases.length} запросов на провайдера; отчёт ${OUT}/${name}.md`);
