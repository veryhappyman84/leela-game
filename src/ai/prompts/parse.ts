import { z } from 'zod';
import { sha256Hex } from '../../lib/sha256';

/** Versioned system prompts (prompts/*.md) → registry entries. Pure; used by the build script and tests. */

export const PromptMeta = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  title: z.string().min(1),
  output: z.string().min(1),
});

export interface PromptEntry {
  id: string;
  version: string;
  title: string;
  output: string;
  sha256: string;
  text: string;
}

export function parsePromptFile(raw: string, file: string): PromptEntry {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(raw.replace(/\r\n/g, '\n'));
  if (!m) throw new Error(`${file}: нет заголовка front matter`);
  const meta: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const parsed = PromptMeta.parse(meta);
  if (`${parsed.id}.md` !== file) throw new Error(`${file}: id «${parsed.id}» не совпадает с именем файла`);
  const text = m[2].trim() + '\n';
  return { ...parsed, sha256: sha256Hex(text), text };
}

/** id@version → sha256 of every released prompt text. A text change needs a new version. */
export type PromptLock = Record<string, string>;

export function checkLock(entries: PromptEntry[], lock: PromptLock): string[] {
  const errors: string[] = [];
  for (const e of entries) {
    const key = `${e.id}@${e.version}`;
    if (lock[key] && lock[key] !== e.sha256) errors.push(`${key}: текст изменён без повышения версии`);
  }
  return errors;
}
