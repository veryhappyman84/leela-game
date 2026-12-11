import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ReportAudience } from '../src/domain/model';

/**
 * Consent for one external send: bound to the participant, the provider, the
 * report audience and the SHA-256 of the exact context being sent. A changed
 * context or provider needs a new consent. Checked on the server.
 *
 * Stage D11.2 (K13): consents persist in SQLite (node:sqlite, no native
 * dependency) and survive a restart. They expire after a TTL and can be revoked;
 * nothing is deleted — revocation and every use are kept in an audit log.
 * Only identifiers and hashes are stored, never the context or any text.
 */
export interface ConsentRecord {
  id: string;
  participantId: string;
  provider: string;
  audience: ReportAudience;
  contextHash: string;
  grantedAt: string;
  expiresAt: string;
  revokedAt: string | null;
}

export type ConsentScope = Pick<ConsentRecord, 'participantId' | 'provider' | 'audience' | 'contextHash'>;

export type ConsentCheck =
  | 'consent_missing' | 'consent_revoked' | 'consent_expired' | 'consent_other_participant'
  | 'consent_other_provider' | 'consent_other_audience' | 'consent_context_changed';

export interface ConsentAuditEntry { at: string; consentId: string; action: 'grant' | 'revoke' | 'use' | 'reject'; detail: string | null }

export interface ConsentStorage {
  grant(c: ConsentScope): ConsentRecord;
  revoke(id: string): ConsentRecord | null;
  /** Returns null when valid, otherwise the reason. A successful check is logged as a use. */
  check(id: string | undefined, want: ConsentScope): ConsentCheck | null;
  get(id: string): ConsentRecord | null;
  listForParticipant(participantId: string): ConsentRecord[];
  audit(consentId: string): ConsentAuditEntry[];
  close(): void;
}

export interface ConsentOptions {
  newId?: () => string;
  now?: () => Date;
  /** Validity in hours (default 24). */
  ttlHours?: number;
}

function verdict(r: ConsentRecord | null, want: ConsentScope, now: Date): ConsentCheck | null {
  if (!r) return 'consent_missing';
  if (r.revokedAt) return 'consent_revoked';
  if (Date.parse(r.expiresAt) <= now.getTime()) return 'consent_expired';
  if (r.participantId !== want.participantId) return 'consent_other_participant';
  if (r.provider !== want.provider) return 'consent_other_provider';
  if (r.audience !== want.audience) return 'consent_other_audience';
  if (r.contextHash !== want.contextHash) return 'consent_context_changed';
  return null;
}

abstract class BaseStore implements ConsentStorage {
  protected readonly newId: () => string;
  protected readonly now: () => Date;
  protected readonly ttlMs: number;
  constructor(o: ConsentOptions) {
    this.newId = o.newId ?? (() => crypto.randomUUID());
    this.now = o.now ?? (() => new Date());
    this.ttlMs = Math.max(1, o.ttlHours ?? 24) * 3_600_000;
  }
  protected abstract put(r: ConsentRecord): void;
  protected abstract log(e: ConsentAuditEntry): void;
  abstract get(id: string): ConsentRecord | null;
  abstract listForParticipant(participantId: string): ConsentRecord[];
  abstract audit(consentId: string): ConsentAuditEntry[];
  abstract close(): void;

  grant(c: ConsentScope): ConsentRecord {
    const now = this.now();
    const r: ConsentRecord = {
      id: this.newId(), participantId: c.participantId, provider: c.provider, audience: c.audience, contextHash: c.contextHash,
      grantedAt: now.toISOString(), expiresAt: new Date(now.getTime() + this.ttlMs).toISOString(), revokedAt: null,
    };
    this.put(r);
    this.log({ at: r.grantedAt, consentId: r.id, action: 'grant', detail: `${r.provider}/${r.audience}` });
    return r;
  }

  revoke(id: string): ConsentRecord | null {
    const r = this.get(id);
    if (!r) return null;
    if (r.revokedAt) return r;
    const next = { ...r, revokedAt: this.now().toISOString() };
    this.put(next);
    this.log({ at: next.revokedAt!, consentId: id, action: 'revoke', detail: null });
    return next;
  }

