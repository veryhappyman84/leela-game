import type { BoardRules } from '../domain/boardRules';
import type { Card, ContentBundle, TopicKey } from '../content/schema';
import { TOPIC_KEYS } from '../content/schema';
import { computeJourney, type JourneyStats, type JourneyStep } from '../domain/analytics';
import { detectPatterns, type Patterns } from '../domain/patterns';
import { aiAllowed, inReport, pdfAllowed } from '../domain/access';
import type {
  DiscussionRecord, GameEvent, IntentRecord, JourneyStatus, Participant, Reflection, ReportAudience, Session,
} from '../domain/model';
import { finalIntentValidity, type FinalIntentValidity } from '../domain/journeyStatus';

/**
 * The single, audience-filtered view of one participant's journey.
 * Everything downstream (local report, AI context, hashes) is derived from it,
 * so nothing outside it can leak into a report.
 */

export const GENERATOR_VERSION = 'local-report/1.1';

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
  /** Journal sequence of the intent event (reference for evidence). */
  sequence: number | null;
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
  /** Final versions only (null for intermediate records). */
  final: {
    validity: FinalIntentValidity;
    initialIntent: string;
    lastIntermediateIntent: string | null;
    answerToInitialQuestion: string;
    openQuestions: string;
    nextActions: string;
    /** Journey status when recorded; null for records migrated from data model v2. */
    journeyStatus: 'COMPLETED' | 'INCOMPLETE' | null;
    migrated: boolean;
  } | null;
}

/** Recorded Facts of Intent Evolution (part A), built deterministically. */
export interface IntentEvolutionFacts {
  initialIntent: string;
  intermediateCount: number;
  finalVersions: number;
  /** Current final intent record id, if any. */
  currentFinalId: string | null;
  /** Latest actual wording (current final, else latest intermediate, else initial). */
  latestWording: string;
  /** True when no intermediate and no current final wording differs from the initial intent. */
  unchanged: boolean;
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
    /** Current final intent wording (from the Final Intent record), if any. */
    finalIntent: string | null;
    /** Read-only data of earlier versions that could not be migrated into a confirmed record. */
    legacy: { finalIntent: string | null; insights: string; intendedAction: string } | null;
    consent: { externalLLM: boolean; sharing: boolean; reportExport: boolean };
  };
  /** Report kind: interim (in progress / paused), incomplete or completed journey. */
  completeness: 'interim' | 'incomplete' | 'completed';
  journeyStatus: JourneyStatus;
  journeyEndedBy: 'goal' | 'participant_finished' | 'session_ended' | null;
  intentEvolution: IntentEvolutionFacts;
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

  const validity = finalIntentValidity(ownIntents, src.events, participantId, deps.rules);
  const intents: ContextIntent[] = [...ownIntents]
    .sort((a, b) => (seqOf.get(a.eventId) ?? 0) - (seqOf.get(b.eventId) ?? 0))
    .map((i) => ({
      id: i.id, eventId: i.eventId, sequence: seqOf.get(i.eventId) ?? null, kind: i.kind, at: i.createdAt, moveNumber: i.moveNumber, cell: i.currentCell,
      previous: i.previousIntent, next: i.newIntent, reason: i.reason, insight: i.insight,
      facilitatorComment: audience === 'facilitator' ? i.facilitatorComment : null,
      final: i.kind === 'final' ? {
        validity: validity.get(i.id) ?? 'not_actual',
        initialIntent: i.initialIntent, lastIntermediateIntent: i.lastIntermediateIntent,
        answerToInitialQuestion: i.answerToInitialQuestion, openQuestions: i.openQuestions, nextActions: i.nextActions,
        journeyStatus: i.journeyStatus, migrated: i.migratedFrom !== null,
      } : null,
    }));
  const currentFinal = intents.find((i) => i.final?.validity === 'current') ?? null;
  const inter = intents.filter((i) => i.kind === 'intermediate');
  const latestWording = currentFinal?.next ?? inter[inter.length - 1]?.next ?? participant.initialIntent;
  const intentEvolution: IntentEvolutionFacts = {
    initialIntent: participant.initialIntent,
    intermediateCount: inter.length,
    finalVersions: intents.filter((i) => i.kind === 'final').length,
    currentFinalId: currentFinal?.id ?? null,
    latestWording,
    unchanged: latestWording.trim() === participant.initialIntent.trim(),
  };
  const legacy = participant.finalIntent || participant.insights.trim() || participant.intendedAction.trim()
    ? { finalIntent: participant.finalIntent, insights: participant.insights, intendedAction: participant.intendedAction }
    : null;

  const own = src.events.filter((e) => e.participantId === participantId);
  const voids = own.filter((e) => e.type === 'void');
  const cancelled = voids.map((v) => {
    const target = own.find((e) => e.id === v.supersedesEventId)!;
    return { eventId: target.id, sequence: target.sequence, at: target.timestampUTC, voidEventId: v.id };
  });

  const lifecycle = src.events.filter((e) => e.participantId === null)
    .map((e) => ({ eventId: e.id, sequence: e.sequence, at: e.timestampUTC, type: e.type }));

  const visitedCards = buildVisitedCards(journey.steps, journey.stats, participant, deps.content.cards);
  const js = journey.stats.journeyStatus;
  const completeness = js === 'COMPLETED' ? 'completed' : js === 'INCOMPLETE' ? 'incomplete' : 'interim';

  const missing: string[] = [];
  if (journey.steps.length === 0) missing.push('noMoves');
  if (completeness !== 'completed') missing.push(completeness === 'incomplete' ? 'incompleteJourney' : 'incomplete');
  if (!currentFinal) missing.push('finalIntent');
  if (Object.values(participant.initialRatings).every((v) => v === null)) missing.push('assessmentBefore');
  if (Object.values(participant.finalRatings).every((v) => v === null)) missing.push('assessmentAfter');
  if (journey.steps.some((s) => s.gameplayCells.length) && journey.stats.movesWithConfirmedDiscussion === 0) missing.push('discussion');
  if (!currentFinal?.insight.trim()) missing.push('insights');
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
      finalIntent: currentFinal?.next ?? null, legacy,
      consent: { externalLLM: participant.consentAI, sharing: participant.consentSharing, reportExport: participant.allowReportExport },
    },
    completeness,
    journeyStatus: js,
    journeyEndedBy: journey.stats.journeyEndedBy,
    intentEvolution,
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
