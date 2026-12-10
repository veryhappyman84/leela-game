import { describe, expect, it } from 'vitest';
import { content } from '../../src/content';
import { kbSourceNames, loadKb, rawKbEntries, rawKbSources, validateKb } from '../../src/kb';
import { formatKbExcerpts, retrieveKb } from '../../src/kb/retrieve';

const themeKeys = content.classifications.philosophicalThemes.themes.map((t) => t.key);
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

describe('D4 philosophy knowledge base', () => {
  it('registry and entries validate', () => {
    expect(validateKb(rawKbSources, rawKbEntries, themeKeys)).toEqual([]);
  });

  it('registers all 13 approved sources; Johari is the single, reference-only game source', () => {
    const kb = loadKb();
    expect(kb.sources.map((s) => s.id).sort()).toEqual([
      'ashtavakra-gita', 'bhagavad-gita', 'brihadaranyaka-upanishad', 'chandogya-upanishad', 'isha-upanishad', 'johari-leela',
      'katha-upanishad', 'mandukya-upanishad', 'narada-bhakti-sutras', 'samkhya-karika', 'taittiriya-upanishad', 'vivekachudamani', 'yoga-sutras',
    ]);
    const j = kb.sourceById.get('johari-leela')!;
    expect(j).toMatchObject({ role: 'game_source', legalStatus: 'copyrighted_reference_only' });
    expect(kb.entries.some((e) => e.sourceId === 'johari-leela')).toBe(false);
  });

  it('every entry: source, reference, verification and legal status; never affects rules', () => {
    for (const e of loadKb().entries) {
      expect(e.reference.length).toBeGreaterThan(0);
      expect(e.verificationStatus).toBe('needs_verification');
      expect(e.contentType).toBe('own_paraphrase');
      expect(e.affectsRules).toBe(false);
    }
    // every additional source has at least one entry
    const used = new Set(loadKb().entries.map((e) => e.sourceId));
    for (const s of loadKb().sources) if (s.role === 'additional') expect(used.has(s.id), s.id).toBe(true);
  });

  it('rejects entries for the reference-only game source, long or quoted text and unknown themes', () => {
    const bad = clone(rawKbEntries) as { entries: Record<string, unknown>[] };
    bad.entries[0].sourceId = 'johari-leela';
    (bad.entries[1].summary as { ru: string }).ru = 'x'.repeat(400);
    (bad.entries[2].summary as { ru: string }).ru = 'Как сказано: “длинная цитата”';
    bad.entries[3].themes = ['no_such_theme'];
    const errs = validateKb(rawKbSources, bad, themeKeys).join('\n');
    expect(errs).toMatch(/reference-only/);
    expect(errs).toMatch(/longer than/);
    expect(errs).toMatch(/quotation/);
    expect(errs).toMatch(/unknown theme/);
    const noRules = clone(rawKbEntries) as { entries: Record<string, unknown>[] };
    noRules.entries[0].affectsRules = true;
    expect(validateKb(rawKbSources, noRules, themeKeys).length).toBeGreaterThan(0);
  });

  it('retrieval is deterministic and ranks cell > theme > keyword', () => {
    const a = retrieveKb({ cells: [3], themes: ['desire_obstacles'], text: 'гнев' });
    const b = retrieveKb({ cells: [3], themes: ['desire_obstacles'], text: 'гнев' });
    expect(a.map((h) => h.entry.id)).toEqual(b.map((h) => h.entry.id));
    expect(a[0].entry.cells).toContain(3);
    expect(a.every((h, i) => i === 0 || a[i - 1].score >= h.score)).toBe(true);
    expect(retrieveKb({ cells: [70] }).map((h) => h.entry.id)).toEqual(expect.arrayContaining(['bg.14.5-8', 'sk.12-13']));
    expect(retrieveKb({})).toEqual([]);
    expect(retrieveKb({ themes: ['three_gunas'], limit: 1 })).toHaveLength(1);
  });

  it('excerpts carry [KB:id] markers and separate source, school and modern interpretation', () => {
    const txt = formatKbExcerpts(retrieveKb({ cells: [46] }));
    expect(txt).toMatch(/\[KB:[a-z0-9.-]+\]/);
    expect(txt).toContain('Источник (пересказ)');
    expect(txt).toContain('Современная интерпретация');
    expect(txt).toContain('школа:');
    expect(txt).toContain('не проверена');
    expect(kbSourceNames()).toEqual(expect.arrayContaining(['Бхагавад-гита', 'Johari']));
  });
});
