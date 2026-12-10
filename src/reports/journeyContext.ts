import type { BoardRules } from '../domain/boardRules';
import type { Card, ContentBundle, TopicKey } from '../content/schema';
import { TOPIC_KEYS } from '../content/schema';
import { computeJourney, type JourneyStats, type JourneyStep } from '../domain/analytics';
import { detectPatterns, type Patterns } from '../domain/patterns';
import { aiAllowed, inReport, pdfAllowed } from '../domain/access';
import type {
  DiscussionRecord, GameEvent, IntentRecord, Participant, Reflection, ReportAudience, Session,
} from '../domain/model';

/**
 * The single, audience-filtered view of one participant's journey.
 * Everything downstream (local report, AI context, hashes) is derived from it,
 * so nothing outside it can leak into a report.
 */

export const GENERATOR_VERSION = 'local-report/1.0';

export interface ContextSource {
  session: Session;
  participants: readonly Participant[];
  events: readonly GameEvent[];
  reflections: readonly Reflection[];
  intents: readonly IntentRecord[];
  discussions: readonly DiscussionRecord[];
}

export interface ContextNote {
  id: string;
  eventId: string | null;
  sequence: number | null;
  authorRole: 'player' | 'facilitator';
  text: string;
  visibility: Reflection['visibility'];
  createdAt: string;
  aiAllowed: boolean;
  pdfAllowed: boolean;
}

export interface ContextIntent {
  id: string;
  eventId: string;
  kind: IntentRecord['kind'];
  at: string;
  moveNumber: number;
  cell: number | null;
  previous: string;
  next: string;
  reason: string;
  insight: string;
  /** Only in the facilitator audience. */
  facilitatorComment: string | null;
}

export interface VisitedCard {
  id: number;
  devanagari: string | null;
  iast: string;
  ru: string;
  level: number;
  philosophicalThemes: string[];
  coreMeaning: string;
  reflectionQuestion: string;
  /** Question + editorial cue for the intent category and confirmed discussion topics. */
  topics: { topic: TopicKey; question: string; cue: string; source: 'intent' | 'discussion' }[];
  visits: number;
  symbolicOnly: boolean;
  verificationStatus: string;
}

export interface JourneyContext {
  generatorVersion: string;
  audience: ReportAudience;
  session: {
    id: string; title: string; mode: Session['mode']; status: Session['status'];
    createdAt: string; startedAt: string | null; endedAt: string | null;
    boardEdition: string; rulesVersion: string; contentVersion: string;
    participantCount: number;
  };
  participant: {
    id: string; displayName: string;
    initialIntent: string; intentCategory: Participant['intentCategory'];
    finalIntent: string | null;
    insights: string; intendedAction: string;
    consent: { externalLLM: boolean; sharing: boolean; reportExport: boolean };
  };
  completeness: 'complete' | 'interim';
  steps: JourneyStep[];
  cancelled: { eventId: string; sequence: number; at: string; voidEventId: string }[];
  lifecycle: { eventId: string; sequence: number; at: string; type: GameEvent['type'] }[];
  intents: ContextIntent[];
  notes: ContextNote[];
  visitedCards: VisitedCard[];
  stats: JourneyStats;
  patterns: Patterns;
  content: {
    contentVersion: string;
    verificationStatus: string;
    classificationVersion: string;
    classificationStatus: string;
    themes: { key: string; ru: string }[];
    rulesStatus: BoardRules['status'];
    disclaimer: string;
  };
  missing: string[];
}

export interface ContextDeps {
  content: ContentBundle;
  rules: BoardRules;
}

