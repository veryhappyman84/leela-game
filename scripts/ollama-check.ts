/**
 * npm run ollama:check — readiness of the local model (Stage D11.4).
 * Needs a running Ollama on this computer and LEELA_OLLAMA_MODEL; synthetic data only.
 * Does not install anything and does not contact any cloud service.
 */
import 'fake-indexeddb/auto';
import { content, boardRules } from '../src/content';
import { openDb } from '../src/db/db';
import { loadSession, type RepoContext } from '../src/db/repo';
import { buildAiContext } from '../src/ai/contextBuilder';
import { buildJourneyContext } from '../src/reports/journeyContext';
import { loadServerConfig } from '../server/config';
import { OllamaAdapter } from '../server/providers/ollama';
import { ollamaReadiness } from '../server/ollamaReadiness';
import { buildDemoSession } from './demo-session';

const cfg = loadServerConfig(process.env);
const s = cfg.providers.ollama;
if (!s.model) { console.error('Задайте LEELA_OLLAMA_MODEL (имя модели из `ollama list`). См. LOCAL_AI_SETUP.md'); process.exit(2); }
let t = Date.parse('2026-01-01T10:00:00.000Z'); let n = 0;
const ctx: RepoContext & { tick(ms: number): void } = { db: openDb('leela-ollama-check'), rules: boardRules, contentVersion: content.contentVersion, now: () => new Date(t), newId: () => `id-${++n}`, tick(ms) { t += ms; } };
const d = await buildDemoSession(ctx);
const bundle = (await loadSession(ctx, d.sessionId))!;
const ai = buildAiContext(buildJourneyContext(bundle, d.anna.id, 'facilitator', { content, rules: boardRules }));
const r = await ollamaReadiness(new OllamaAdapter({ ...s, enabled: true }), ai);
for (const st of r.steps) console.log(`${st.ok ? 'OK  ' : 'FAIL'} ${st.step} — ${st.detail}`);
console.log(r.ready ? `Готово: модель ${r.model} прошла проверку на синтетических данных.` : 'Не готово: см. строки FAIL и LOCAL_AI_SETUP.md.');
process.exit(r.ready ? 0 : 1);
