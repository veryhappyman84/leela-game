import {
  CELL_COUNT,
  CELLS_PER_LEVEL,
  ContentBundle,
  LEVEL_COUNT,
  TOPIC_KEYS,
  type Card,
} from './schema';

export interface ValidationReport {
  ok: boolean;
  errors: string[];
  warnings: string[];
  stats: {
    cards: number;
    questions: number;
    cues: number;
    missingDevanagari: number[];
    pendingHistoricalContext: number;
  };
}

/** Cards that, per DEVELOPER.md §0, must keep a null Devanagari name until verified. */
export const EXPECTED_NULL_DEVANAGARI = [65];

/**
 * Full content gate: schema + semantic checks.
 * Never throws; returns a report so the CLI and tests can print every problem at once.
 */
export function validateBundle(input: unknown): ValidationReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const parsed = ContentBundle.safeParse(input);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push(`schema: ${issue.path.join('.')}: ${issue.message}`);
    }
    return {
      ok: false,
      errors,
      warnings,
      stats: { cards: 0, questions: 0, cues: 0, missingDevanagari: [], pendingHistoricalContext: 0 },
    };
  }
  const { cards } = parsed.data;
  errors.push(...checkCards(cards));

  const missingDevanagari = cards.filter((c) => c.names.devanagari === null).map((c) => c.id);
  for (const id of missingDevanagari) {
    if (!EXPECTED_NULL_DEVANAGARI.includes(id)) errors.push(`card ${id}: devanagari name is missing`);
  }
  for (const id of EXPECTED_NULL_DEVANAGARI) {
    if (!missingDevanagari.includes(id)) {
      warnings.push(`card ${id}: devanagari name is present but was expected to stay null pending verification`);
    }
  }
  const pendingHistoricalContext = cards.filter((c) => c.historicalContext === null).length;
  if (parsed.data.verificationStatus !== 'verified') {
    warnings.push(
      `content ${parsed.data.contentVersion} is "${parsed.data.verificationStatus}": not for release as authoritative content`,
    );
  }

  const themeKeys = new Set(parsed.data.classifications.philosophicalThemes.themes.map((t) => t.key));
  for (const c of cards) {
    for (const k of c.philosophicalThemes) if (!themeKeys.has(k)) errors.push(`card ${c.id}: unknown theme "${k}"`);
  }
  if (parsed.data.classifications.philosophicalThemes.status !== 'author_classification_not_canonical') {
    errors.push('philosophical themes must be labelled as an author classification');
  }

  const questions = cards.reduce((n, c) => n + Object.keys(c.topicQuestions).length, 0);
  const cues = cards.reduce((n, c) => n + Object.keys(c.topicCues).length, 0);
  if (questions !== CELL_COUNT * TOPIC_KEYS.length) errors.push(`expected 576 questions, got ${questions}`);
  if (cues !== CELL_COUNT * TOPIC_KEYS.length) errors.push(`expected 576 cues, got ${cues}`);

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: { cards: cards.length, questions, cues, missingDevanagari, pendingHistoricalContext },
  };
}

function checkCards(cards: Card[]): string[] {
  const errors: string[] = [];
  if (cards.length !== CELL_COUNT) errors.push(`expected ${CELL_COUNT} cards, got ${cards.length}`);

  const seen = new Set<number>();
  for (const c of cards) {
    if (seen.has(c.id)) errors.push(`card ${c.id}: duplicate id`);
    seen.add(c.id);
    const expectedLevel = Math.floor((c.id - 1) / CELLS_PER_LEVEL) + 1;
    if (c.level !== expectedLevel) errors.push(`card ${c.id}: level ${c.level}, expected ${expectedLevel}`);
    for (const k of TOPIC_KEYS) {
      if (c.topicQuestions[k] === c.topicCues[k]) {
        errors.push(`card ${c.id}: question and cue for "${k}" are identical`);
      }
    }
  }
  for (let id = 1; id <= CELL_COUNT; id++) if (!seen.has(id)) errors.push(`card ${id}: missing`);

  for (let level = 1; level <= LEVEL_COUNT; level++) {
    const n = cards.filter((c) => c.level === level).length;
    if (n !== CELLS_PER_LEVEL) errors.push(`level ${level}: ${n} cards, expected ${CELLS_PER_LEVEL}`);
  }
  for (let i = 1; i < cards.length; i++) {
    if (cards[i].id < cards[i - 1].id) {
      errors.push('cards are not sorted by id');
      break;
    }
  }
  return errors;
}
