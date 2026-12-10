// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import { OpenAiAdapter, type OpenAiClientLike } from '../../server/providers/openai';
import { AnthropicAdapter, type AnthropicClientLike } from '../../server/providers/anthropic';
import { OllamaAdapter, type FetchLike } from '../../server/providers/ollama';
import type { LlmRequest } from '../../src/ai/providers/types';
import { openConfig } from './helpers';

const req: LlmRequest = {
  promptId: 'journey-checkpoint', promptVersion: 'v', outputSchema: 'leela-checkpoint/1.0', temperature: 0.2, maxOutputTokens: 99_999,
  messages: [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'USER' }],
  jsonSchema: { type: 'object', properties: {}, additionalProperties: false },
};
const cfg = openConfig();

function openaiClient(impl: (body: unknown, opts?: { signal?: AbortSignal }) => Promise<unknown>) {
  const create = vi.fn(impl);
  return { client: { chat: { completions: { create } } } as unknown as OpenAiClientLike, create };
}
const completion = (content: string | null, extra: Record<string, unknown> = {}) => ({
  model: 'test-openai-model', choices: [{ message: { content, refusal: null }, finish_reason: 'stop', ...extra }],
  usage: { prompt_tokens: 120, completion_tokens: 30 },
});

describe('D10 OpenAI SDK adapter (simulated)', () => {
  it('sends model from config, system+user, json_schema, capped tokens; maps usage', async () => {
    const { client, create } = openaiClient(async () => completion('{"a":1}'));
    const r = await new OpenAiAdapter(cfg.providers.openai, client).generate(req);
    const body = create.mock.calls[0][0] as Record<string, any>;
    expect(body.model).toBe('test-openai-model');
    expect(body.messages).toEqual([{ role: 'system', content: 'SYS' }, { role: 'user', content: 'USER' }]);
    expect(body.response_format.type).toBe('json_schema');
    expect(body.max_completion_tokens).toBe(cfg.providers.openai.maxOutputTokens);
    expect(r).toMatchObject({ provider: 'openai', text: '{"a":1}', synthetic: false, usage: { inputTokens: 120, outputTokens: 30 } });
  });

  it('refusal, truncation and empty content are errors, not answers', async () => {
    const mk = (c: unknown) => new OpenAiAdapter(cfg.providers.openai, openaiClient(async () => c).client);
    await expect(mk({ ...completion(null), choices: [{ message: { content: null, refusal: 'no' }, finish_reason: 'stop' }] }).generate(req)).rejects.toMatchObject({ code: 'refused' });
    await expect(mk(completion('{"a"', { finish_reason: 'length' })).generate(req)).rejects.toMatchObject({ code: 'truncated' });
    await expect(mk(completion('')).generate(req)).rejects.toMatchObject({ code: 'parse' });
  });

  it('SDK errors become safe codes without provider bodies', async () => {
    const err = (status: number) => OpenAI.APIError.generate(status, { error: { message: 'secret detail' } }, 'secret detail', new Headers());
    for (const [status, code] of [[401, 'auth'], [429, 'rate_limited'], [500, 'http']] as const) {
      const a = new OpenAiAdapter(cfg.providers.openai, openaiClient(async () => { throw err(status); }).client);
      const e = await a.generate(req).catch((x) => x);
      expect(e.code).toBe(code);
      expect(e.message).not.toContain('secret detail');
    }
  });

  it('cancellation and timeout', async () => {
    const hang = openaiClient((_b, o) => new Promise((_r, rej) => o?.signal?.addEventListener('abort', () => rej(new OpenAI.APIUserAbortError()))));
    const c = new AbortController();
    const p = new OpenAiAdapter(cfg.providers.openai, hang.client).generate(req, c.signal);
    c.abort();
    await expect(p).rejects.toMatchObject({ code: 'aborted' });
    const fast = { ...cfg.providers.openai, timeoutMs: 20 };
    await expect(new OpenAiAdapter(fast, hang.client).generate(req)).rejects.toMatchObject({ code: 'timeout' });
  });

  it('refuses to construct without model or key', () => {
    expect(() => new OpenAiAdapter({ ...cfg.providers.openai, apiKey: null })).toThrow(/key/);
    expect(() => new OpenAiAdapter({ ...cfg.providers.openai, model: null })).toThrow(/model/);
  });
});

function anthropicClient(impl: (body: unknown, opts?: { signal?: AbortSignal }) => Promise<unknown>) {
  const create = vi.fn(impl);
  return { client: { messages: { create } } as unknown as AnthropicClientLike, create };
}
const message = (text: string, stop = 'end_turn') => ({
  model: 'test-anthropic-model', stop_reason: stop, content: [{ type: 'text', text }], usage: { input_tokens: 200, output_tokens: 40 },
});

