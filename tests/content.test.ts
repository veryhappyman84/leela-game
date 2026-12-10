import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { migrateSource, detectSourceVersion, migrateSourceToV1, migrateBundleV1toV2 } from '../src/content/migrations';
import { validateBundle } from '../src/content/validate';
import { TOPIC_KEYS } from '../src/content/schema';
import { SOURCE_CELLS, GENERATED_BUNDLE, SOURCE_THEMES } from '../scripts/content-paths';

const raw = JSON.parse(readFileSync(SOURCE_CELLS, 'utf8'));
const themes = JSON.parse(readFileSync(SOURCE_THEMES, 'utf8'));
const bundle = migrateSource(raw, themes);

describe('content migration and validation', () => {
  it('detects source version 1.2-draft', () => {
    expect(detectSourceVersion(raw)).toBe('1.2-draft');
  });

  it('has 72 cards numbered 1..72 without gaps', () => {
    expect(bundle.cards.map((c) => c.id)).toEqual(Array.from({ length: 72 }, (_, i) => i + 1));
  });

  it('has exactly 8 questions and 8 cues per card (576 + 576)', () => {
    for (const c of bundle.cards) {
      expect(Object.keys(c.topicQuestions).sort()).toEqual([...TOPIC_KEYS].sort());
      expect(Object.keys(c.topicCues).sort()).toEqual([...TOPIC_KEYS].sort());
    }
    const report = validateBundle(bundle);
    expect(report.ok).toBe(true);
    expect(report.stats).toMatchObject({ cards: 72, questions: 576, cues: 576, missingDevanagari: [65] });
  });

  it('keeps questions and cues as separate fields and marks content as draft', () => {
    expect(bundle.verificationStatus).toBe('editorial_draft');
    expect(bundle.cards.every((c) => c.historicalContext === null)).toBe(true);
    expect(bundle.cards.every((c) => c.interpretationStatus === 'original_editorial_cues_not_verified')).toBe(true);
    expect(bundle.cards[0].topicQuestions.self).not.toBe(bundle.cards[0].topicCues.self);
  });

  it('committed generated bundle is in sync with the source', () => {
    expect(JSON.parse(readFileSync(GENERATED_BUNDLE, 'utf8'))).toEqual(bundle);
  });

  it('rejects a card with 7 topics', () => {
    const broken = structuredClone(raw);
    delete broken[3].topics.career;
    expect(() => migrateSource(broken, themes)).toThrow();
  });

  it('rejects duplicate / missing ids', () => {
    const b = structuredClone(bundle);
    b.cards[10].id = 10;
    const r = validateBundle(b);
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toMatch(/duplicate id/);
    expect(r.errors.join('\n')).toMatch(/card 11: missing/);
  });

  it('rejects a missing devanagari name other than #65', () => {
    const b = structuredClone(bundle);
    b.cards[0].names.devanagari = null;
    expect(validateBundle(b).errors.join('\n')).toMatch(/card 1: devanagari/);
  });

  it('rejects mixed source versions', () => {
    const broken = structuredClone(raw);
    broken[0].contentVersion = '1.1';
    expect(() => detectSourceVersion(broken)).toThrow(/Mixed/);
  });

  it('chain: v1 bundle keeps Stage A shape; v2 adds author theme classification', () => {
    const v1 = migrateSourceToV1(raw);
    expect(v1.schemaVersion).toBe(1);
    expect(bundle.schemaVersion).toBe(2);
    expect(bundle.migrations).toEqual(['leela-package-cells-1.2-draft', 'philosophical-themes-1.0']);
    expect(bundle.classifications.philosophicalThemes.status).toBe('author_classification_not_canonical');
    const { philosophicalThemes: _t, ...rest } = bundle.cards[0];
    expect(rest).toEqual(v1.cards[0]);
  });

  it('assigns every cell exactly one philosophical theme', () => {
    const theme = (id: number) => bundle.cards[id - 1].philosophicalThemes;
    expect(bundle.cards.every((c) => c.philosophicalThemes.length === 1)).toBe(true);
    expect(theme(1)).toEqual(['identity_illusion']);
    expect(theme(54)).toEqual(['knowledge_discipline']);
    expect(theme(68)).toEqual(['higher_states_liberation']);
    expect(theme(72)).toEqual(['three_gunas']);
    const counts = new Map<string, number>();
    for (const c of bundle.cards) counts.set(c.philosophicalThemes[0], (counts.get(c.philosophicalThemes[0]) ?? 0) + 1);
    expect([...counts.values()].reduce((a, b) => a + b, 0)).toBe(72);
    expect(counts.size).toBe(8);
  });

  it('rejects a classification with a missing or duplicated cell', () => {
    const v1 = migrateSourceToV1(raw);
    const missing = structuredClone(themes); missing.themes[0].cells = [1, 2, 6, 7, 44];
    expect(() => migrateBundleV1toV2(v1, missing)).toThrow(/misses cells: 55/);
    const dup = structuredClone(themes); dup.themes[1].cells.push(1);
    expect(() => migrateBundleV1toV2(v1, dup)).toThrow(/several themes: 1/);
    const canon = structuredClone(themes); canon.status = 'canonical';
    expect(() => migrateBundleV1toV2(v1, canon)).toThrow();
  });
});
