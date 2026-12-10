import { describe, expect, it } from 'vitest';
import { MockProvider, MOCK_MODEL } from '../../src/ai/providers/mock';
import { OUTPUT_SCHEMAS, TASK_IDS, jsonSchemaFor } from '../../src/ai/schemas/outputs';
import type { LlmRequest } from '../../src/ai/providers/types';
import { demoContexts } from './helpers';

const req = (task: string, structuredInput: unknown): LlmRequest => ({
  promptId: task, promptVersion: 'test', messages: [], outputSchema: 'x', temperature: 0, maxOutputTokens: 1000, structuredInput,
});

describe('D1 provider interface and mock provider', () => {
  it('mock is offline, free, clearly synthetic and deterministic', async () => {
    const { ai, anna } = await demoContexts();
    const p = new MockProvider();
    expect(p.info()).toMatchObject({ kind: 'mock', model: MOCK_MODEL, network: 'none', paid: false });
    const input = { task: 'intent-evolution-analysis', aiContext: ai(anna.id, 'facilitator') };
    const a = await p.generate(req('intent-evolution-analysis', input));
    const b = await p.generate(req('intent-evolution-analysis', input));
    expect(a.text).toBe(b.text);
    expect(a.synthetic).toBe(true);
    expect(a.text).toContain('Тестовый ответ Mock-провайдера, не ИИ');
  });

  it('D2: mock output parses with the strict schema of every task', async () => {
    const { ai, anna, boris } = await demoContexts();
    for (const task of TASK_IDS) {
      for (const [pid, aud] of [[anna.id, 'participant'], [anna.id, 'facilitator'], [boris.id, 'participant']] as const) {
        const isReport = task === 'full-participant-report' || task === 'full-facilitator-report';
        const task2 = isReport ? (aud === 'facilitator' ? 'full-facilitator-report' : 'full-participant-report') : task;
        const r = await new MockProvider().generate(req(task2, { task: task2, aiContext: ai(pid, aud) }));
        const parsed = OUTPUT_SCHEMAS[task2].schema.safeParse(JSON.parse(r.text));
        expect(parsed.success, `${task2}/${aud}: ${JSON.stringify(parsed.error?.issues?.[0])}`).toBe(true);
      }
    }
  });

  it('D2: participant AI report may not carry facilitator sections', async () => {
    const { ai, anna } = await demoContexts();
    const r = JSON.parse((await new MockProvider().generate(req('full-facilitator-report', { task: 'full-facilitator-report', aiContext: ai(anna.id, 'facilitator') }))).text);
    expect(OUTPUT_SCHEMAS['full-participant-report'].schema.safeParse({ ...r, audience: 'participant' }).success).toBe(false);
  });

  it('D2: JSON Schema is available for every task (structured output)', () => {
    for (const t of TASK_IDS) {
      const s = jsonSchemaFor(t);
      expect(s.type).toBe('object');
    }
  });

  it('aborted requests are refused', async () => {
    const { ai, anna } = await demoContexts();
    const c = new AbortController(); c.abort();
    await expect(new MockProvider().generate(req('journey-checkpoint', { task: 'journey-checkpoint', aiContext: ai(anna.id, 'facilitator') }), c.signal)).rejects.toThrow(/отменён/);
  });
});
