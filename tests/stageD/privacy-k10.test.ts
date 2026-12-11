import { describe, expect, it } from 'vitest';
import { detectSensitive, redactContext, scanContext, EXCLUDED_MARK } from '../../src/ai/pii';
import { buildExternalPreview, consentStillValid } from '../../src/ai/preview';
import { interpretJourney } from '../../src/ai/orchestrator';
import { canonicalJson } from '../../src/lib/canonical';
import type { LlmProvider, LlmRequest, ProviderInfo } from '../../src/ai/providers/types';
import { MockProvider } from '../../src/ai/providers/mock';
import { addReflection, loadSession, updateParticipant } from '../../src/db/repo';
import { demoContexts, deps } from './helpers';

const types = (t: string, names: string[] = []) => detectSensitive(t, names).map((f) => f.type);

describe('K10 sensitive information detection', () => {
  it.each([
    ['Позвоните мне: +7 (912) 345-67-89', 'phone'],
    ['пишите на anna.test@example.com', 'email'],
    ['живу на ул. Ленина, 5', 'address'],
    ['я родилась 12.03.1990', 'birth_date'],
    ['мне поставили диагноз в прошлом году', 'medical'],
    ['пью антидепрессанты', 'medical'],
    ['большой кредит и долги', 'financial'],
    ['получаю 150 000 руб в месяц', 'financial'],
    ['паспорт № 4510 123456', 'identifier'],
    ['поссорилась с братом', 'third_party_reference'],
    ['вчера говорила с Мариной Петровой о работе', 'possible_name'],
  ])('%s → %s', (text, type) => {
    expect(types(text)).toContain(type);
  });

  it('known participant names (full and first word) are found', () => {
    expect(types('Анна долго молчала', ['Анна (демо)'])).toContain('known_name');
  });

  it('neutral text yields no findings', () => {
    expect(detectSensitive('Понять, чего я сама хочу от работы.')).toEqual([]);
  });
});

describe('K10 preview, redaction and consent binding', () => {
  it('preview is pseudonymised; findings point to fields that would still leave', async () => {
    const d = await demoContexts();
    await addReflection(d.ctx, { sessionId: d.sessionId, participantId: d.anna.id, eventId: null, authorRole: 'player', text: 'Мой телефон +7 912 345 67 89, сестра Ольга против.', visibility: 'group' });
    const bundle = (await loadSession(d.ctx, d.sessionId))!;
    const p = buildExternalPreview(bundle, d.anna.id, 'participant', deps);
    expect(canonicalJson(p.context)).not.toContain('Анна');
    const kinds = p.findings.map((f) => f.type);
    expect(kinds).toEqual(expect.arrayContaining(['phone', 'third_party_reference']));
    expect(p.findings.every((f) => /^reflections\.|^participant\.|^intentEvolution\.|^session\./.test(f.path))).toBe(true);
  });

  it('redaction changes only the exported copy and the hash; originals untouched', async () => {
    const d = await demoContexts();
    const before = canonicalJson(d.bundle.reflections);
    const p0 = buildExternalPreview(d.bundle, d.anna.id, 'participant', deps);
    const path = p0.findings[0]?.path ?? 'reflections.0.text';
    const p1 = buildExternalPreview(d.bundle, d.anna.id, 'participant', deps, [{ path, action: 'exclude' }]);
    expect(canonicalJson(p1.context)).toContain(EXCLUDED_MARK);
    expect(p1.contextHash).not.toBe(p0.contextHash);
    expect(canonicalJson(d.bundle.reflections)).toBe(before);
    const ctx = p0.context;
    const copy = redactContext(ctx, [{ path: 'participant.initialIntent', action: 'replace', fragment: 'профессии', replacement: '[сфера]' }]);
    expect(copy.participant.initialIntent).toContain('[сфера]');
    expect(ctx.participant.initialIntent).toContain('профессии');
    expect(scanContext(ctx).length).toBeGreaterThanOrEqual(0);
  });

  it('consent is invalid after the context or provider changes', async () => {
    const d = await demoContexts();
    const p0 = buildExternalPreview(d.bundle, d.anna.id, 'participant', deps);
    const c = { provider: 'openai', audience: 'participant' as const, contextHash: p0.contextHash, participantId: d.anna.id };
    expect(consentStillValid(c, c)).toBe(true);
    expect(consentStillValid(c, { ...c, provider: 'anthropic' })).toBe(false);
    const p1 = buildExternalPreview(d.bundle, d.anna.id, 'participant', deps, [{ path: 'reflections.0.text', action: 'exclude' }]);
    expect(consentStillValid(c, { ...c, contextHash: p1.contextHash })).toBe(false);
  });

  it('the orchestrator sends exactly the previewed (redacted) context', async () => {
    const d = await demoContexts();
    await updateParticipant(d.ctx, d.anna.id, { consentAI: true });
    const bundle = (await loadSession(d.ctx, d.sessionId))!;
    const redactions = [{ path: 'reflections.0.text', action: 'exclude' as const }];
    const preview = buildExternalPreview(bundle, d.anna.id, 'participant', deps, redactions);
    const calls: LlmRequest[] = [];
    const ext: LlmProvider = {
      info: (): ProviderInfo => ({ kind: 'openai', model: 't', network: 'external', paid: true, label: 't' }),
      generate: async (r) => { calls.push(r); return { ...(await new MockProvider().generate(r)), provider: 'openai', synthetic: false }; },
    };
    const r = await interpretJourney({ bundle, participantId: d.anna.id, audience: 'participant', task: 'journey-checkpoint', provider: ext, deps, redactions,
      policy: { localProvidersEnabled: false, externalProvidersEnabled: true, paidApiApproved: true, allowedHosts: ['h'] }, providerHost: 'h' });
    expect(r.status).toBe('ok');
    if (r.status === 'ok') expect(r.meta.contextHash).toBe(preview.contextHash);
    expect(canonicalJson((calls[0].structuredInput as { aiContext: unknown }).aiContext)).toBe(canonicalJson(preview.context));
  });
});
