import { z } from 'zod';

/**
 * The eight thematic topics. Every card carries exactly one reflection
 * question and one interpretation cue per topic (72 × 8 = 576 of each).
 */
export const TOPIC_KEYS = [
  'self',
  'purpose',
  'relationships',
  'career',
  'abundance',
  'emotions',
  'spirituality',
  'decisions',
] as const;
export type TopicKey = (typeof TOPIC_KEYS)[number];

export const TOPIC_LABELS_RU: Record<TopicKey, string> = {
  self: 'Представление о себе',
  purpose: 'Предназначение',
  relationships: 'Отношения и границы',
  career: 'Работа и самореализация',
  abundance: 'Ресурсы и деньги',
  emotions: 'Эмоции',
  spirituality: 'Духовные ценности',
  decisions: 'Жизненный выбор',
};

export const CELL_COUNT = 72;
export const LEVEL_COUNT = 8;
export const CELLS_PER_LEVEL = 9;

const nonEmpty = z.string().trim().min(1);

/** Exactly the eight topic keys, each a non-empty string. */
const topicRecord = z.strictObject(
  Object.fromEntries(TOPIC_KEYS.map((k) => [k, nonEmpty])) as Record<TopicKey, typeof nonEmpty>,
);

/**
 * Schema of the raw editorial package file `cells.json` (contentVersion 1.2-draft).
 * Strict: unknown fields are an error, so format drift is noticed.
 */
export const SourceCellV12 = z.strictObject({
  id: z.number().int().min(1).max(CELL_COUNT),
  level: z.number().int().min(1).max(LEVEL_COUNT),
  sanskrit: nonEmpty.nullable(),
  iast: nonEmpty,
  ru: nonEmpty,
  coreMeaning: nonEmpty,
  reflectionQuestion: nonEmpty,
  topics: topicRecord,
  historicalContext: nonEmpty.nullable(),
  verificationStatus: z.literal('editorial_draft'),
  source: z.url(),
  topicInterpretations: topicRecord,
  interpretationStatus: z.literal('original_editorial_cues_not_verified'),
  contentVersion: z.literal('1.2-draft'),
  facilitatorProtocol: nonEmpty,
});
export type SourceCellV12 = z.infer<typeof SourceCellV12>;

export const VerificationStatus = z.enum(['editorial_draft', 'under_review', 'verified']);

/** Normalized card, bundle v1 shape. */
export const CardBase = z.strictObject({
  id: z.number().int().min(1).max(CELL_COUNT),
  level: z.number().int().min(1).max(LEVEL_COUNT),
  names: z.strictObject({
    devanagari: nonEmpty.nullable(),
    iast: nonEmpty,
    ru: nonEmpty,
  }),
  coreMeaning: nonEmpty,
  reflectionQuestion: nonEmpty,
  /** Reflection questions — one per topic. */
  topicQuestions: topicRecord,
  /** Original editorial interpretation cues — NOT verified historical commentary. */
  topicCues: topicRecord,
  /** Pending historical review; null until verified text exists. */
  historicalContext: nonEmpty.nullable(),
  facilitatorProtocol: nonEmpty,
  verificationStatus: VerificationStatus,
  interpretationStatus: nonEmpty,
  source: z.url(),
});
export type CardBase = z.infer<typeof CardBase>;

/** Bundle v1 (Stage A/B): cards without classifications. Kept for the migration chain. */
export const ContentBundleV1 = z.strictObject({
  schemaVersion: z.literal(1),
  contentVersion: nonEmpty,
  boardEdition: nonEmpty,
  verificationStatus: VerificationStatus,
  language: z.literal('ru'),
  migratedFrom: nonEmpty,
  disclaimer: nonEmpty,
  cards: z.array(CardBase),
});
export type ContentBundleV1 = z.infer<typeof ContentBundleV1>;

export const THEME_KEY = z.string().regex(/^[a-z_]+$/);

/** Source file of the author's philosophical theme classification. */
export const ThemeClassificationSource = z.strictObject({
  classification: z.literal('philosophical-themes'),
  version: nonEmpty,
  status: z.literal('author_classification_not_canonical'),
  note: nonEmpty,
  themes: z.array(z.strictObject({
    key: THEME_KEY,
    ru: nonEmpty,
    en: nonEmpty,
    cells: z.array(z.number().int().min(1).max(CELL_COUNT)).min(1),
  })).min(1),
});
export type ThemeClassificationSource = z.infer<typeof ThemeClassificationSource>;

/** Card used by the application (bundle v2). */
export const Card = CardBase.extend({
  /** Keys of the author's (non-canonical) philosophical themes for this cell. */
  philosophicalThemes: z.array(THEME_KEY).min(1),
});
export type Card = z.infer<typeof Card>;

export const CONTENT_SCHEMA_VERSION = 2;

export const ContentBundle = z.strictObject({
  schemaVersion: z.literal(CONTENT_SCHEMA_VERSION),
  contentVersion: nonEmpty,
  boardEdition: nonEmpty,
  verificationStatus: VerificationStatus,
  language: z.literal('ru'),
  /** Applied migrations, oldest first. */
  migrations: z.array(nonEmpty).min(1),
  disclaimer: nonEmpty,
  classifications: z.strictObject({
    philosophicalThemes: z.strictObject({
      version: nonEmpty,
      status: z.literal('author_classification_not_canonical'),
      note: nonEmpty,
      themes: z.array(z.strictObject({ key: THEME_KEY, ru: nonEmpty, en: nonEmpty })),
    }),
  }),
  cards: z.array(Card),
});
export type ContentBundle = z.infer<typeof ContentBundle>;
