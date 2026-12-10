import type { ReportAudience } from '../src/domain/model';

/**
 * Consent for one external send: bound to the participant, the provider, the
 * report audience and the SHA-256 of the exact context being sent. A changed
 * context or provider needs a new consent. Checked on the server.
 */
export interface ConsentRecord {
  id: string;
  participantId: string;
  provider: string;
  audience: ReportAudience;
  contextHash: string;
  grantedAt: string;
}

export class ConsentStore {
  private items = new Map<string, ConsentRecord>();
  constructor(private readonly newId: () => string = () => crypto.randomUUID(), private readonly now: () => Date = () => new Date()) {}
  grant(c: Omit<ConsentRecord, 'id' | 'grantedAt'>): ConsentRecord {
    const r = { ...c, id: this.newId(), grantedAt: this.now().toISOString() };
    this.items.set(r.id, r);
    return r;
  }
  revoke(id: string) { this.items.delete(id); }
  /** Returns null when valid, otherwise the reason. */
  check(id: string | undefined, want: Omit<ConsentRecord, 'id' | 'grantedAt'>): string | null {
    const r = id ? this.items.get(id) : undefined;
    if (!r) return 'consent_missing';
    if (r.participantId !== want.participantId) return 'consent_other_participant';
    if (r.provider !== want.provider) return 'consent_other_provider';
    if (r.audience !== want.audience) return 'consent_other_audience';
    if (r.contextHash !== want.contextHash) return 'consent_context_changed';
    return null;
  }
}
