import type { AiContext } from '../src/ai/contextBuilder';
import { renderPrompt } from '../src/ai/prompts/render';
import { ProviderError } from '../src/ai/providers/types';
import type { TaskId } from '../src/ai/schemas/outputs';
import { ConceptSemanticValidator } from '../src/ai/semantic';
import { validateOutput } from '../src/ai/validateOutput';
import type { OllamaAdapter } from './providers/ollama';

/**
 * Stage D11.4: readiness check of the local model (Local Sovereign AI).
 * Runs on the owner's computer against a local Ollama, with SYNTHETIC data only:
 *   1. the Ollama server answers (loopback only);
 *   2. the configured model is installed;
 *   3. one probe request per task returns within the timeout;
 *   4. the answer passes the full validator (schema, evidence, privacy, K9);
 *   5. the semantic concept heuristic finds nothing.
 * Nothing is installed or downloaded.
 */

export interface ReadinessStep { step: string; ok: boolean; detail: string }
export interface Readiness { ready: boolean; model: string; steps: ReadinessStep[] }

export async function ollamaReadiness(
  adapter: OllamaAdapter, context: AiContext,
  tasks: TaskId[] = ['journey-checkpoint', 'intent-evolution-analysis'], now: () => number = () => Date.now(),
): Promise<Readiness> {
  const steps: ReadinessStep[] = [];
  const model = adapter.info().model;
  const h = await adapter.health();
  steps.push({ step: 'Ollama отвечает', ok: h.available, detail: h.available ? `моделей: ${h.models.length}` : (h.error ?? 'нет ответа') });
  if (!h.available) return { ready: false, model, steps };
  steps.push({ step: `Модель «${model}» установлена`, ok: h.modelInstalled, detail: h.modelInstalled ? 'да' : `нет; установленные: ${h.models.map((m) => m.name).join(', ') || '—'}` });
  if (!h.modelInstalled) return { ready: false, model, steps };
  const concept = new ConceptSemanticValidator();
  for (const task of tasks) {
    const r = renderPrompt({ task, aiContext: context });
    const t0 = now();
    try {
      const out = await adapter.generate(r.request);
      const ms = now() - t0;
      steps.push({ step: `${task}: ответ получен`, ok: true, detail: `${ms} мс` });
      const v = validateOutput(task, out.text, context, { allowedKbIds: r.kbIds });
      const errs = v.issues.filter((i) => i.severity === 'error').map((i) => i.code);
      steps.push({ step: `${task}: ответ прошёл валидатор`, ok: v.ok, detail: v.ok ? 'да' : [...new Set(errs)].join(', ') });
      if (v.ok) {
        const sv = await concept.check({ task, output: v.value, context });
        steps.push({ step: `${task}: смысловая эвристика`, ok: sv.status !== 'failed', detail: sv.status === 'failed' ? sv.violations.map((x) => x.rule).join(', ') : 'нарушений не найдено (не подтверждено)' });
      }
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e;
      steps.push({ step: `${task}: ответ получен`, ok: false, detail: e.code });
    }
  }
  return { ready: steps.every((s) => s.ok), model, steps };
}
