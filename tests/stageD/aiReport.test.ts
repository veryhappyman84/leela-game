import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateAiReport, AiReportError } from '../../src/reports/aiReport';
import { generateReport, isStale, aiPart, listReports } from '../../src/reports/store';
import { buildReportDocument } from '../../src/reports/document';
import { MockProvider } from '../../src/ai/providers/mock';
import type { LlmProvider, ProviderInfo } from '../../src/ai/providers/types';
import { loadSession } from '../../src/db/repo';
import { demoContexts, deps } from './helpers';

const text = (blocks: ReturnType<typeof buildReportDocument>) => JSON.stringify(blocks);

let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => { fetchSpy = vi.fn(); vi.stubGlobal('fetch', fetchSpy); });
afterEach(() => vi.unstubAllGlobals());

describe('D8 AI report integration', () => {
  it('stores a validated AI report version with provenance; local versions stay intact', async () => {
    const d = await demoContexts();
    const local = await generateReport(d.ctx, deps, d.sessionId, d.anna.id, 'facilitator');
    const r = await generateAiReport(d.ctx, deps, d.sessionId, d.anna.id, 'facilitator', new MockProvider());
    expect(r.versionNumber).toBe(local.versionNumber + 1);
    expect(r).toMatchObject({ generator: 'llm', generatorVersion: 'ai-report/1.0', model: 'mock:mock-llm/1.0', status: 'draft' });
    expect(r.promptVersion).toMatch(/^full-facilitator-report@/);
    const ai = aiPart(r)!;
    expect(ai.meta.synthetic).toBe(true);
    expect(ai.review?.passed).toBe(true);
    expect(aiPart(local)).toBeNull();
    const bundle = (await loadSession(d.ctx, d.sessionId))!;
    expect(isStale(r, bundle, deps)).toBe(false);
    expect((await listReports(d.ctx, d.anna.id, 'facilitator')).length).toBe(2);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('document shows A facts plus B/C as labelled hypotheses, and the Mock banner', async () => {
    const d = await demoContexts();
    const r = await generateAiReport(d.ctx, deps, d.sessionId, d.anna.id, 'facilitator', new MockProvider());
    const full = text(buildReportDocument(r, { format: 'full', target: 'screen' }));
    expect(full).toContain('A. Зафиксированные факты');
    expect(full).toContain('Гипотезы ИИ, а не факты');
    expect(full).toContain('Целостная интерпретация ИИ, а не факты');
    expect(full).toContain('Тестовый ответ Mock-провайдера: сформирован без ИИ');
    expect(full).toContain('Intent #');
    expect(full).not.toContain('Не формировалась');
    expect(full).toContain('Наблюдения о процессе');
    const short = text(buildReportDocument(r, { format: 'short', target: 'screen' }));
    expect(short).toContain('приведены в полной версии');
  });

  it('participant AI report has no facilitator sections', async () => {
    const d = await demoContexts();
    const r = await generateAiReport(d.ctx, deps, d.sessionId, d.anna.id, 'participant', new MockProvider());
    const full = text(buildReportDocument(r, { format: 'full', target: 'screen' }));
    expect(full).not.toContain('Наблюдения о процессе');
    expect(full).not.toContain('направления дальнейшего сопровождения');
    expect(full).toContain('Вопросы для размышления');
  });

  it('invalid AI output is never stored', async () => {
    const d = await demoContexts();
    await expect(generateAiReport(d.ctx, deps, d.sessionId, d.anna.id, 'facilitator', new MockProvider({ behavior: 'unknown_reference' })))
      .rejects.toBeInstanceOf(AiReportError);
    expect(await listReports(d.ctx, d.anna.id, 'facilitator')).toHaveLength(0);
  });

  it('blocked external provider stores nothing and makes no request', async () => {
    const d = await demoContexts();
    const ext: LlmProvider = {
      info: (): ProviderInfo => ({ kind: 'anthropic', model: 'x', network: 'external', paid: true, label: 'x' }),
      generate: vi.fn(),
    };
    await expect(generateAiReport(d.ctx, deps, d.sessionId, d.anna.id, 'facilitator', ext)).rejects.toThrow(/нет разрешения/);
    expect(ext.generate).not.toHaveBeenCalled();
    expect(await listReports(d.ctx, d.anna.id, 'facilitator')).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
