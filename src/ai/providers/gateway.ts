import type { LlmProvider, LlmRequest, LlmResponse, ProviderInfo, ProviderKind } from './types';
import { ProviderError } from './types';
import { aiContextHash, type AiContext } from '../contextBuilder';
import type { ReportAudience } from '../../domain/model';

/**
 * Client side of the AI gateway (server/). The app never holds provider SDKs or
 * API keys: it sends the (pseudonymised, possibly redacted) context to the local
 * gateway, which renders the versioned prompt, calls the provider and validates.
 * The gateway token is entered by the facilitator at runtime, not built into the bundle.
 */

export interface GatewayProviderOptions {
  baseUrl: string;
  token: string;
  target: Exclude<ProviderKind, 'mock'> | 'mock';
  model: string;
  network: ProviderInfo['network'];
  paid: boolean;
  participantId: string;
  audience: ReportAudience;
  consentId?: string;
  fetchImpl?: typeof fetch;
}

export class GatewayProvider implements LlmProvider {
  constructor(private readonly o: GatewayProviderOptions) {}

  info(): ProviderInfo {
    return { kind: this.o.target, model: this.o.model, network: this.o.network, paid: this.o.paid, label: `${this.o.target} через локальный сервер` };
  }

  async generate(req: LlmRequest, signal?: AbortSignal): Promise<LlmResponse> {
    const input = req.structuredInput as { task: string; aiContext: AiContext; cell?: number; review?: unknown } | undefined;
    if (!input?.aiContext) throw new ProviderError('gateway: structured input missing', 'config');
    const f = this.o.fetchImpl ?? fetch;
    let res: Response;
    try {
      res = await f(`${this.o.baseUrl.replace(/\/+$/, '')}/v1/interpret`, {
        method: 'POST',
        signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.o.token}` },
        body: JSON.stringify({
          provider: this.o.target, task: input.task, audience: this.o.audience, participantId: this.o.participantId,
          consentId: this.o.consentId, contextHash: aiContextHash(input.aiContext), context: input.aiContext,
          ...(input.cell ? { cell: input.cell } : {}), ...(input.review !== undefined ? { review: input.review } : {}),
        }),
      });
    } catch {
      if (signal?.aborted) throw new ProviderError('gateway: request cancelled', 'aborted');
      throw new ProviderError('gateway: local server is not reachable (offline fallback: Mock / local report)', 'network');
    }
    const body = (await res.json().catch(() => null)) as { text?: string; usage?: { inputTokens: number | null; outputTokens: number | null }; meta?: { model?: string; synthetic?: boolean }; error?: { code?: string; message?: string } } | null;
    if (!res.ok || !body || typeof body.text !== 'string') {
      const code = body?.error?.code;
      throw new ProviderError(`gateway: ${body?.error?.message ?? `HTTP ${res.status}`}`, res.status === 403 ? 'disabled' : res.status === 504 ? 'timeout' : res.status === 429 ? 'rate_limited' : code === 'refused' ? 'refused' : 'http');
    }
    return {
      provider: this.o.target, model: body.meta?.model ?? this.o.model, text: body.text, synthetic: body.meta?.synthetic ?? false,
      usage: { inputTokens: body.usage?.inputTokens ?? null, outputTokens: body.usage?.outputTokens ?? null },
    };
  }
}