  check(id: string | undefined, want: ConsentScope): ConsentCheck | null {
    const now = this.now();
    const r = id ? this.get(id) : null;
    const v = verdict(r, want, now);
    if (r) this.log({ at: now.toISOString(), consentId: r.id, action: v ? 'reject' : 'use', detail: v });
    return v;
  }
}

/** In-memory store (tests, or when persistence is explicitly disabled). */
export class MemoryConsentStore extends BaseStore {
  private items = new Map<string, ConsentRecord>();
  private log_: ConsentAuditEntry[] = [];
  constructor(o: ConsentOptions = {}) { super(o); }
  protected put(r: ConsentRecord) { this.items.set(r.id, r); }
  protected log(e: ConsentAuditEntry) { this.log_.push(e); }
  get(id: string) { return this.items.get(id) ?? null; }
  listForParticipant(pid: string) { return [...this.items.values()].filter((r) => r.participantId === pid); }
  audit(consentId: string) { return this.log_.filter((e) => e.consentId === consentId); }
  close() {}
}

/** Backward-compatible name used before D11. */
export { MemoryConsentStore as ConsentStore };

interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): { run(...a: unknown[]): unknown; get(...a: unknown[]): unknown; all(...a: unknown[]): unknown[] };
  close(): void;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS consents (
  id TEXT PRIMARY KEY,
  participant_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  audience TEXT NOT NULL CHECK (audience IN ('participant','facilitator')),
  context_hash TEXT NOT NULL CHECK (length(context_hash) = 64),
  granted_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS consents_participant ON consents(participant_id);
CREATE TABLE IF NOT EXISTS consent_audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  consent_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('grant','revoke','use','reject')),
  detail TEXT
);
CREATE INDEX IF NOT EXISTS consent_audit_id ON consent_audit(consent_id);
INSERT OR IGNORE INTO meta(key, value) VALUES ('schema_version', '1');
`;

type Row = { id: string; participant_id: string; provider: string; audience: ReportAudience; context_hash: string; granted_at: string; expires_at: string; revoked_at: string | null };
const fromRow = (r: Row): ConsentRecord => ({
  id: r.id, participantId: r.participant_id, provider: r.provider, audience: r.audience, contextHash: r.context_hash,
  grantedAt: r.granted_at, expiresAt: r.expires_at, revokedAt: r.revoked_at,
});

/** SQLite store (default for the server). `path` ':memory:' is allowed for tests. */
export class SqliteConsentStore extends BaseStore {
  private constructor(private readonly db: SqliteDb, o: ConsentOptions) { super(o); }

  static async open(path: string, o: ConsentOptions = {}): Promise<SqliteConsentStore> {
    const { DatabaseSync } = (await import('node:sqlite')) as unknown as { DatabaseSync: new (p: string) => SqliteDb };
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    db.exec(SCHEMA);
    return new SqliteConsentStore(db, o);
  }

  protected put(r: ConsentRecord) {
    this.db.prepare(`INSERT INTO consents (id, participant_id, provider, audience, context_hash, granted_at, expires_at, revoked_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET revoked_at = excluded.revoked_at`)
      .run(r.id, r.participantId, r.provider, r.audience, r.contextHash, r.grantedAt, r.expiresAt, r.revokedAt);
  }
  protected log(e: ConsentAuditEntry) {
    this.db.prepare('INSERT INTO consent_audit (at, consent_id, action, detail) VALUES (?, ?, ?, ?)').run(e.at, e.consentId, e.action, e.detail);
  }
  get(id: string) {
    const r = this.db.prepare('SELECT * FROM consents WHERE id = ?').get(id) as Row | undefined;
    return r ? fromRow(r) : null;
  }
  listForParticipant(pid: string) {
    return (this.db.prepare('SELECT * FROM consents WHERE participant_id = ? ORDER BY granted_at').all(pid) as Row[]).map(fromRow);
  }
  audit(consentId: string) {
    return (this.db.prepare('SELECT at, consent_id, action, detail FROM consent_audit WHERE consent_id = ? ORDER BY seq').all(consentId) as
      { at: string; consent_id: string; action: ConsentAuditEntry['action']; detail: string | null }[])
      .map((r) => ({ at: r.at, consentId: r.consent_id, action: r.action, detail: r.detail }));
  }
  close() { this.db.close(); }
}
