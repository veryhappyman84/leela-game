import type { ProviderInfo } from './providers/types';

/**
 * Stage D7: AI usage policy and consent enforcement.
 *
 * Defaults keep everything offline: only the Mock provider may run.
 * - local provider (Ollama on this device): needs `localProvidersEnabled`;
 * - network provider: needs `externalProvidersEnabled`, the participant's
 *   consent to external AI processing, and — for paid APIs — the owner's
 *   separate approval (`paidApiApproved`). Names are pseudonymised before sending.
 */

export interface AiPolicy {
  localProvidersEnabled: boolean;
  externalProvidersEnabled: boolean;
  paidApiApproved: boolean;
  /** Hosts a network provider may call (exact host names). */
  allowedHosts: string[];
}

export const DEFAULT_AI_POLICY: Readonly<AiPolicy> = Object.freeze({
  localProvidersEnabled: false,
  externalProvidersEnabled: false,
  paidApiApproved: false,
  allowedHosts: [],
});

export type GateReason =
  | 'local_disabled' | 'external_disabled' | 'no_participant_consent' | 'paid_not_approved' | 'host_not_allowed';

export interface GateDecision {
  allowed: boolean;
  reasons: GateReason[];
  /** Data leaves the device → pseudonymise and require consent. */
  external: boolean;
}

export const GATE_MESSAGES: Record<GateReason, string> = {
  local_disabled: 'Локальные модели выключены в настройках',
  external_disabled: 'Внешние AI-провайдеры выключены (по умолчанию)',
  no_participant_consent: 'Участник не дал согласия на обработку внешним AI',
  paid_not_approved: 'Платный API не одобрен владельцем',
  host_not_allowed: 'Адрес провайдера не входит в разрешённый список',
};

export function checkGate(info: ProviderInfo, policy: AiPolicy, participantConsentAI: boolean, host: string | null = null): GateDecision {
  const reasons: GateReason[] = [];
  if (info.network === 'local') {
    if (!policy.localProvidersEnabled) reasons.push('local_disabled');
  } else if (info.network === 'external') {
    if (!policy.externalProvidersEnabled) reasons.push('external_disabled');
    if (!participantConsentAI) reasons.push('no_participant_consent');
    if (info.paid && !policy.paidApiApproved) reasons.push('paid_not_approved');
    if (host !== null && !policy.allowedHosts.includes(host)) reasons.push('host_not_allowed');
  }
  return { allowed: reasons.length === 0, reasons, external: info.network === 'external' };
}
