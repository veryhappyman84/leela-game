import { describe, expect, it } from 'vitest';
import { renderPrompt } from '../../src/ai/prompts/render';
import { getPrompt } from '../../src/ai/prompts';
import { retrieveKb } from '../../src/kb/retrieve';
import { demoContexts } from './helpers';

describe('D5 prompt management', () => {
  it('renders versioned system + task prompt, KB excerpts and the context', async () => {
    const { ai, anna } = await demoContexts();
    const ctx = ai(anna.id, 'facilitator');
    const hits = retrieveKb({ cells: [46], limit: 2 });
    const r = renderPrompt({ task: 'intent-evolution-analysis', aiContext: ctx, kbHits: hits });
    expect(r.promptVersion).toBe(`intent-evolution-analysis@${getPrompt('intent-evolution-analysis').version}+leela-system@${getPrompt('leela-system').version}`);
    expect(r.request.messages[0].role).toBe('system');
    expect(r.request.messages[0].content).toContain(getPrompt('leela-system').text.trim());
    expect(r.request.messages[0].content).toContain(getPrompt('intent-evolution-analysis').text.trim());
    const user = r.request.messages[1].content;
    expect(user).toContain(hits[0].marker);
    expect(user).toContain(ctx.intentEvolution.recordedFacts.initialIntent);
    expect(r.kbIds).toEqual(hits.map((h) => h.entry.id));
    expect(r.request.jsonSchema).toBeTruthy();
  });

  it('request hash is deterministic and changes with the context or prompt', async () => {
    const { ai, anna, boris } = await demoContexts();
    const a = renderPrompt({ task: 'journey-checkpoint', aiContext: ai(anna.id, 'facilitator') });
    const b = renderPrompt({ task: 'journey-checkpoint', aiContext: ai(anna.id, 'facilitator') });
    const c = renderPrompt({ task: 'journey-checkpoint', aiContext: ai(boris.id, 'facilitator') });
    const d = renderPrompt({ task: 'holistic-journey-synthesis', aiContext: ai(anna.id, 'facilitator') });
    expect(a.requestHash).toBe(b.requestHash);
    expect(a.requestHash).not.toBe(c.requestHash);
    expect(a.requestHash).not.toBe(d.requestHash);
  });

  it('says so explicitly when no KB entry was found', async () => {
    const { ai, anna } = await demoContexts();
    const r = renderPrompt({ task: 'journey-checkpoint', aiContext: ai(anna.id, 'facilitator') });
    expect(r.request.messages[1].content).toContain('Подходящих записей базы знаний не найдено');
  });
});
