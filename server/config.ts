import { DEFAULT_ENDPOINTS, validateEndpoint, type ServerProviderKind } from './endpoints';

/**
 * Server configuration, read ONLY from environment variables.
 * Defaults: only the Mock provider is enabled; cloud providers are off; no model
 * id is hard-coded — a provider without LEELA_<P>_MODEL cannot be enabled.
 * API keys stay in this process; `publicConfig` never exposes them.
 */

export type ProviderMode = 'mock' | ServerProviderKind | 'disabled';
export const PROVIDER_MODES: readonly ProviderMode[] = ['mock', 'openai', 'anthropic', 'ollama', 'disabled'];

export interface ProviderSettings {
  kind: 'mock' | ServerProviderKind;
  enabled: boolean;
  model: string | null;
  timeoutMs: number;
  maxInputTokens: number;
  maxOutputTokens: number;
  /** Refuse a request whose estimated cost exceeds this (USD). */
  costLimitUsd: number;
  /** Operator-supplied prices per 1M tokens (USD); null = unknown, cost not estimated. */
  pricing: { inputPerMTok: number; outputPerMTok: number } | null;
  endpoint: string | null;
  paid: boolean;
  network: 'none' | 'local' | 'external';
  /** Present but secret; never serialised. */
  apiKey: string | null;
}

export interface ServerConfig {
  host: string;
  port: number;
  defaultMode: ProviderMode;
  /** Bearer token the app must send; null → every /v1 request is refused. */
  gatewayToken: string | null;
  maxBodyBytes: number;
  /** D11.2: where consents persist ('memory' = not persisted) and how long they stay valid. */
  consents: { path: string; ttlHours: number };
  rateLimit: { capacity: number; refillPerMinute: number };
  providers: Record<'mock' | ServerProviderKind, ProviderSettings>;
  /** Owner switches (mirror AiPolicy): external providers and paid APIs. */
  externalProvidersEnabled: boolean;
  paidApiApproved: boolean;
  /**
   * D11.4: second-model semantic review of every answer. Only free providers
   * (local Ollama, or Mock for tests) — never a paid API. `validated` is the
   * owner's decision after the benchmark; until then results are "not verified".
   */
  semanticReviewer: { provider: 'none' | 'mock' | 'ollama'; validated: boolean };
}

type Env = Record<string, string | undefined>;

const bool = (v: string | undefined) => v === '1' || v === 'true';
const int = (v: string | undefined, d: number) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : d; };
const num = (v: string | undefined) => { const n = Number(v); return v !== undefined && v !== '' && Number.isFinite(n) && n >= 0 ? n : null; };

function provider(env: Env, kind: ServerProviderKind, keyVar: string | null): ProviderSettings {
  const P = `LEELA_${kind.toUpperCase()}_`;
  const model = env[`${P}MODEL`]?.trim() || null;
  const inP = num(env[`${P}PRICE_INPUT_PER_MTOK`]);
  const outP = num(env[`${P}PRICE_OUTPUT_PER_MTOK`]);
  const endpoint = validateEndpoint(kind, env[`${P}ENDPOINT`]?.trim() || DEFAULT_ENDPOINTS[kind]);
  return {
    kind,
    enabled: bool(env[`${P}ENABLED`]) && model !== null,
    model,
    timeoutMs: int(env[`${P}TIMEOUT_MS`], kind === 'ollama' ? 120_000 : 60_000),
    maxInputTokens: int(env[`${P}MAX_INPUT_TOKENS`], 32_000),
    maxOutputTokens: int(env[`${P}MAX_OUTPUT_TOKENS`], 4_000),
    costLimitUsd: num(env[`${P}COST_LIMIT_USD`]) ?? 0.5,
    pricing: inP !== null && outP !== null ? { inputPerMTok: inP, outputPerMTok: outP } : null,
    endpoint,
    paid: kind !== 'ollama',
    network: kind === 'ollama' ? 'local' : 'external',
    apiKey: keyVar ? env[keyVar]?.trim() || null : null,
  };
}

export function loadServerConfig(env: Env = process.env): ServerConfig {
  const mode = (env.LEELA_DEFAULT_PROVIDER ?? 'mock') as ProviderMode;
  return {
    host: '127.0.0.1',
    port: int(env.LEELA_SERVER_PORT, 8787),
    defaultMode: PROVIDER_MODES.includes(mode) ? mode : 'mock',
    gatewayToken: env.LEELA_GATEWAY_TOKEN?.trim() || null,
    maxBodyBytes: int(env.LEELA_MAX_BODY_BYTES, 512 * 1024),
    consents: { path: env.LEELA_CONSENT_DB?.trim() || '.leela-data/consents.sqlite', ttlHours: int(env.LEELA_CONSENT_TTL_HOURS, 24) },
    rateLimit: { capacity: int(env.LEELA_RATE_LIMIT_BURST, 10), refillPerMinute: int(env.LEELA_RATE_LIMIT_PER_MINUTE, 10) },
    externalProvidersEnabled: bool(env.LEELA_EXTERNAL_PROVIDERS_ENABLED),
    paidApiApproved: bool(env.LEELA_PAID_API_APPROVED),
    semanticReviewer: {
      provider: (['mock', 'ollama'] as const).find((k) => k === env.LEELA_SEMANTIC_REVIEWER?.trim()) ?? 'none',
      validated: bool(env.LEELA_SEMANTIC_REVIEWER_VALIDATED),
    },
    providers: {
      mock: {
        kind: 'mock', enabled: !bool(env.LEELA_MOCK_DISABLED), model: 'mock-llm/1.0', timeoutMs: 5_000,
        maxInputTokens: 200_000, maxOutputTokens: 16_000, costLimitUsd: 0, pricing: { inputPerMTok: 0, outputPerMTok: 0 },
        endpoint: null, paid: false, network: 'none', apiKey: null,
      },
      openai: provider(env, 'openai', 'OPENAI_API_KEY'),
      anthropic: provider(env, 'anthropic', 'ANTHROPIC_API_KEY'),
      ollama: provider(env, 'ollama', null),
    },
  };
}

/** Safe view for /health and logs: no keys, only whether a key is configured. */
export function publicProviderStatus(s: ProviderSettings) {
  return {
    kind: s.kind, enabled: s.enabled, model: s.model, timeoutMs: s.timeoutMs,
    maxInputTokens: s.maxInputTokens, maxOutputTokens: s.maxOutputTokens, costLimitUsd: s.costLimitUsd,
    pricingConfigured: s.pricing !== null, endpoint: s.endpoint, paid: s.paid, network: s.network,
    apiKeyConfigured: s.apiKey !== null,
  };
}
