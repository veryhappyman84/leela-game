import { z } from 'zod';
import {
  CONTENT_SCHEMA_VERSION,
  SourceCellV12,
  type Card,
  type ContentBundle,
} from './schema';

/**
 * Versioned content migrations.
 *
 * Each editorial package format gets one migration that turns the raw file into
 * the normalized ContentBundle (schemaVersion 1). New package formats add a new
 * entry here; old migrations are never edited, so every committed bundle can be
 * re-derived from its source file.
 */
export interface ContentMigration {
  /** Identifier of the source format, stored in bundle.migratedFrom. */
  id: string;
  sourceContentVersion: string;
  targetSchemaVersion: number;
  migrate(raw: unknown): ContentBundle;
}

export const DISCLAIMER_RU =
  'Редакционный черновик. Карточки, вопросы и тематические подсказки — авторский текст, ' +
  'а не перевод книги Х. Джохари и не проверенный исторический комментарий. ' +
  'Ожидает исторической и лингвистической проверки.';

const migrateSourceV12: ContentMigration = {
  id: 'leela-package-cells-1.2-draft',
  sourceContentVersion: '1.2-draft',
  targetSchemaVersion: CONTENT_SCHEMA_VERSION,
  migrate(raw) {
    const cells = z.array(SourceCellV12).parse(raw);
    const cards: Card[] = [...cells]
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
    return {
      schemaVersion: CONTENT_SCHEMA_VERSION,
      contentVersion: '1.2-draft',
      boardEdition: 'johari-72-unverified',
      verificationStatus: 'editorial_draft',
      language: 'ru',
      migratedFrom: this.id,
      disclaimer: DISCLAIMER_RU,
      cards,
    };
  },
};

export const CONTENT_MIGRATIONS: readonly ContentMigration[] = [migrateSourceV12];

export function findMigration(sourceContentVersion: string): ContentMigration {
  const m = CONTENT_MIGRATIONS.find((x) => x.sourceContentVersion === sourceContentVersion);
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

export function migrateSource(raw: unknown): ContentBundle {
  return findMigration(detectSourceVersion(raw)).migrate(raw);
}
