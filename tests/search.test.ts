import { describe, expect, it } from 'vitest';
import { cards } from '../src/content';
import { searchCards, normalize } from '../src/content/search';

describe('card search', () => {
  it('finds 54 by number, IAST and Russian', () => {
    expect(searchCards(cards, { query: '54' }).map((c) => c.id)).toEqual([54]);
    expect(searchCards(cards, { query: 'Bhakti' }).map((c) => c.id)).toContain(54);
    expect(searchCards(cards, { query: 'преданность' }).map((c) => c.id)).toContain(54);
  });

  it('finds by Devanagari and IAST without diacritics', () => {
    expect(searchCards(cards, { query: 'भक्ति' }).map((c) => c.id)).toContain(54);
    expect(searchCards(cards, { query: 'ahamkara' }).map((c) => c.id)).toContain(55);
    expect(normalize('Vaikuṇṭhaloka')).toBe('vaikunthaloka');
  });

  it('filters by level', () => {
    const l8 = searchCards(cards, { level: 8 });
    expect(l8).toHaveLength(9);
    expect(l8.every((c) => c.level === 8)).toBe(true);
  });

  it('extended mode searches topic cues, optionally by topic', () => {
    const q = 'обратимый шаг';
    expect(searchCards(cards, { query: q })).toHaveLength(0);
    expect(searchCards(cards, { query: q, fullText: true }).map((c) => c.id)).toContain(1);
    expect(searchCards(cards, { query: q, fullText: true, topic: 'self' }).map((c) => c.id)).not.toContain(1);
  });
});
