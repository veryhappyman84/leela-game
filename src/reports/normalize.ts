import type { ContextIntent, JourneyContext } from './journeyContext';

/**
 * Report versions are immutable snapshots. Versions created before data model v3
 * (generator local-report/1.0) lack journey status and the extended final intent;
 * this adapter fills them for display only, without inventing content: missing
 * text fields stay empty and migrated records are marked as such.
 */
export function normalizeContext(raw: JourneyContext): JourneyContext {
  if ((raw as Partial<JourneyContext>).journeyStatus !== undefined) return raw;
  const old = raw as unknown as JourneyContext & {
    completeness: 'complete' | 'interim';
    participant: JourneyContext['participant'] & { insights?: string; intendedAction?: string };
  };
  const ended = old.session.status === 'completed' || old.session.status === 'ended_early';
  const completeness = (old.completeness as string) === 'complete' ? 'completed' : ended ? 'incomplete' : 'interim';
  const journeyStatus = completeness === 'completed' ? 'COMPLETED'
    : completeness === 'incomplete' ? 'INCOMPLETE' : old.session.status === 'paused' ? 'PAUSED' : 'IN_PROGRESS';
  const finals = old.intents.filter((i) => i.kind === 'final');
  const lastFinalId = finals[finals.length - 1]?.id;
  let lastInter: string | null = null;
  const intents: ContextIntent[] = old.intents.map((i) => {
    const base = { ...i, sequence: i.sequence ?? null };
    if (i.kind === 'intermediate') { lastInter = i.next; return { ...base, final: null }; }
    return {
      ...base,
      final: {
        validity: i.id === lastFinalId ? 'current' : 'superseded',
        initialIntent: old.participant.initialIntent, lastIntermediateIntent: lastInter,
        answerToInitialQuestion: '', openQuestions: '', nextActions: '',
        journeyStatus: null, migrated: true,
      },
    };
  });
  const insights = old.participant.insights ?? '';
  const intendedAction = old.participant.intendedAction ?? '';
  const current = intents.find((i) => i.id === lastFinalId);
  const inter = intents.filter((i) => i.kind === 'intermediate');
  const latestWording = current?.next ?? inter[inter.length - 1]?.next ?? old.participant.initialIntent;
  return {
    ...old,
    completeness,
    journeyStatus,
    journeyEndedBy: completeness === 'completed' ? 'goal' : completeness === 'incomplete' ? 'session_ended' : null,
    intents,
    participant: {
      ...old.participant,
      finalIntent: current?.next ?? old.participant.finalIntent ?? null,
      legacy: insights.trim() || intendedAction.trim() ? { finalIntent: null, insights, intendedAction } : null,
    },
    intentEvolution: {
      initialIntent: old.participant.initialIntent,
      intermediateCount: inter.length,
      finalVersions: finals.length,
      currentFinalId: lastFinalId ?? null,
      latestWording,
      unchanged: latestWording.trim() === old.participant.initialIntent.trim(),
    },
  };
}
