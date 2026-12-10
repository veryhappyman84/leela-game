import { z } from 'zod';
import {
  CONTENT_SCHEMA_VERSION,
  ContentBundleV1,
  SourceCellV12,
  ThemeClassificationSource,
  type CardBase,
  type ContentBundle,
} from './schema';

/**
 * Versioned content migrations (ADR-0002).
 *
 * 1. Source migrations turn a raw editorial package file into bundle v1.
 * 2. Bundle migrations upgrade v1 → v2 → … ; each takes its own versioned input file.
 * Existing migrations are never edited, so every bundle can be re-derived from sources.
 */

export const DISCLAIMER_RU =
  'Редакционный черновик. Карточки, вопросы и тематические подсказки — авторский текст, ' +
  'а не перевод книги Х. Джохари и не проверенный исторический комментарий. ' +
  'Ожидает исторической и лингвистической проверки.';

export interface SourceMigration {
  id: string;
  sourceContentVersion: string;
  migrate(raw: unknown): ContentBundleV1;
}

const migrateSourceV12: SourceMigration = {
  id: 'leela-package-cells-1.2-draft',
  sourceContentVersion: '1.2-draft',
  migrate(raw) {
    const cells = z.array(SourceCellV12).parse(raw);
    const cards: CardBase[] = [...cells]
      .sort((a, b) => a.id - b.id)
      .map((c) => ({
        id: c.id,
        level: c.level,
        names: { devanagari: c.sanskrit, iast: c.iast, ru: c.ru },
        coreMeaning: c.coreMeaning,
        reflectionQuestion: c.reflectionQuestion,
        topicQuestions: { ...c.topics },
        topicCues: { ...c.topicInterpretations },
        historicalContext: c.historicalContext,
        facilitatorProtocol: c.facilitatorProtocol,
        verificationStatus: c.verificationStatus,
        interpretationStatus: c.interpretationStatus,
        source: c.source,
      }));
    return ContentBundleV1.parse({
      schemaVersion: 1,
      contentVersion: '1.2-draft',
      boardEdition: 'johari-72-unverified',
      verificationStatus: 'editorial_draft',
      language: 'ru',
      migratedFrom: this.id,
      disclaimer: DISCLAIMER_RU,
      cards,
    });
  },
};

export const SOURCE_MIGRATIONS: readonly SourceMigration[] = [migrateSourceV12];

/** v1 → v2: attach the author's philosophical theme classification (each cell exactly one theme). */
export function migrateBundleV1toV2(v1: ContentBundleV1, classificationRaw: unknown): ContentBundle {
  const cls = ThemeClassificationSource.parse(classificationRaw);
  const byCell = new Map<number, string[]>();
  for (const t of cls.themes) {
    for (const cell of t.cells) byCell.set(cell, [...(byCell.get(cell) ?? []), t.key]);
  }
  const missing = v1.cards.filter((c) => !byCell.has(c.id)).map((c) => c.id);
  if (missing.length) throw new Error(`Theme classification misses cells: ${missing.join(', ')}`);
  const dup = [...byCell.entries()].filter(([, ks]) => ks.length > 1).map(([c]) => c);
  if (dup.length) throw new Error(`Cells assigned to several themes: ${dup.join(', ')}`);
  const keys = cls.themes.map((t) => t.key);
  if (new Set(keys).size !== keys.length) throw new Error('Duplicate theme keys');
  return {
    schemaVersion: CONTENT_SCHEMA_VERSION,
    contentVersion: v1.contentVersion,
    boardEdition: v1.boardEdition,
    verificationStatus: v1.verificationStatus,
    language: v1.language,
    migrations: [v1.migratedFrom, `philosophical-themes-${cls.version}`],
    disclaimer: v1.disclaimer,
    classifications: {
      philosophicalThemes: {
        version: cls.version,
        status: cls.status,
        note: cls.note,
        themes: cls.themes.map(({ key, ru, en }) => ({ key, ru, en })),
      },
    },
    cards: v1.cards.map((c) => ({ ...c, philosophicalThemes: byCell.get(c.id)! })),
  };
}

export function findSourceMigration(sourceContentVersion: string): SourceMigration {
  const m = SOURCE_MIGRATIONS.find((x) => x.sourceContentVersion === sourceContentVersion);
  if (!m) throw new Error(`No content migration for source version "${sourceContentVersion}"`);
  return m;
}

/** Detects the package version from the raw file (every cell carries contentVersion). */
export function detectSourceVersion(raw: unknown): string {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('Source content must be a non-empty array');
  const versions = new Set(raw.map((c) => (c as { contentVersion?: unknown }).contentVersion));
  if (versions.size !== 1) throw new Error(`Mixed contentVersion values: ${[...versions].join(', ')}`);
  const [v] = versions;
  if (typeof v !== 'string') throw new Error('contentVersion missing');
  return v;
}

export function migrateSourceToV1(raw: unknown): ContentBundleV1 {
  return findSourceMigration(detectSourceVersion(raw)).migrate(raw);
}

/** Full chain: source cells + versioned classification → current bundle. */
export function migrateSource(rawCells: unknown, themeClassification: unknown): ContentBundle {
  return migrateBundleV1toV2(migrateSourceToV1(rawCells), themeClassification);
}
