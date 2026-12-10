import OpenAI from 'openai';
import type { LlmProvider, LlmRequest, LlmResponse, ProviderInfo } from '../../src/ai/providers/types';
import { ProviderError } from '../../src/ai/providers/types';
import type { ProviderSettings } from '../config';
import { abortError, statusError, systemAndUser, withTimeout } from './common';

/** Minimal surface of the OpenAI SDK used here (lets tests inject a fake client). */
export interface OpenAiClientLike {
  chat: { completions: { create(body: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming, opts?: { signal?: AbortSignal; timeout?: number }): Promise<OpenAI.Chat.ChatCompletion> } };
}

export function defaultOpenAiClient(s: ProviderSettings): OpenAiClientLike {
  return new OpenAI({ apiKey: s.apiKey ?? undefined, baseURL: s.endpoint ?? undefined, timeout: s.timeoutMs, maxRetries: 0 });
}

/** OpenAI adapter (official SDK, server side only). Structured output via json_schema. */
export class OpenAiAdapter implements LlmProvider {
  private readonly client: OpenAiClientLike;
  constructor(private readonly s: ProviderSettings, client?: OpenAiClientLike) {
    if (!s.model) throw new ProviderError('openai: model is not configured', 'config');
    if (!s.apiKey) throw new ProviderError('openai: API key is not configured', 'config');
    this.client = client ?? defaultOpenAiClient(s);
  }

  info(): ProviderInfo {
    return { kind: 'openai', model: this.s.model!, network: 'external', paid: true, label: 'OpenAI (сервер)' };
  }

  async generate(req: LlmRequest, signal?: AbortSignal): Promise<LlmResponse> {
    const { system, user } = systemAndUser(req.messages);
    const t = withTimeout(signal, this.s.timeoutMs);
    try {
      const res = await this.client.chat.completions.create({
        model: this.s.model!,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        max_completion_tokens: Math.min(req.maxOutputTokens, this.s.maxOutputTokens),
        response_format: req.jsonSchema
          ? { type: 'json_schema', json_schema: { name: req.outputSchema.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64), schema: req.jsonSchema, strict: false } }
          : { type: 'json_object' },
      }, { signal: t.signal, timeout: this.s.timeoutMs });
      const choice = res.choices[0];
      if (!choice) throw new ProviderError('openai: empty response', 'parse');
      if (choice.message.refusal) throw new ProviderError('openai: the model refused the request', 'refused');
      if (choice.finish_reason === 'length') throw new ProviderError('openai: output truncated (max tokens)', 'truncated');
      const text = choice.message.content ?? '';
      if (!text) throw new ProviderError('openai: empty content', 'parse');
      return {
        provider: 'openai', model: res.model || this.s.model!, text, synthetic: false,
        usage: { inputTokens: res.usage?.prompt_tokens ?? null, outputTokens: res.usage?.completion_tokens ?? null },
      };
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      if (t.signal.aborted || e instanceof OpenAI.APIUserAbortError) throw abortError('openai', t.timedOut());
      if (e instanceof OpenAI.APIConnectionTimeoutError) throw new ProviderError('openai: timeout', 'timeout');
      if (e instanceof OpenAI.APIConnectionError) throw new ProviderError('openai: connection failed', 'network');
      if (e instanceof OpenAI.APIError) throw statusError('openai', e.status);
      throw new ProviderError('openai: unexpected error', 'http');
    } finally {
      t.done();
    }
  }
}
