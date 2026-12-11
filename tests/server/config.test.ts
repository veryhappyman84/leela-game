// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { loadServerConfig, publicProviderStatus } from '../../server/config';
import { validateEndpoint, EndpointError } from '../../server/endpoints';
import { ProviderRegistry } from '../../server/registry';

describe('D10 server configuration', () => {
  it('starts without any API keys: only Mock is usable, cloud providers off', () => {
    const cfg = loadServerConfig({});
    const r = new ProviderRegistry(cfg);
    const usable = r.status().filter((p) => p.usable).map((p) => p.kind);
    expect(usable).toEqual(['mock']);
    expect(cfg.defaultMode).toBe('mock');
    expect(cfg.gatewayToken).toBeNull();
    expect(() => r.get('openai')).toThrow(/выключен/);
    expect(() => r.get('disabled')).toThrow(/выключен/);
  });

  it('no model id is built in: a provider cannot be enabled without a configured model', () => {
    const cfg = loadServerConfig({ LEELA_OPENAI_ENABLED: 'true', OPENAI_API_KEY: 'k' });
    expect(cfg.providers.openai.enabled).toBe(false);
    expect(cfg.providers.openai.model).toBeNull();
  });

  it('cloud provider needs owner switches, key and model; paid provider needs approval', () => {
    const base = { LEELA_ANTHROPIC_ENABLED: 'true', LEELA_ANTHROPIC_MODEL: 'm', ANTHROPIC_API_KEY: 'k' };
    expect(new ProviderRegistry(loadServerConfig(base)).blockReason('anthropic')).toMatch(/внешние/);
    expect(new ProviderRegistry(loadServerConfig({ ...base, LEELA_EXTERNAL_PROVIDERS_ENABLED: 'true' })).blockReason('anthropic')).toMatch(/платный/);
    expect(new ProviderRegistry(loadServerConfig({ ...base, LEELA_EXTERNAL_PROVIDERS_ENABLED: 'true', LEELA_PAID_API_APPROVED: 'true', ANTHROPIC_API_KEY: '' })).blockReason('anthropic')).toMatch(/ключ/);
    expect(new ProviderRegistry(loadServerConfig({ ...base, LEELA_EXTERNAL_PROVIDERS_ENABLED: 'true', LEELA_PAID_API_APPROVED: 'true' })).blockReason('anthropic')).toBeNull();
  });

  it('public status never exposes API keys', () => {
    const cfg = loadServerConfig({ OPENAI_API_KEY: 'sk-SECRET', LEELA_OPENAI_MODEL: 'm' });
    const pub = JSON.stringify(publicProviderStatus(cfg.providers.openai));
    expect(pub).not.toContain('sk-SECRET');
    expect(pub).toContain('"apiKeyConfigured":true');
  });

  it.each([
    ['openai', 'http://api.openai.com/v1'],
    ['openai', 'https://evil.example.com/v1'],
    ['openai', 'https://api.openai.com.evil.com/v1'],
    ['anthropic', 'https://user:pass@api.anthropic.com'],
    ['anthropic', 'https://api.anthropic.com:8443'],
    ['anthropic', 'https://api.anthropic.com/?x=1'],
    ['ollama', 'http://169.254.169.254'],
    ['ollama', 'http://192.168.1.10:11434'],
    ['ollama', 'file:///etc/passwd'],
    ['ollama', 'not a url'],
  ] as const)('SSRF: %s endpoint %s is rejected', (kind, url) => {
    expect(() => validateEndpoint(kind, url)).toThrow(EndpointError);
    expect(() => loadServerConfig({ [`LEELA_${kind.toUpperCase()}_ENDPOINT`]: url })).toThrow(EndpointError);
  });

  it('allowed endpoints are accepted and normalised', () => {
    expect(validateEndpoint('openai', 'https://api.openai.com/v1/')).toBe('https://api.openai.com/v1');
    expect(validateEndpoint('ollama', 'http://localhost:11500')).toBe('http://localhost:11500');
  });
});
