import { MockProvider } from '../src/ai/providers/mock';
import type { LlmProvider } from '../src/ai/providers/types';
import { ProviderError } from '../src/ai/providers/types';
import { publicProviderStatus, type ProviderMode, type ServerConfig } from './config';
import { AnthropicAdapter, type AnthropicClientLike } from './providers/anthropic';
import { OllamaAdapter, type FetchLike } from './providers/ollama';
import { OpenAiAdapter, type OpenAiClientLike } from './providers/openai';

/** Injection points for tests (fake SDK clients, simulated Ollama). */
export interface RegistryDeps {
  openaiClient?: OpenAiClientLike;
  anthropicClient?: AnthropicClientLike;
  ollamaFetch?: FetchLike;
}

export type Availability = { available: boolean; reason: string | null; models?: string[] };

/**
 * Provider registry: resolves a mode to an adapter, enforcing the server-side
 * switches (enabled, model, key, owner approval of external / paid providers).
 */
export class ProviderRegistry {
  private cache = new Map<string, LlmProvider>();
  constructor(private readonly cfg: ServerConfig, private readonly deps: RegistryDeps = {}) {}

  /** Why a provider cannot be used right now (null = usable). */
  blockReason(mode: ProviderMode): string | null {
    if (mode === 'disabled') return 'AI выключен';
    const s = this.cfg.providers[mode];
    if (!s.enabled) return 'провайдер выключен в конфигурации сервера';
    if (!s.model) return 'модель не задана';
    if (s.network === 'external' && !this.cfg.externalProvidersEnabled) return 'внешние провайдеры не разрешены владельцем';
    if (s.paid && !this.cfg.paidApiApproved) return 'платный API не одобрен владельцем';
    if ((mode === 'openai' || mode === 'anthropic') && !s.apiKey) return 'ключ API не задан на сервере';
    return null;
  }

  get(mode: ProviderMode): LlmProvider {
    const why = this.blockReason(mode);
    if (why) throw new ProviderError(`${mode}: ${why}`, 'disabled');
    const cached = this.cache.get(mode);
    if (cached) return cached;
    const s = this.cfg.providers[mode as Exclude<ProviderMode, 'disabled'>];
    const p: LlmProvider = mode === 'mock' ? new MockProvider()
      : mode === 'openai' ? new OpenAiAdapter(s, this.deps.openaiClient)
        : mode === 'anthropic' ? new AnthropicAdapter(s, this.deps.anthropicClient)
          : new OllamaAdapter(s, this.deps.ollamaFetch);
    this.cache.set(mode, p);
    return p;
  }

  status() {
    return (['mock', 'openai', 'anthropic', 'ollama'] as const).map((k) => ({
      ...publicProviderStatus(this.cfg.providers[k]), usable: this.blockReason(k) === null, blockReason: this.blockReason(k),
    }));
  }

  /** Health check. Cloud providers are NOT called (that would be a paid request): configuration only. */
  async health(mode: ProviderMode, signal?: AbortSignal): Promise<Availability> {
    const why = this.blockReason(mode);
    if (mode === 'ollama' && this.cfg.providers.ollama.model) {
      const s = this.cfg.providers.ollama;
      const h = await new OllamaAdapter(s, this.deps.ollamaFetch).health(signal);
      return { available: h.available && h.modelInstalled && !why, reason: why ?? h.error, models: h.models.map((m) => m.name) };
    }
    return { available: why === null, reason: why };
  }
}
