import type { ServerConfig } from './config';

/**
 * Stage D11.7: cloud pilot preflight. Pure check of the configuration — it makes
 * NO network request and calls no provider. A pilot may start only when every
 * "required" item passes AND the owner has given separate written permission
 * (outside the code). Default configuration: not ready (by design).
 */

export type CheckLevel = 'required' | 'recommended';
export interface PreflightItem { id: string; level: CheckLevel; ok: boolean; message: string }
export interface Preflight { ready: boolean; provider: string; items: PreflightItem[] }

type Env = Record<string, string | undefined>;

export function pilotPreflight(cfg: ServerConfig, provider: 'openai' | 'anthropic', env: Env): Preflight {
  const s = cfg.providers[provider];
  const items: PreflightItem[] = [];
  const add = (id: string, level: CheckLevel, ok: boolean, message: string) => items.push({ id, level, ok, message });
  const budget = Number(env.LEELA_PILOT_BUDGET_USD);
  const origins = (env.LEELA_ALLOWED_ORIGINS ?? '').split(',').map((x) => x.trim()).filter(Boolean);

  add('owner_external', 'required', cfg.externalProvidersEnabled, 'Владелец включил внешние провайдеры (LEELA_EXTERNAL_PROVIDERS_ENABLED)');
  add('owner_paid', 'required', cfg.paidApiApproved, 'Владелец одобрил платный API (LEELA_PAID_API_APPROVED)');
  add('provider_enabled', 'required', s.enabled, `Провайдер ${provider} включён и модель задана`);
  add('api_key', 'required', s.apiKey !== null, 'Ключ задан в окружении сервера (значение не проверяется и не выводится)');
  add('pricing', 'required', s.pricing !== null, 'Цены за 1 млн токенов заданы (иначе стоимость не ограничить)');
  add('cost_limit', 'required', s.costLimitUsd > 0 && s.costLimitUsd <= 1, `Лимит стоимости одного запроса ≤ 1 USD (сейчас ${s.costLimitUsd})`);
  add('pilot_budget', 'required', Number.isFinite(budget) && budget > 0 && budget <= 20, 'Общий бюджет пилота задан и ≤ 20 USD (LEELA_PILOT_BUDGET_USD)');
  add('synthetic_only', 'required', env.LEELA_PILOT_SYNTHETIC_ONLY === 'true', 'Первый пилот — только синтетические данные (LEELA_PILOT_SYNTHETIC_ONLY=true)');
  add('gateway_token', 'required', (cfg.gatewayToken?.length ?? 0) >= 24, 'Токен шлюза задан, не короче 24 символов');
  add('loopback', 'required', cfg.host === '127.0.0.1', 'Сервер слушает только 127.0.0.1 (без публичного развёртывания)');
  add('origins', 'required', origins.length > 0 && origins.every((o) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(o)), 'CORS: только локальные адреса приложения, без «*»');
  add('consent_persistent', 'required', cfg.consents.path !== 'memory', 'Согласия хранятся постоянно (SQLite), не в памяти');
  add('consent_ttl', 'required', cfg.consents.ttlHours <= 72, `Срок согласия ≤ 72 ч (сейчас ${cfg.consents.ttlHours})`);
  add('output_limit', 'recommended', s.maxOutputTokens <= 4000, `Лимит ответа ≤ 4000 токенов (сейчас ${s.maxOutputTokens})`);
  add('rate_limit', 'recommended', cfg.rateLimit.refillPerMinute <= 10, `Не больше 10 запросов в минуту (сейчас ${cfg.rateLimit.refillPerMinute})`);
  add('semantic_reviewer', 'recommended', cfg.semanticReviewer.provider === 'ollama', 'Вторая (локальная) модель проверяет смысл ответов');
  add('semantic_validated', 'recommended', cfg.semanticReviewer.validated, 'Смысловая проверка подтверждена владельцем по бенчмарку');
  const ready = items.filter((i) => i.level === 'required').every((i) => i.ok);
  return { ready, provider, items };
}
