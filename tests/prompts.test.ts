// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { readPrompts } from '../scripts/build-prompts';
import { checkLock, parsePromptFile } from '../src/ai/prompts/parse';
import { PROMPT_IDS, getPrompt, promptVersionTag } from '../src/ai/prompts';
import { en } from '../src/i18n/en';
import { ru } from '../src/i18n/ru';
import { t } from '../src/i18n';

describe('versioned system prompts', () => {
  it('registry is in sync with prompts/*.md and every text change bumped its version', () => {
    const entries = readPrompts();
    const generated = JSON.parse(readFileSync('src/ai/prompts/generated.json', 'utf8'));
    expect(generated.prompts).toEqual(entries);
    expect(checkLock(entries, JSON.parse(readFileSync('prompts/versions.lock.json', 'utf8')))).toEqual([]);
  });

  it('contains the eight approved prompts', () => {
    expect(PROMPT_IDS).toHaveLength(8);
    for (const id of PROMPT_IDS) expect(getPrompt(id).text.length).toBeGreaterThan(100);
    expect(promptVersionTag('intent-evolution-analysis')).toBe('intent-evolution-analysis@1.0.0+leela-system@1.0.0');
  });

  it('system prompt forbids causation from dice/cells alone and invented citations', () => {
    const s = getPrompt('leela-system').text;
    expect(s).toMatch(/только по броскам кубика, клеткам, змеям или стрелам/);
    expect(s).toMatch(/Не выдумывай цитаты/);
  });

  it('detects a text change without a version bump', () => {
    const e = parsePromptFile('---\nid: x\nversion: 1.0.0\ntitle: X\noutput: none\n---\nтекст\n', 'x.md');
    expect(checkLock([e], { 'x@1.0.0': 'f'.repeat(64) })).toHaveLength(1);
    expect(() => parsePromptFile('---\nid: y\nversion: 1.0.0\ntitle: X\noutput: none\n---\nт\n', 'x.md')).toThrow(/не совпадает/);
  });
});

describe('localization', () => {
  it('English dictionary has exactly the Russian keys; section name is localized', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(ru).sort());
    expect(t('report.section.intentEvolution')).toBe('Intent Evolution (эволюция запроса)');
    expect(t('report.section.intentEvolution', undefined, 'en')).toBe('Intent Evolution');
  });
});
