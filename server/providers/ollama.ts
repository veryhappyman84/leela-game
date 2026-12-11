import type { LlmProvider, LlmRequest, LlmResponse, ProviderInfo } from '../../src/ai/providers/types';
import { ProviderError } from '../../src/ai/providers/types';
import type { ProviderSettings } from '../config';
import { validateEndpoint } from '../endpoints';
import { abortError, statusError, withTimeout } from './common';

/**
 * Ollama adapter (local AI on this computer). Uses Ollama's HTTP API:
 *   GET  /api/tags  — availability + installed models
 *   POST /api/chat  — generation with `format` = JSON Schema (structured output),
 *                     `num_ctx` (context limit), `num_predict` (output limit).
 * The endpoint is restricted to loopback (see endpoints.ts). fetch is injected
 * so tests run against a simulated Ollama.
 */

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface OllamaModel { name: string; sizeBytes: number | null }
export interface OllamaHealth { available: boolean; models: OllamaModel[]; modelInstalled: boolean; error: string | null }

export class OllamaAdapter implements LlmProvider {
  private readonly base: string;
  constructor(private readonly s: ProviderSettings, private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike) {
    if (!s.model) throw new ProviderError('ollama: model is not configured', 'config');
    this.base = validateEndpoint('ollama', s.endpoint ?? '');
  }

  info(): ProviderInfo {
    return { kind: 'ollama', model: this.s.model!, network: 'local', paid: false, label: 'Ollama (локально)' };
  }

  async listModels(signal?: AbortSignal): Promise<OllamaModel[]> {
    const t = withTimeout(signal, Math.min(this.s.timeoutMs, 5_000));
    try {
      const r = await this.fetchImpl(`${this.base}/api/tags`, { method: 'GET', signal: t.signal });
      if (!r.ok) throw statusError('ollama', r.status);
      const data = (await r.json()) as { models?: { name?: unknown; size?: unknown }[] };
      return (data.models ?? []).filter((m) => typeof m.name === 'string')
        .map((m) => ({ name: m.name as string, sizeBytes: typeof m.size === 'number' ? m.size : null }));
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      if (t.signal.aborted) throw abortError('ollama', t.timedOut());
      throw new ProviderError('ollama: local server is not reachable', 'network');
    } finally { t.done(); }
  }

  async health(signal?: AbortSignal): Promise<OllamaHealth> {
    try {
      const models = await this.listModels(signal);
      const want = this.s.model!;
      const installed = models.some((m) => m.name === want || m.name === `${want}:latest` || m.name.split(':')[0] === want);
      return { available: true, models, modelInstalled: installed, error: installed ? null : 'model not installed' };
    } catch (e) {
      return { available: false, models: [], modelInstalled: false, error: (e as Error).message };
    }
  }

  async generate(req: LlmRequest, signal?: AbortSignal): Promise<LlmResponse> {
    const t = withTimeout(signal, this.s.timeoutMs);
    try {
      const r = await this.fetchImpl(`${this.base}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: t.signal,
        body: JSON.stringify({
          model: this.s.model,
          stream: false,
          messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
          format: req.jsonSchema ?? 'json',
          options: { num_ctx: this.s.maxInputTokens, num_predict: Math.min(req.maxOutputTokens, this.s.maxOutputTokens), temperature: req.temperature },
        }),
      });
      if (!r.ok) throw r.status === 404 ? new ProviderError('ollama: model is not installed', 'config') : statusError('ollama', r.status);
      const data = (await r.json()) as { model?: string; message?: { content?: unknown }; done_reason?: string; prompt_eval_count?: number; eval_count?: number };
      const text = typeof data.message?.content === 'string' ? data.message.content : '';
      if (data.done_reason === 'length') throw new ProviderError('ollama: output truncated (num_predict)', 'truncated');
      if (!text) throw new ProviderError('ollama: empty content', 'parse');
      return {
        provider: 'ollama', model: data.model ?? this.s.model!, text, synthetic: false,
        usage: { inputTokens: data.prompt_eval_count ?? null, outputTokens: data.eval_count ?? null },
      };
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      if (t.signal.aborted) throw abortError('ollama', t.timedOut());
      throw new ProviderError('ollama: local server is not reachable', 'network');
    } finally { t.done(); }
  }
}
