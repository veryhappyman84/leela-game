/**
 * Provider-independent LLM interface (Stage D1).
 *
 * The rest of the application talks only to `LlmProvider`. Concrete adapters:
 * mock (default for development and tests, no network), openai, anthropic,
 * ollama (local). Network adapters are disabled unless explicitly enabled by the
 * project owner (see src/ai/policy.ts); API keys never live in the frontend.
 */

export type ProviderKind = 'mock' | 'openai' | 'anthropic' | 'ollama';

export interface LlmMessage {
  role: 'system' | 'user';
  content: string;
}

export interface LlmRequest {
  /** Task prompt id and version tag (see src/ai/prompts). */
  promptId: string;
  promptVersion: string;
  messages: LlmMessage[];
  /** Name of the expected JSON output schema, e.g. leela-intent-evolution-analysis/1.0. */
  outputSchema: string;
  /** JSON Schema of the expected output (for providers that support structured output). */
  jsonSchema?: Record<string, unknown>;
  temperature: number;
  maxOutputTokens: number;
  /** Opaque structured input for providers that do not read prose (the mock). */
  structuredInput?: unknown;
}

export interface LlmUsage {
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface LlmResponse {
  provider: ProviderKind;
  model: string;
  /** Raw text returned by the model (expected to be JSON). */
  text: string;
  usage: LlmUsage;
  /** True only for the mock provider: output is synthetic, not produced by an AI model. */
  synthetic: boolean;
}

export interface ProviderInfo {
  kind: ProviderKind;
  model: string;
  /** none: no I/O; local: this device only (e.g. Ollama on localhost); external: data leaves the device. */
  network: 'none' | 'local' | 'external';
  /** True when the provider may incur costs. */
  paid: boolean;
  label: string;
}

export interface LlmProvider {
  info(): ProviderInfo;
  generate(req: LlmRequest, signal?: AbortSignal): Promise<LlmResponse>;
}

export type ProviderErrorCode =
  | 'disabled' | 'network' | 'http' | 'parse' | 'config' | 'aborted'
  | 'timeout' | 'auth' | 'rate_limited' | 'refused' | 'truncated' | 'limit';

export class ProviderError extends Error {
  constructor(message: string, readonly code: ProviderErrorCode) {
    super(message);
  }
}
