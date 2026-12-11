import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { content, boardRules } from '../src/content';
import { aiContextHash, type AiContext } from '../src/ai/contextBuilder';
import { kbQuery } from '../src/ai/orchestrator';
import { renderPrompt } from '../src/ai/prompts/render';
import { ProviderError, type ProviderErrorCode } from '../src/ai/providers/types';
import { TASK_IDS, type TaskId } from '../src/ai/schemas/outputs';
import { detectPromptInjection } from '../src/ai/safety';
import { validateOutput } from '../src/ai/validateOutput';
import { CompositeSemanticValidator, ConceptSemanticValidator, LlmSemanticReviewer } from '../src/ai/semantic';
import type { SemanticSafetyValidator, SemanticVerdict } from '../src/ai/safety';
import { kbSourceNames } from '../src/kb';
import { retrieveKb } from '../src/kb/retrieve';
import { PROVIDER_MODES, type ProviderMode, type ServerConfig } from './config';
import { MemoryConsentStore, type ConsentStorage } from './consent';
import { safeLogger, type Logger } from './log';
import { RateLimiter } from './rateLimit';
import { ProviderRegistry, type RegistryDeps } from './registry';
import { estimateCostUsd, estimateTokens, UsageTracker } from './usage';

/**
 * AI gateway: the only place where provider SDKs and API keys live.
 * Transport-independent `handle()` (tested directly) + node:http wrapper in main.ts.
 */

export interface GatewayRequest {
  method: string;
  path: string;
  headers: Record<string, string | undefined>;
  body: string;
  clientKey?: string;
  signal?: AbortSignal;
}
export interface GatewayResponse { status: number; body: unknown }

const Mode = z.enum(PROVIDER_MODES as unknown as [ProviderMode, ...ProviderMode[]]);
const Audience = z.enum(['participant', 'facilitator']);
const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Id = z.string().min(1).max(100);

const ConsentBody = z.strictObject({ participantId: Id, provider: Mode, audience: Audience, contextHash: Hash });
const InterpretBody = z.strictObject({
  provider: Mode,
  task: z.enum(TASK_IDS as unknown as [TaskId, ...TaskId[]]),
  audience: Audience,
  participantId: Id,
  consentId: z.string().max(100).optional(),
  contextHash: Hash,
  context: z.looseObject({ schema: z.literal('leela-ai-context'), version: z.literal('1.1'), audience: Audience }),
  cell: z.number().int().min(1).max(72).optional(),
  review: z.unknown().optional(),
});

const ERROR_STATUS: Record<ProviderErrorCode, number> = {
  disabled: 403, config: 503, network: 502, http: 502, parse: 502, aborted: 499, timeout: 504,
  auth: 502, rate_limited: 503, refused: 422, truncated: 502, limit: 413,
};

const fail = (status: number, code: string, message: string): GatewayResponse => ({ status, body: { error: { code, message } } });

