// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MemoryConsentStore, SqliteConsentStore, type ConsentStorage, type ConsentOptions } from '../../server/consent';

const dir = mkdtempSync(join(tmpdir(), 'leela-consent-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const scope = { participantId: 'p-1', provider: 'openai', audience: 'participant' as const, contextHash: 'b'.repeat(64) };

function clock() {
  let t = Date.parse('2026-12-11T10:00:00.000Z');
  return { now: () => new Date(t), advance: (h: number) => { t += h * 3_600_000; } };
}

const makers: [string, (o: ConsentOptions) => Promise<ConsentStorage>][] = [
  ['memory', async (o) => new MemoryConsentStore(o)],
  ['sqlite', async (o) => SqliteConsentStore.open(join(dir, `${Math.random()}.sqlite`), o)],
];

describe.each(makers)('D11.2 consent store (%s)', (_name, make) => {
  it('grant → valid; bound to participant, provider, audience and context hash', async () => {
    const s = await make({});
    const c = s.grant(scope);
    expect(s.check(c.id, scope)).toBeNull();
    expect(s.check(c.id, { ...scope, participantId: 'p-2' })).toBe('consent_other_participant');
    expect(s.check(c.id, { ...scope, provider: 'anthropic' })).toBe('consent_other_provider');
    expect(s.check(c.id, { ...scope, audience: 'facilitator' })).toBe('consent_other_audience');
    expect(s.check(c.id, { ...scope, contextHash: 'c'.repeat(64) })).toBe('consent_context_changed');
    expect(s.check(undefined, scope)).toBe('consent_missing');
    expect(s.check('nope', scope)).toBe('consent_missing');
    s.close();
  });

  it('expires after the TTL; revocation is kept (not deleted) and audited', async () => {
    const k = clock();
    const s = await make({ now: k.now, ttlHours: 2 });
    const c = s.grant(scope);
    k.advance(1);
    expect(s.check(c.id, scope)).toBeNull();
    k.advance(1.5);
    expect(s.check(c.id, scope)).toBe('consent_expired');
    const d = s.grant(scope);
    expect(s.revoke(d.id)?.revokedAt).toBeTruthy();
    expect(s.check(d.id, scope)).toBe('consent_revoked');
    expect(s.get(d.id)).not.toBeNull();
    expect(s.audit(d.id).map((e) => e.action)).toEqual(['grant', 'revoke', 'reject']);
    expect(s.listForParticipant('p-1')).toHaveLength(2);
    expect(s.revoke('nope')).toBeNull();
    s.close();
  });
});

describe('D11.2 SQLite persistence', () => {
  it('data survives reopening the file; only ids and hashes are stored', async () => {
    const path = join(dir, 'persist.sqlite');
    const a = await SqliteConsentStore.open(path);
    const c = a.grant(scope);
    a.close();
    const b = await SqliteConsentStore.open(path);
    expect(b.check(c.id, scope)).toBeNull();
    expect(Object.keys(b.get(c.id)!).sort()).toEqual(['audience', 'contextHash', 'expiresAt', 'grantedAt', 'id', 'participantId', 'provider', 'revokedAt']);
    b.close();
  });
});
