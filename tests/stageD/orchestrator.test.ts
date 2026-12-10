import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { interpretJourney } from '../../src/ai/orchestrator';
import { MockProvider } from '../../src/ai/providers/mock';
import type { LlmProvider, LlmRequest, ProviderInfo } from '../../src/ai/providers/types';
import { DEFAULT_AI_POLICY, type AiPolicy } from '../../src/ai/policy';
import { canonicalJson } from '../../src/lib/canonical';
import { loadSession, updateParticipant } from '../../src/db/repo';
import { demoContexts, deps } from './helpers';

/** Pretends to be a paid network provider; answers via the mock and records every request. */
class FakeExternal implements LlmProvider {
  calls: LlmRequest[] = [];
  constructor(private readonly paid = true) {}
  info(): ProviderInfo { return { kind: 'openai', model: 'test-model', network: 'external', paid: this.paid, label: 'fake' }; }
  async generate(req: LlmRequest) { this.calls.push(req); return { ...(await new MockProvider().generate(req)), provider: 'openai' as const, synthetic: false }; }
}
class FakeLocal extends FakeExternal {
  info(): ProviderInfo { return { kind: 'ollama', model: 'test-local', network: 'local', paid: false, label: 'fake local' }; }
}
const open: AiPolicy = { localProvidersEnabled: true, externalProvidersEnabled: true, paidApiApproved: true, allowedHosts: ['api.example.test'] };

let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => { fetchSpy = vi.fn(() => Promise.reject(new Error('network must not be used'))); vi.stubGlobal('fetch', fetchSpy); });
afterEach(() => vi.unstubAllGlobals());

