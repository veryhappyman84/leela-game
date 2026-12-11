// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { loadServerConfig } from '../../server/config';
import { pilotPreflight } from '../../server/pilotPreflight';

const ready = {
  LEELA_EXTERNAL_PROVIDERS_ENABLED: 'true', LEELA_PAID_API_APPROVED: 'true', LEELA_ANTHROPIC_ENABLED: 'true', LEELA_ANTHROPIC_MODEL: 'configured-model',
  ANTHROPIC_API_KEY: 'test-key-not-real', LEELA_ANTHROPIC_PRICE_INPUT_PER_MTOK: '1', LEELA_ANTHROPIC_PRICE_OUTPUT_PER_MTOK: '2',
  LEELA_PILOT_BUDGET_USD: '5', LEELA_PILOT_SYNTHETIC_ONLY: 'true', LEELA_GATEWAY_TOKEN: 'x'.repeat(32),
  LEELA_ALLOWED_ORIGINS: 'http://localhost:4173', LEELA_CONSENT_DB: '.leela-data/c.sqlite',
};

describe('D11.7 cloud pilot preflight (no network)', () => {
  it('default configuration is NOT ready: owner switches, provider, key, prices, budget all missing', () => {
    const r = pilotPreflight(loadServerConfig({}), 'anthropic', {});
    expect(r.ready).toBe(false);
    const failed = r.items.filter((i) => !i.ok && i.level === 'required').map((i) => i.id);
    expect(failed).toEqual(expect.arrayContaining(['owner_external', 'owner_paid', 'provider_enabled', 'api_key', 'pricing', 'pilot_budget', 'synthetic_only', 'gateway_token', 'origins']));
  });

  it('all required items met → ready (still needs the owner\'s written permission); recommendations reported', () => {
    const r = pilotPreflight(loadServerConfig(ready), 'anthropic', ready);
    expect(r.ready).toBe(true);
    expect(r.items.filter((i) => !i.ok).map((i) => i.id)).toEqual(['semantic_reviewer', 'semantic_validated']);
    expect(JSON.stringify(r)).not.toContain('test-key-not-real');
  });

  it.each([
    ['LEELA_CONSENT_DB', 'memory', 'consent_persistent'],
    ['LEELA_ALLOWED_ORIGINS', '*', 'origins'],
    ['LEELA_ALLOWED_ORIGINS', 'https://example.com', 'origins'],
    ['LEELA_PILOT_SYNTHETIC_ONLY', 'false', 'synthetic_only'],
    ['LEELA_PILOT_BUDGET_USD', '500', 'pilot_budget'],
    ['LEELA_ANTHROPIC_COST_LIMIT_USD', '5', 'cost_limit'],
    ['LEELA_CONSENT_TTL_HOURS', '720', 'consent_ttl'],
  ])('%s=%s → %s fails', (k, v, id) => {
    const env = { ...ready, [k]: v };
    const r = pilotPreflight(loadServerConfig(env), 'anthropic', env);
    expect(r.ready).toBe(false);
    expect(r.items.find((i) => i.id === id)?.ok).toBe(false);
  });
});