function tokenOk(header: string | undefined, token: string | null): boolean {
  if (!token || !header?.startsWith('Bearer ')) return false;
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface GatewayOptions extends RegistryDeps {
  log?: Logger;
  consents?: ConsentStorage;
  now?: () => number;
}

export function createGateway(cfg: ServerConfig, opts: GatewayOptions = {}) {
  const registry = new ProviderRegistry(cfg, opts);
  const consents = opts.consents ?? new MemoryConsentStore({ ttlHours: cfg.consents.ttlHours });
  const concept = new ConceptSemanticValidator();
  /** Concept heuristic always; plus the configured free second-model reviewer when it is usable. */
  const semanticValidator = (kbIds: string[]): SemanticSafetyValidator => {
    const r = cfg.semanticReviewer;
    if (r.provider === 'none' || registry.blockReason(r.provider)) return concept;
    return new CompositeSemanticValidator([concept, new LlmSemanticReviewer(registry.get(r.provider), { validated: r.validated, kbIds })]);
  };
  const usage = new UsageTracker();
  const limiter = new RateLimiter(cfg.rateLimit.capacity, cfg.rateLimit.refillPerMinute, opts.now);
  const log = opts.log ?? safeLogger();
  const deps = { content, rules: boardRules };

  async function handle(req: GatewayRequest): Promise<GatewayResponse> {
    const started = Date.now();
    const res = await route(req).catch((e: unknown) => {
      if (e instanceof ProviderError) return fail(ERROR_STATUS[e.code], e.code, e.message);
      return fail(500, 'internal_error', 'Внутренняя ошибка сервера');
    });
    const err = (res.body as { error?: { code?: string } }).error;
    log({ event: 'request', route: `${req.method} ${req.path.split('?')[0]}`, status: res.status, code: err?.code, ms: Date.now() - started });
    return res;
  }

  async function route(req: GatewayRequest): Promise<GatewayResponse> {
    const path = req.path.split('?')[0];
    if (req.method === 'GET' && path === '/health') {
      return { status: 200, body: { ok: true, defaultMode: cfg.defaultMode, providers: registry.status() } };
    }
    if (!path.startsWith('/v1/')) return fail(404, 'not_found', 'Не найдено');
    if (!tokenOk(req.headers.authorization, cfg.gatewayToken)) return fail(401, 'unauthorized', 'Требуется авторизация');
    if (!limiter.take(req.clientKey ?? 'default')) return fail(429, 'rate_limited', 'Слишком много запросов, повторите позже');
    if (Buffer.byteLength(req.body) > cfg.maxBodyBytes) return fail(413, 'too_large', 'Запрос слишком большой');

    const hm = /^\/v1\/providers\/([a-z]+)\/health$/.exec(path);
    if (req.method === 'GET' && hm) {
      const mode = Mode.safeParse(hm[1]);
      if (!mode.success) return fail(400, 'bad_provider', 'Неизвестный провайдер');
      return { status: 200, body: await registry.health(mode.data, req.signal) };
    }
    if (req.method === 'GET' && path === '/v1/usage') return { status: 200, body: usage.snapshot() };

    let json: unknown;
    if (req.method === 'POST') {
      try { json = JSON.parse(req.body || '{}'); } catch { return fail(400, 'bad_json', 'Тело запроса не является JSON'); }
    }
    if (req.method === 'POST' && path === '/v1/consents') {
      const b = ConsentBody.safeParse(json);
      if (!b.success) return fail(400, 'bad_request', 'Неверный формат согласия');
      const r = consents.grant(b.data);
      log({ event: 'consent_granted', provider: b.data.provider });
      return { status: 201, body: { consentId: r.id, grantedAt: r.grantedAt, expiresAt: r.expiresAt } };
    }
    const cm = /^\/v1\/consents\/([A-Za-z0-9-]{1,100})(\/revoke)?$/.exec(path);
    if (cm && req.method === 'POST' && cm[2]) {
      const r = consents.revoke(cm[1]);
      if (!r) return fail(404, 'consent_not_found', 'Согласие не найдено');
      log({ event: 'consent_revoked' });
      return { status: 200, body: { consentId: r.id, revokedAt: r.revokedAt } };
    }
    if (cm && req.method === 'GET' && !cm[2]) {
      const r = consents.get(cm[1]);
      if (!r) return fail(404, 'consent_not_found', 'Согласие не найдено');
      return { status: 200, body: { consent: r, audit: consents.audit(r.id) } };
    }
    if (req.method === 'POST' && path === '/v1/interpret') return interpret(json, req.signal);
    return fail(404, 'not_found', 'Не найдено');
  }

  async function interpret(json: unknown, signal?: AbortSignal): Promise<GatewayResponse> {
    const parsed = InterpretBody.safeParse(json);
    if (!parsed.success) return fail(400, 'bad_request', 'Неверный формат запроса');
    const b = parsed.data;
    const ctx = b.context as unknown as AiContext;
    if (ctx.audience !== b.audience) return fail(400, 'audience_mismatch', 'Адресат контекста не совпадает с запросом');
    if (aiContextHash(ctx) !== b.contextHash) return fail(400, 'context_hash_mismatch', 'Хеш контекста не совпадает');

    const provider = registry.get(b.provider);
    const s = cfg.providers[b.provider as Exclude<ProviderMode, 'disabled'>];
    if (s.network === 'external') {
      const why = consents.check(b.consentId, { participantId: b.participantId, provider: b.provider, audience: b.audience, contextHash: b.contextHash });
      if (why) return fail(403, why, 'Нет действующего согласия на отправку этого контекста этому провайдеру');
      if (!ctx.consent?.externalLLMAllowed) return fail(403, 'no_participant_consent', 'Участник не дал согласия на внешний AI');
      if (ctx.participant?.alias !== 'Участник') return fail(400, 'not_pseudonymized', 'Контекст не псевдонимизирован');
    }

    const hits = retrieveKb(kbQuery(ctx, deps, b.cell));
    const rendered = renderPrompt({ task: b.task, aiContext: ctx, kbHits: hits, extra: b.cell ? { cell: b.cell } : b.review !== undefined ? { review: b.review } : undefined });
    const inputTokens = estimateTokens(rendered.request.messages.map((m) => m.content).join('\n'));
    if (inputTokens > s.maxInputTokens) return fail(413, 'input_too_large', 'Контекст превышает лимит входных токенов провайдера');
    const maxOut = Math.min(rendered.request.maxOutputTokens, s.maxOutputTokens);
    rendered.request.maxOutputTokens = maxOut;
    const est = estimateCostUsd(s, inputTokens, maxOut);
    if (s.paid && est === null) return fail(503, 'pricing_not_configured', 'Цены провайдера не заданы: стоимость нельзя оценить');
    if (est !== null && est > s.costLimitUsd) return fail(402, 'cost_limit', 'Оценка стоимости превышает лимит');

    const started = Date.now();
    const out = await provider.generate(rendered.request, signal);
    const cost = estimateCostUsd(s, out.usage.inputTokens ?? inputTokens, out.usage.outputTokens ?? 0);
    usage.record(b.provider, out.usage.inputTokens, out.usage.outputTokens, cost);
    log({ event: 'generate', provider: b.provider, task: b.task, ms: Date.now() - started, inputTokens: out.usage.inputTokens, outputTokens: out.usage.outputTokens });

    const v = validateOutput(b.task, out.text, ctx, { allowedKbIds: rendered.kbIds, sourceNames: kbSourceNames() });
    let semantic: SemanticVerdict = { status: 'not_verified', verified: false, violations: [], checker: 'skipped-invalid' };
    if (v.ok && b.task !== 'quality-safety-validation') {
      semantic = await semanticValidator(rendered.kbIds).check({ task: b.task, output: v.value, context: ctx, signal });
      log({ event: 'semantic', provider: b.provider, task: b.task, code: semantic.status });
    }
    const ok = v.ok && semantic.status !== 'failed';
    return {
      status: 200,
      body: {
        status: ok ? 'ok' : 'invalid',
        semantic,
        text: out.text,
        issues: v.issues,
        usage: { inputTokens: out.usage.inputTokens, outputTokens: out.usage.outputTokens, estimatedCostUsd: cost },
        meta: { provider: b.provider, model: out.model, synthetic: out.synthetic, promptVersion: rendered.promptVersion, requestHash: rendered.requestHash, kbIds: rendered.kbIds,
          injectionSuspected: detectPromptInjection(ctx).map((f) => f.path), semanticVerified: semantic.verified && semantic.status === 'passed' },
      },
    };
  }

  return { handle, registry, consents, usage };
}
