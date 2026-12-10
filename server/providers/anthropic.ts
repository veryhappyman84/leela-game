import Anthropic from '@anthropic-ai/sdk';
import type { LlmProvider, LlmRequest, LlmResponse, ProviderInfo } from '../../src/ai/providers/types';
import { ProviderError } from '../../src/ai/providers/types';
import type { ProviderSettings } from '../config';
import { abortError, statusError, systemAndUser, withTimeout } from './common';

/** Minimal surface of the Anthropic SDK used here (lets tests inject a fake client). */
export interface AnthropicClientLike {
  messages: { create(body: Anthropic.MessageCreateParamsNonStreaming, opts?: { signal?: AbortSignal; timeout?: number }): Promise<Anthropic.Message> };
}

export function defaultAnthropicClient(s: ProviderSettings): AnthropicClientLike {
  return new Anthropic({ apiKey: s.apiKey ?? undefined, baseURL: s.endpoint ?? undefined, timeout: s.timeoutMs, maxRetries: 0 });
}

/**
 * Anthropic adapter (official SDK, server side only).
 * Structured output via output_config.format (json_schema). No sampling
 * parameters are sent (current models reject them); the model id comes from config.
 * A `refusal` stop reason is reported as an error, never as an answer.
 */
export class AnthropicAdapter implements LlmProvider {
  private readonly client: AnthropicClientLike;
  constructor(private readonly s: ProviderSettings, client?: AnthropicClientLike) {
    if (!s.model) throw new ProviderError('anthropic: model is not configured', 'config');
    if (!s.apiKey) throw new ProviderError('anthropic: API key is not configured', 'config');
    this.client = client ?? defaultAnthropicClient(s);
  }

  info(): ProviderInfo {
    return { kind: 'anthropic', model: this.s.model!, network: 'external', paid: true, label: 'Anthropic Claude (сервер)' };
  }

  async generate(req: LlmRequest, signal?: AbortSignal): Promise<LlmResponse> {
    const { system, user } = systemAndUser(req.messages);
    const t = withTimeout(signal, this.s.timeoutMs);
    try {
      const res = await this.client.messages.create({
        model: this.s.model!,
        max_tokens: Math.min(req.maxOutputTokens, this.s.maxOutputTokens),
        system,
        messages: [{ role: 'user', content: user }],
        ...(req.jsonSchema ? { output_config: { format: { type: 'json_schema' as const, schema: req.jsonSchema } } } : {}),
      }, { signal: t.signal, timeout: this.s.timeoutMs });
      if (res.stop_reason === 'refusal') throw new ProviderError('anthropic: the model declined the request', 'refused');
      if (res.stop_reason === 'max_tokens') throw new ProviderError('anthropic: output truncated (max tokens)', 'truncated');
      const text = res.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('');
      if (!text) throw new ProviderError('anthropic: empty content', 'parse');
      return {
        provider: 'anthropic', model: res.model || this.s.model!, text, synthetic: false,
        usage: { inputTokens: res.usage?.input_tokens ?? null, outputTokens: res.usage?.output_tokens ?? null },
      };
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      if (t.signal.aborted || e instanceof Anthropic.APIUserAbortError) throw abortError('anthropic', t.timedOut());
      if (e instanceof Anthropic.APIConnectionTimeoutError) throw new ProviderError('anthropic: timeout', 'timeout');
      if (e instanceof Anthropic.APIConnectionError) throw new ProviderError('anthropic: connection failed', 'network');
      if (e instanceof Anthropic.APIError) throw statusError('anthropic', e.status);
      throw new ProviderError('anthropic: unexpected error', 'http');
    } finally {
      t.done();
    }
  }
}