export function buildJourneyContext(src: ContextSource, participantId: string, audience: ReportAudience, deps: ContextDeps): JourneyContext {
  const { session } = src;
  const participant = src.participants.find((p) => p.id === participantId);
  if (!participant || participant.sessionId !== session.id) throw new Error('Participant not in session');
  const cls = deps.content.classifications.philosophicalThemes;
  const ownEvents = src.events.filter((e) => e.participantId === participantId || e.participantId === null);
  const ownIntents = src.intents.filter((i) => i.participantId === participantId);
  const journey = computeJourney({
    session, participant, events: ownEvents, intents: ownIntents,
    discussions: src.discussions.filter((d) => d.participantId === participantId),
    rules: deps.rules, cards: deps.content.cards, themeKeys: cls.themes.map((t) => t.key),
  });
  const patterns = detectPatterns(journey, ownIntents);
  const seqOf = new Map(src.events.map((e) => [e.id, e.sequence]));
  const ids = session.participantIds;

  const notes: ContextNote[] = src.reflections
    .filter((r) => inReport(r, audience, participantId, ids))
    .map((r) => ({
      id: r.id, eventId: r.eventId, sequence: r.eventId ? seqOf.get(r.eventId) ?? null : null,
      authorRole: r.authorRole, text: r.text, visibility: r.visibility, createdAt: r.createdAt,
      aiAllowed: aiAllowed(r, audience, participantId, ids),
      pdfAllowed: pdfAllowed(r, audience, participantId, ids),
    }))
    .sort((a, b) => (a.sequence ?? Infinity) - (b.sequence ?? Infinity) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));

  const intents: ContextIntent[] = [...ownIntents]
    .sort((a, b) => (seqOf.get(a.eventId) ?? 0) - (seqOf.get(b.eventId) ?? 0))
    .map((i) => ({
      id: i.id, eventId: i.eventId, kind: i.kind, at: i.createdAt, moveNumber: i.moveNumber, cell: i.currentCell,
      previous: i.previousIntent, next: i.newIntent, reason: i.reason, insight: i.insight,
      facilitatorComment: audience === 'facilitator' ? i.facilitatorComment : null,
    }));

  const own = src.events.filter((e) => e.participantId === participantId);
  const voids = own.filter((e) => e.type === 'void');
  const cancelled = voids.map((v) => {
    const target = own.find((e) => e.id === v.supersedesEventId)!;
    return { eventId: target.id, sequence: target.sequence, at: target.timestampUTC, voidEventId: v.id };
  });

  const lifecycle = src.events.filter((e) => e.participantId === null)
    .map((e) => ({ eventId: e.id, sequence: e.sequence, at: e.timestampUTC, type: e.type }));

  const visitedCards = buildVisitedCards(journey.steps, journey.stats, participant, deps.content.cards);
  const complete = journey.stats.journeyComplete;

  const missing: string[] = [];
  if (journey.steps.length === 0) missing.push('noMoves');
  if (!complete) missing.push('incomplete');
  if (!participant.finalIntent) missing.push('finalIntent');
  if (Object.values(participant.initialRatings).every((v) => v === null)) missing.push('assessmentBefore');
  if (Object.values(participant.finalRatings).every((v) => v === null)) missing.push('assessmentAfter');
  if (journey.steps.some((s) => s.gameplayCells.length) && journey.stats.movesWithConfirmedDiscussion === 0) missing.push('discussion');
  if (!participant.insights.trim()) missing.push('insights');
  if (deps.content.cards.some((c) => c.historicalContext === null)) missing.push('historicalContext');

  return {
    generatorVersion: GENERATOR_VERSION,
    audience,
    session: {
      id: session.id, title: session.title, mode: session.mode, status: session.status,
      createdAt: session.createdAt, startedAt: session.startedAt, endedAt: session.endedAt,
      boardEdition: session.boardEdition, rulesVersion: session.rulesVersion, contentVersion: session.contentVersion,
      participantCount: session.participantIds.length,
    },
    participant: {
      id: participant.id, displayName: participant.displayName,
      initialIntent: participant.initialIntent, intentCategory: participant.intentCategory,
      finalIntent: participant.finalIntent, insights: participant.insights, intendedAction: participant.intendedAction,
      consent: { externalLLM: participant.consentAI, sharing: participant.consentSharing, reportExport: participant.allowReportExport },
    },
    completeness: complete ? 'complete' : 'interim',
    steps: journey.steps,
    cancelled,
    lifecycle,
    intents,
    notes,
    visitedCards,
    stats: journey.stats,
    patterns,
    content: {
      contentVersion: deps.content.contentVersion,
      verificationStatus: deps.content.verificationStatus,
      classificationVersion: cls.version,
      classificationStatus: cls.status,
      themes: cls.themes.map(({ key, ru }) => ({ key, ru })),
      rulesStatus: deps.rules.status,
      disclaimer: deps.content.disclaimer,
    },
    missing,
  };
}

function buildVisitedCards(steps: JourneyStep[], stats: JourneyStats, p: Participant, cards: readonly Card[]): VisitedCard[] {
  const order: number[] = [];
  const discussed = new Map<number, Set<TopicKey>>();
  for (const s of steps) {
    for (const c of [...s.symbolicCells, ...s.gameplayCells]) if (!order.includes(c)) order.push(c);
    if (s.finalCell !== null) {
      const set = discussed.get(s.finalCell) ?? new Set();
      for (const t of s.discussionTopics) set.add(t);
      discussed.set(s.finalCell, set);
    }
  }
  const visits = new Map(stats.cellFrequency.map((c) => [c.key, c.count]));
  const byId = new Map(cards.map((c) => [c.id, c]));
  const intentTopic = (TOPIC_KEYS as readonly string[]).includes(p.intentCategory) ? (p.intentCategory as TopicKey) : null;
  return order.map((id) => {
    const c = byId.get(id)!;
    const topics: VisitedCard['topics'] = [];
    if (intentTopic) topics.push({ topic: intentTopic, question: c.topicQuestions[intentTopic], cue: c.topicCues[intentTopic], source: 'intent' });
    for (const t of TOPIC_KEYS) {
      if (discussed.get(id)?.has(t) && t !== intentTopic) {
        topics.push({ topic: t, question: c.topicQuestions[t], cue: c.topicCues[t], source: 'discussion' });
      }
    }
    return {
      id, devanagari: c.names.devanagari, iast: c.names.iast, ru: c.names.ru, level: c.level,
      philosophicalThemes: c.philosophicalThemes, coreMeaning: c.coreMeaning, reflectionQuestion: c.reflectionQuestion,
      topics, visits: visits.get(id) ?? 0, symbolicOnly: !visits.has(id), verificationStatus: c.verificationStatus,
    };
  });
}
