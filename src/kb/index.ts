import sourcesJson from './data/sources.json';
import entriesJson from './data/entries.json';
import { KbEntriesFile, KbSourcesFile, type KbEntry, type KbSource } from './schema';

export type { KbEntry, KbSource } from './schema';

/** Max length of a paraphrase: keeps entries short and prevents reproducing source text. */
export const MAX_SUMMARY_CHARS = 320;
const QUOTE_MARKS = /[“”„]|«[^»]{60,}»|"[^"]{60,}"/;

export interface KnowledgeBase {
  version: string;
  sources: KbSource[];
  entries: KbEntry[];
  sourceById: Map<string, KbSource>;
}

/** Validates the registry and entries; returns human-readable errors. */
export function validateKb(rawSources: unknown, rawEntries: unknown, themeKeys: readonly string[]): string[] {
  const errors: string[] = [];
  const s = KbSourcesFile.safeParse(rawSources);
  const e = KbEntriesFile.safeParse(rawEntries);
  if (!s.success) errors.push(...s.error.issues.map((i) => `sources ${i.path.join('.')}: ${i.message}`));
  if (!e.success) errors.push(...e.error.issues.map((i) => `entries ${i.path.join('.')}: ${i.message}`));
  if (!s.success || !e.success) return errors;
  const sources = new Map(s.data.sources.map((x) => [x.id, x]));
  if (sources.size !== s.data.sources.length) errors.push('duplicate source ids');
  if (s.data.sources.filter((x) => x.role === 'game_source').length !== 1) errors.push('exactly one game source expected');
  const ids = new Set<string>();
  const themes = new Set(themeKeys);
  for (const x of e.data.entries) {
    if (ids.has(x.id)) errors.push(`duplicate entry id ${x.id}`);
    ids.add(x.id);
    const src = sources.get(x.sourceId);
    if (!src) errors.push(`${x.id}: unknown source ${x.sourceId}`);
    else if (src.legalStatus === 'copyrighted_reference_only') errors.push(`${x.id}: source ${src.id} is reference-only, no entries allowed`);
    for (const t of x.themes) if (!themes.has(t)) errors.push(`${x.id}: unknown theme ${t}`);
    for (const [k, v] of Object.entries({ ...x.summary, ...Object.fromEntries(Object.entries(x.modernLink).map(([l, t]) => [`m${l}`, t])) })) {
      if (v.length > MAX_SUMMARY_CHARS) errors.push(`${x.id}: ${k} longer than ${MAX_SUMMARY_CHARS} chars`);
      if (QUOTE_MARKS.test(v)) errors.push(`${x.id}: ${k} looks like a quotation`);
    }
  }
  return errors;
}

let cached: KnowledgeBase | null = null;

export function loadKb(): KnowledgeBase {
  if (cached) return cached;
  const s = KbSourcesFile.parse(sourcesJson);
  const e = KbEntriesFile.parse(entriesJson);
  cached = { version: e.version, sources: s.sources, entries: e.entries, sourceById: new Map(s.sources.map((x) => [x.id, x])) };
  return cached;
}

/** All titles and aliases: an output mentioning them without a [KB:id] marker is flagged. */
export function kbSourceNames(kb = loadKb()): string[] {
  return kb.sources.flatMap((x) => [x.title.ru, x.title.en, ...x.aliases]);
}

export { sourcesJson as rawKbSources, entriesJson as rawKbEntries };
