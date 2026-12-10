import { z } from 'zod';

/**
 * Philosophy knowledge base (Stage D4).
 *
 * Editorial draft: every entry is an own paraphrase (no quotations) with a
 * chapter/verse reference that still needs verification. Entries deepen the
 * interpretation of a cell; they never change game rules (`affectsRules: false`).
 * Harish Johari's book is the game source and is registered as reference-only.
 */

const L = z.strictObject({ ru: z.string().min(1), en: z.string().min(1) });
export const KB_ID = /^[a-z0-9._-]+$/;

export const KbSource = z.strictObject({
  id: z.string().regex(KB_ID),
  title: L,
  aliases: z.array(z.string().min(2)),
  role: z.enum(['game_source', 'additional']),
  type: z.enum(['primary_text', 'commentary', 'modern_book', 'modern_interpretation']),
  tradition: L,
  school: L.nullable(),
  legalStatus: z.enum(['public_domain_original', 'copyrighted_reference_only']),
  verificationStatus: z.enum(['needs_verification', 'verified']),
  note: L,
});
export type KbSource = z.infer<typeof KbSource>;

export const KbEntry = z.strictObject({
  id: z.string().regex(KB_ID),
  sourceId: z.string(),
  /** Chapter / verse reference as given in the source's numbering scheme. */
  reference: z.string().min(1),
  /** Philosophical school through which the passage is read. */
  school: z.string().min(1),
  /** Historical source layer: what the text says, in our own words. */
  summary: L,
  /** Modern interpretation layer: how the passage may support a facilitation question. */
  modernLink: L,
  cells: z.array(z.number().int().min(1).max(72)).min(1),
  themes: z.array(z.string()).min(1),
  keywords: z.array(z.string().min(2)),
  contentType: z.literal('own_paraphrase'),
  verificationStatus: z.enum(['needs_verification', 'verified']),
  affectsRules: z.literal(false),
});
export type KbEntry = z.infer<typeof KbEntry>;

export const KbSourcesFile = z.strictObject({
  registry: z.literal('leela-philosophy-sources'),
  version: z.string(),
  editorialStatus: z.string(),
  sources: z.array(KbSource),
});

export const KbEntriesFile = z.strictObject({
  knowledgeBase: z.literal('leela-philosophy-kb'),
  version: z.string(),
  editorialStatus: z.string(),
  entries: z.array(KbEntry),
});