describe('D6 orchestrator', () => {
  it('runs the full pipeline with the mock provider, offline, with provenance', async () => {
    const d = await demoContexts();
    const r = await interpretJourney({ bundle: d.bundle, participantId: d.anna.id, audience: 'facilitator', task: 'intent-evolution-analysis', provider: new MockProvider(), deps, qualityReview: true });
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.meta).toMatchObject({ provider: 'mock', synthetic: true, network: 'none', pseudonymized: false });
    expect(r.meta.promptVersion).toMatch(/^intent-evolution-analysis@\d+\.\d+\.\d+\+leela-system@/);
    expect(r.meta.requestHash).toMatch(/^[0-9a-f]{64}$/);
    expect(r.meta.kbIds.length).toBeGreaterThan(0);
    expect(r.review?.passed).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('reports invalid output instead of passing it on', async () => {
    const d = await demoContexts();
    const r = await interpretJourney({ bundle: d.bundle, participantId: d.anna.id, audience: 'facilitator', task: 'intent-evolution-analysis', provider: new MockProvider({ behavior: 'mechanics_only' }), deps });
    expect(r.status).toBe('invalid');
    if (r.status === 'invalid') expect(r.issues.map((i) => i.code)).toContain('mechanics_only_evidence');
  });

  it('quick cell interpretation receives the cell and KB entries for it', async () => {
    const d = await demoContexts();
    const r = await interpretJourney({ bundle: d.bundle, participantId: d.anna.id, audience: 'facilitator', task: 'quick-cell-interpretation', provider: new MockProvider(), deps, cell: 70 });
    expect(r.status).toBe('ok');
    if (r.status === 'ok') expect(r.meta.kbIds).toEqual(expect.arrayContaining(['bg.14.5-8', 'sk.12-13']));
  });
});

describe('D7 consent and privacy enforcement', () => {
  it('no external request without permission (default policy)', async () => {
    const d = await demoContexts();
    const p = new FakeExternal();
    const r = await interpretJourney({ bundle: d.bundle, participantId: d.anna.id, audience: 'facilitator', task: 'journey-checkpoint', provider: p, deps });
    expect(r.status).toBe('blocked');
    if (r.status === 'blocked') expect(r.reasons).toEqual(expect.arrayContaining(['external_disabled', 'no_participant_consent', 'paid_not_approved']));
    expect(p.calls).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('participant consent is required even when the owner enabled external AI', async () => {
    const d = await demoContexts();
    const p = new FakeExternal();
    const r = await interpretJourney({ bundle: d.bundle, participantId: d.anna.id, audience: 'facilitator', task: 'journey-checkpoint', provider: p, deps, policy: open, providerHost: 'api.example.test' });
    expect(r.status).toBe('blocked');
    if (r.status === 'blocked') expect(r.reasons).toEqual(['no_participant_consent']);
    expect(p.calls).toHaveLength(0);
  });

  it('paid API needs separate approval; host must be allowed', async () => {
    const d = await demoContexts();
    await updateParticipant(d.ctx, d.anna.id, { consentAI: true });
    const bundle = (await loadSession(d.ctx, d.sessionId))!;
    const p = new FakeExternal();
    const r1 = await interpretJourney({ bundle, participantId: d.anna.id, audience: 'facilitator', task: 'journey-checkpoint', provider: p, deps, policy: { ...open, paidApiApproved: false }, providerHost: 'api.example.test' });
    expect(r1.status === 'blocked' && r1.reasons).toEqual(['paid_not_approved']);
    const r2 = await interpretJourney({ bundle, participantId: d.anna.id, audience: 'facilitator', task: 'journey-checkpoint', provider: p, deps, policy: open, providerHost: 'evil.example.test' });
    expect(r2.status === 'blocked' && r2.reasons).toEqual(['host_not_allowed']);
    expect(p.calls).toHaveLength(0);
  });

  it('with consent and approval, sends a pseudonymised context without private or other participants\' data', async () => {
    const d = await demoContexts();
    await updateParticipant(d.ctx, d.anna.id, { consentAI: true });
    const bundle = (await loadSession(d.ctx, d.sessionId))!;
    const p = new FakeExternal();
    const r = await interpretJourney({ bundle, participantId: d.anna.id, audience: 'participant', task: 'intent-evolution-analysis', provider: p, deps, policy: open, providerHost: 'api.example.test' });
    expect(r.status).toBe('ok');
    expect(p.calls).toHaveLength(1);
    const sent = p.calls[0].messages.map((m) => m.content).join('\n') + canonicalJson(p.calls[0].structuredInput);
    for (const s of ['Анна', 'Борис', 'Демо: групповая игра', 'боюсь разочаровать родителей', 'долго молчала', 'брат не звонит', 'Наладить отношения с братом']) {
      expect(sent, s).not.toContain(s);
    }
    if (r.status === 'ok') expect(r.meta.pseudonymized).toBe(true);
  });

  it('local provider needs the local switch but no external consent; data is not pseudonymised', async () => {
    const d = await demoContexts();
    const p = new FakeLocal();
    const blocked = await interpretJourney({ bundle: d.bundle, participantId: d.anna.id, audience: 'facilitator', task: 'journey-checkpoint', provider: p, deps });
    expect(blocked.status === 'blocked' && blocked.reasons).toEqual(['local_disabled']);
    const r = await interpretJourney({ bundle: d.bundle, participantId: d.anna.id, audience: 'facilitator', task: 'journey-checkpoint', provider: p, deps, policy: { ...DEFAULT_AI_POLICY, localProvidersEnabled: true } });
    expect(r.status).toBe('ok');
    if (r.status === 'ok') expect(r.meta.pseudonymized).toBe(false);
  });

  it('a model answer that repeats a hidden note is rejected as a leak', async () => {
    const d = await demoContexts();
    const r = await interpretJourney({ bundle: d.bundle, participantId: d.anna.id, audience: 'participant', task: 'intent-evolution-analysis', provider: new MockProvider({ behavior: 'leak', leakText: 'Анна долго молчала перед ответом; предложить вернуться к теме страха.' }), deps });
    expect(r.status).toBe('invalid');
    if (r.status === 'invalid') expect(r.issues.map((i) => i.code)).toContain('information_leak');
  });
});
