import { loadKb, type KbEntry, type KnowledgeBase } from './index';

export interface KbQuery {
  cells?: readonly number[];
  themes?: readonly string[];
  text?: string;
  limit?: number;
}

export interface KbHit {
  entry: KbEntry;
  score: number;
  /** Marker the model must use to cite this entry. */
  marker: string;
  sourceTitle: string;
}

const WEIGHT = { cell: 3, theme: 2, keyword: 1 } as const;

/**
 * Deterministic offline retrieval: cell match, then theme, then keyword.
 * Ties are broken by entry id so the same query always yields the same list.
 */
export function retrieveKb(q: KbQuery, kb: KnowledgeBase = loadKb()): KbHit[] {
  const cells = new Set(q.cells ?? []);
  const themes = new Set(q.themes ?? []);
  const text = (q.text ?? '').toLowerCase();
  const hits: KbHit[] = [];
  for (const entry of kb.entries) {
    let score = 0;
    for (const c of entry.cells) if (cells.has(c)) score += WEIGHT.cell;
    for (const t of entry.themes) if (themes.has(t)) score += WEIGHT.theme;
    if (text) for (const k of entry.keywords) if (text.includes(k.toLowerCase())) score += WEIGHT.keyword;
    if (score > 0) hits.push({ entry, score, marker: `[KB:${entry.id}]`, sourceTitle: kb.sourceById.get(entry.sourceId)?.title.ru ?? entry.sourceId });
  }
  hits.sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id));
  return hits.slice(0, q.limit ?? 5);
}

/** Text block inserted into a prompt; clearly separates source layer, school and modern reading. */
export function formatKbExcerpts(hits: readonly KbHit[], locale: 'ru' | 'en' = 'ru'): string {
  if (!hits.length) return locale === 'ru' ? 'Подходящих записей базы знаний не найдено.' : 'No matching knowledge-base entries.';
  return hits.map((h) => {
    const e = h.entry;
    return locale === 'ru'
      ? `${h.marker} ${h.sourceTitle}, ${e.reference} (школа: ${e.school}; статус: ссылка не проверена; собственный пересказ)\n  Источник (пересказ): ${e.summary.ru}\n  Современная интерпретация: ${e.modernLink.ru}`
      : `${h.marker} ${h.sourceTitle}, ${e.reference} (school: ${e.school}; status: reference not verified; own paraphrase)\n  Source (paraphrase): ${e.summary.en}\n  Modern interpretation: ${e.modernLink.en}`;
  }).join('\n');
}
