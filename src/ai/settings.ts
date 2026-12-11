import { z } from 'zod';
import type { ReportAudience } from '../domain/model';
import { DEFAULT_AI_POLICY, type AiPolicy } from './policy';
import { GatewayProvider } from './providers/gateway';

/**
 * Stage D11.6: provider settings on this device.
 *
 * - Provider choice: mock (default) or a local model through the local gateway.
 *   Cloud providers are shown read-only: they are switched on only by the owner
 *   in the server configuration (and are not enabled in this project).
 * - The gateway address may only be a loopback address of this computer.
 * - The gateway token is a local shared secret (not a provider API key); it is
 *   kept in this browser's localStorage and never exported.
 * - API keys are never entered in the app.
 */

export const AI_SETTINGS_KEY = 'leela.ai.settings.v1';

export const AiSettings = z.strictObject({
  provider: z.enum(['mock', 'ollama']),
  localProvidersEnabled: z.boolean(),
  gatewayUrl: z.string().max(200),
  gatewayToken: z.string().max(200),
});
export type AiSettings = z.infer<typeof AiSettings>;

export const DEFAULT_AI_SETTINGS: AiSettings = { provider: 'mock', localProvidersEnabled: false, gatewayUrl: 'http://127.0.0.1:8787', gatewayToken: '' };

/** Loopback only, no credentials, no path/query/fragment. Returns the normalised origin or null. */
export function validateGatewayUrl(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) return null;
  if (u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return null;
  return u.origin;
}

export interface StorageLike { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }
const store = (): StorageLike | null => (typeof localStorage === 'undefined' ? null : localStorage);

export function loadAiSettings(s: StorageLike | null = store()): AiSettings {
  try {
    const raw = s?.getItem(AI_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_AI_SETTINGS };
    const p = AiSettings.safeParse(JSON.parse(raw));
    return p.success ? p.data : { ...DEFAULT_AI_SETTINGS };
  } catch { return { ...DEFAULT_AI_SETTINGS }; }
}

export function saveAiSettings(next: AiSettings, s: StorageLike | null = store()): AiSettings {
  const v = AiSettings.parse(next);
  if (v.gatewayUrl && !validateGatewayUrl(v.gatewayUrl)) throw new Error('Адрес сервера: только этот компьютер (127.0.0.1, localhost, [::1])');
  s?.setItem(AI_SETTINGS_KEY, JSON.stringify(v));
  return v;
}

export function clearAiSettings(s: StorageLike | null = store()) { s?.removeItem(AI_SETTINGS_KEY); }

/** Policy for the orchestrator: the app itself never enables cloud or paid providers. */
export function policyFrom(s: AiSettings): AiPolicy {
  return { ...DEFAULT_AI_POLICY, localProvidersEnabled: s.localProvidersEnabled, externalProvidersEnabled: false, paidApiApproved: false, allowedHosts: [] };
}

export interface GatewayProviderStatus {
  kind: string; enabled: boolean; model: string | null; network: string; paid: boolean;
  apiKeyConfigured: boolean; pricingConfigured: boolean; usable: boolean; blockReason: string | null;
}
export interface GatewayStatus {
  reachable: boolean;
  error: string | null;
  providers: GatewayProviderStatus[];
  ollama: { available: boolean; reason: string | null; models?: string[] } | null;
}

/** Asks the local gateway for its status. Called only on the facilitator's request. */
export async function fetchGatewayStatus(s: AiSettings, fetchImpl: typeof fetch = fetch): Promise<GatewayStatus> {
  const base = validateGatewayUrl(s.gatewayUrl);
  if (!base) return { reachable: false, error: 'Недопустимый адрес сервера', providers: [], ollama: null };
  try {
    const h = await fetchImpl(`${base}/health`);
    const body = (await h.json()) as { providers?: GatewayProviderStatus[] };
    let ollama: GatewayStatus['ollama'] = null;
    if (s.gatewayToken) {
      const o = await fetchImpl(`${base}/v1/providers/ollama/health`, { headers: { authorization: `Bearer ${s.gatewayToken}` } });
      ollama = o.ok ? ((await o.json()) as GatewayStatus['ollama']) : { available: false, reason: o.status === 401 ? 'Неверный токен сервера' : `HTTP ${o.status}` };
    }
    return { reachable: true, error: null, providers: body.providers ?? [], ollama };
  } catch {
    return { reachable: false, error: 'Сервер не отвечает (он запускается отдельно: npm run server)', providers: [], ollama: null };
  }
}

/** Why the local-model AI report cannot run with these settings (null = can run). */
export function localReportBlock(s: AiSettings): string | null {
  if (s.provider !== 'ollama') return 'Выбран Mock-провайдер';
  if (!s.localProvidersEnabled) return 'Локальные модели выключены в настройках AI';
  if (!validateGatewayUrl(s.gatewayUrl)) return 'Не задан адрес локального сервера';
  if (!s.gatewayToken) return 'Не задан токен локального сервера';
  return null;
}

export function localProvider(s: AiSettings, participantId: string, audience: ReportAudience, model: string, fetchImpl?: typeof fetch): GatewayProvider {
  return new GatewayProvider({
    baseUrl: validateGatewayUrl(s.gatewayUrl)!, token: s.gatewayToken, target: 'ollama', model, network: 'local', paid: false,
    participantId, audience, fetchImpl,
  });
}
