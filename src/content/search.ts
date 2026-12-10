import { TOPIC_KEYS, type Card, type TopicKey } from './schema';

/** Lower-case, strip IAST diacritics, ё→е; keeps Cyrillic and Devanagari intact. */
export function normalize(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-̣̱ͯ]/g, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface CardFilter {
  query?: string;
  level?: number | null;
  /** Restrict full-text matching of topic texts to this topic. */
  topic?: TopicKey | null;
  /** Also search in questions and cues (extended mode). */
  fullText?: boolean;
}

function nameFields(c: Card): string[] {
  return [c.names.ru, c.names.iast, c.names.devanagari ?? '', c.coreMeaning].map(normalize);
}

function topicFields(c: Card, topic: TopicKey | null | undefined): string[] {
  const keys = topic ? [topic] : TOPIC_KEYS;
  return keys.flatMap((k) => [c.topicQuestions[k], c.topicCues[k]]).map(normalize);
}

/**
 * Search by number (exact), Russian name, IAST (diacritics optional),
 * Devanagari; extended mode also searches topic questions and cues.
 * Number matches come first.
 */
export function searchCards(cards: readonly Card[], f: CardFilter): Card[] {
  const q = normalize(f.query ?? '');
  const byLevel = f.level ? cards.filter((c) => c.level === f.level) : [...cards];
  if (!q) return byLevel;
  if (/^\d+$/.test(q)) return byLevel.filter((c) => c.id === Number(q));
  return byLevel.filter(
    (c) => nameFields(c).some((s) => s.includes(q)) || (f.fullText && topicFields(c, f.topic).some((s) => s.includes(q))),
  );
}