describe('D10 Anthropic SDK adapter (simulated)', () => {
  it('sends system separately, output_config json_schema, no sampling params; maps usage', async () => {
    const { client, create } = anthropicClient(async () => message('{"b":2}'));
    const r = await new AnthropicAdapter(cfg.providers.anthropic, client).generate(req);
    const body = create.mock.calls[0][0] as Record<string, any>;
    expect(body.model).toBe('test-anthropic-model');
    expect(body.system).toBe('SYS');
    expect(body.messages).toEqual([{ role: 'user', content: 'USER' }]);
    expect(body.output_config).toEqual({ format: { type: 'json_schema', schema: req.jsonSchema } });
    expect(body).not.toHaveProperty('temperature');
    expect(body.max_tokens).toBe(cfg.providers.anthropic.maxOutputTokens);
    expect(r).toMatchObject({ provider: 'anthropic', text: '{"b":2}', usage: { inputTokens: 200, outputTokens: 40 } });
  });

  it('refusal stop reason and max_tokens are errors', async () => {
    const mk = (m: unknown) => new AnthropicAdapter(cfg.providers.anthropic, anthropicClient(async () => m).client);
    await expect(mk(message('', 'refusal')).generate(req)).rejects.toMatchObject({ code: 'refused' });
    await expect(mk(message('{"b"', 'max_tokens')).generate(req)).rejects.toMatchObject({ code: 'truncated' });
  });

  it('SDK errors become safe codes; cancellation', async () => {
    const e = await new AnthropicAdapter(cfg.providers.anthropic, anthropicClient(async () => {
      throw Anthropic.APIError.generate(429, { error: { message: 'detail' } }, 'detail', new Headers());
    }).client).generate(req).catch((x) => x);
    expect(e.code).toBe('rate_limited');
    const hang = anthropicClient((_b, o) => new Promise((_r, rej) => o?.signal?.addEventListener('abort', () => rej(new Anthropic.APIUserAbortError()))));
    const c = new AbortController();
    const p = new AnthropicAdapter(cfg.providers.anthropic, hang.client).generate(req, c.signal);
    c.abort();
    await expect(p).rejects.toMatchObject({ code: 'aborted' });
  });
});

/** Simulated Ollama server. */
function fakeOllama(opts: { down?: boolean; models?: string[]; chat?: (body: any) => { status?: number; json: unknown }; hang?: boolean } = {}) {
  const calls: { url: string; body: any }[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
    if (opts.down) throw new TypeError('fetch failed');
    if (opts.hang) return new Promise((_r, rej) => init?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))));
    if (url.endsWith('/api/tags')) return { ok: true, status: 200, json: async () => ({ models: (opts.models ?? ['test-local-model:latest']).map((name) => ({ name, size: 1 })) }) };
    const r = opts.chat?.(JSON.parse(init!.body!)) ?? { json: { model: 'test-local-model', message: { content: '{"c":3}' }, done_reason: 'stop', prompt_eval_count: 50, eval_count: 10 } };
    return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, json: async () => r.json };
  };
  return { f, calls };
}

describe('D10 Ollama adapter (simulated local server)', () => {
  it('health: availability and installed models', async () => {
    const h = await new OllamaAdapter(cfg.providers.ollama, fakeOllama().f).health();
    expect(h).toMatchObject({ available: true, modelInstalled: true });
    const missing = await new OllamaAdapter(cfg.providers.ollama, fakeOllama({ models: ['other'] }).f).health();
    expect(missing).toMatchObject({ available: true, modelInstalled: false });
    const down = await new OllamaAdapter(cfg.providers.ollama, fakeOllama({ down: true }).f).health();
    expect(down.available).toBe(false);
  });

  it('generate: JSON Schema format, context and output limits, usage', async () => {
    const o = fakeOllama();
    const r = await new OllamaAdapter(cfg.providers.ollama, o.f).generate(req);
    const body = o.calls[0].body;
    expect(o.calls[0].url).toBe('http://127.0.0.1:11434/api/chat');
    expect(body).toMatchObject({ model: 'test-local-model', stream: false, format: req.jsonSchema });
    expect(body.options.num_ctx).toBe(cfg.providers.ollama.maxInputTokens);
    expect(body.options.num_predict).toBe(cfg.providers.ollama.maxOutputTokens);
    expect(r).toMatchObject({ provider: 'ollama', text: '{"c":3}', usage: { inputTokens: 50, outputTokens: 10 } });
  });

  it('errors: not installed, unreachable, truncated, cancelled, timeout', async () => {
    const mk = (o: Parameters<typeof fakeOllama>[0], s = cfg.providers.ollama) => new OllamaAdapter(s, fakeOllama(o).f);
    await expect(mk({ chat: () => ({ status: 404, json: {} }) }).generate(req)).rejects.toMatchObject({ code: 'config' });
    await expect(mk({ down: true }).generate(req)).rejects.toMatchObject({ code: 'network' });
    await expect(mk({ chat: () => ({ json: { message: { content: '{' }, done_reason: 'length' } }) }).generate(req)).rejects.toMatchObject({ code: 'truncated' });
    const c = new AbortController();
    const p = mk({ hang: true }).generate(req, c.signal);
    c.abort();
    await expect(p).rejects.toMatchObject({ code: 'aborted' });
    await expect(mk({ hang: true }, { ...cfg.providers.ollama, timeoutMs: 20 }).generate(req)).rejects.toMatchObject({ code: 'timeout' });
  });

  it('refuses non-loopback endpoints', () => {
    expect(() => new OllamaAdapter({ ...cfg.providers.ollama, endpoint: 'http://10.0.0.5:11434' })).toThrow();
  });
});
