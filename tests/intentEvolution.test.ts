import { afterEach, describe, expect, it, vi } from 'vitest';
import Dexie from 'dexie';
import { content, boardRules } from '../src/content';
import { openDb } from '../src/db/db';
import {
  addIntermediateIntent, createSession, endSession, exportData, finishParticipantJourney, importData, loadSession,
  pauseSession, recordCell, recordRoll, resumeSession, setFinalIntent, startSession, updateParticipant, voidEvent,
} from '../src/db/repo';
import { finalIntentValidity, journeyCompletion } from '../src/domain/journeyStatus';
import { buildJourneyContext } from '../src/reports/journeyContext';
import { generateReport, isStale } from '../src/reports/store';
import { buildReportDocument } from '../src/reports/document';
import { aiContextHash, buildAiContext, isAiContextStale, serializeAiContext } from '../src/ai/contextBuilder';
import { validateIntentAnalysis } from '../src/ai/validateAnalysis';
import { INTENT_ANALYSIS_SCHEMA, INTENT_ANALYSIS_VERSION } from '../src/ai/schemas/intentEvolution';
import { buildDemoSession } from '../scripts/demo-session';
import { makeCtx } from './helpers';

const deps = { content, rules: boardRules };
const text = (blocks: unknown) => JSON.stringify(blocks);
const ok = { newIntent: 'Итог', confirmedByParticipant: true };

async function group() {
  const ctx = makeCtx();
  const { session, participants: [a, b] } = await createSession(ctx, {
    title: 'IE', mode: 'group',
    participants: [
      { displayName: 'А', initialIntent: 'Исходный А', intentCategory: 'career' },
      { displayName: 'Б', initialIntent: 'Исходный Б', intentCategory: 'self' },
    ],
  });
  await startSession(ctx, session.id);
  return { ctx, s: session.id, a, b };
}

/** A: entry 6 → 6; cell 50; 4 → 54 → arrow 68 (COMPLETED). */
async function reach68(ctx: ReturnType<typeof makeCtx>, s: string, pid: string) {
  await recordRoll(ctx, s, pid, 6);
  await recordCell(ctx, s, pid, 50);
  return recordRoll(ctx, s, pid, 4);
}

describe('Final Intent availability', () => {
  it('is refused during an active game and during a pause; intermediate stays available', async () => {
    const { ctx, s, a } = await group();
    await recordRoll(ctx, s, a.id, 6);
    await expect(setFinalIntent(ctx, s, a.id, ok)).rejects.toThrow(/после завершения пути/);
    await pauseSession(ctx, s);
    await expect(setFinalIntent(ctx, s, a.id, ok)).rejects.toThrow(/Пауза не является завершением/);
    await addIntermediateIntent(ctx, s, a.id, { newIntent: 'Уточнение на паузе', confirmedByParticipant: true });
    const b = (await loadSession(ctx, s))!;
    expect(journeyCompletion(b.events, a.id, boardRules).status).toBe('PAUSED');
  });

  it('waiting on 68 before entry is not a completion', async () => {
    const { ctx, s, a } = await group();
    await recordRoll(ctx, s, a.id, 3);
    const b = (await loadSession(ctx, s))!;
    const j = journeyCompletion(b.events, a.id, boardRules);
    expect(j.status).toBe('IN_PROGRESS');
    expect(j.ended).toBe(false);
    await expect(setFinalIntent(ctx, s, a.id, ok)).rejects.toThrow();
  });

  it('opens after reaching 68 after entry (COMPLETED), with the extended structure', async () => {
    const { ctx, s, a } = await group();
    await recordRoll(ctx, s, a.id, 6);
    await addIntermediateIntent(ctx, s, a.id, { newIntent: 'Промежуточный', confirmedByParticipant: true });
    await reach68Tail(ctx, s, a.id);
    await setFinalIntent(ctx, s, a.id, {
      newIntent: 'Финальный', reason: 'понял', insight: 'главное', answerToInitialQuestion: 'ответ',
      openQuestions: 'вопрос', nextActions: 'шаг', facilitatorComment: 'комм', confirmedByParticipant: true,
    });
    const b = (await loadSession(ctx, s))!;
    const f = b.intents.find((i) => i.kind === 'final')!;
    expect(f).toMatchObject({
      kind: 'final', moveNumber: 3, currentCell: 68, initialIntent: 'Исходный А', lastIntermediateIntent: 'Промежуточный',
      previousIntent: 'Промежуточный', newIntent: 'Финальный', reason: 'понял', insight: 'главное',
      answerToInitialQuestion: 'ответ', openQuestions: 'вопрос', nextActions: 'шаг', facilitatorComment: 'комм',
      confirmedByParticipant: true, journeyStatus: 'COMPLETED', migratedFrom: null,
    });
    // after completion intermediate refinements are closed
    await expect(addIntermediateIntent(ctx, s, a.id, ok)).rejects.toThrow(/завершён/);
  });

  it('optional content fields stay empty (nothing is auto-filled)', async () => {
    const { ctx, s, a } = await group();
    await finishParticipantJourney(ctx, s, a.id);
    await setFinalIntent(ctx, s, a.id, ok);
    const f = (await loadSession(ctx, s))!.intents[0];
    expect(f).toMatchObject({ reason: '', insight: '', answerToInitialQuestion: '', openQuestions: '', nextActions: '', facilitatorComment: '', lastIntermediateIntent: null, journeyStatus: 'INCOMPLETE' });
  });

  it('requires participant confirmation', async () => {
    const { ctx, s, a } = await group();
    await finishParticipantJourney(ctx, s, a.id);
    await expect(setFinalIntent(ctx, s, a.id, { newIntent: 'x', confirmedByParticipant: false })).rejects.toThrow(/подтвердить/);
  });
});

async function reach68Tail(ctx: ReturnType<typeof makeCtx>, s: string, pid: string) {
  await recordCell(ctx, s, pid, 50);
  await recordRoll(ctx, s, pid, 4);
}

describe('individual completion', () => {
  it('early finish: INCOMPLETE, moves refused, others continue independently', async () => {
    const { ctx, s, a, b } = await group();
    await recordRoll(ctx, s, a.id, 6);
    await finishParticipantJourney(ctx, s, a.id, 'нужно уйти');
    await expect(recordRoll(ctx, s, a.id, 3)).rejects.toThrow(/завершён досрочно/);
    await expect(finishParticipantJourney(ctx, s, a.id)).rejects.toThrow(/уже завершён/);
    // B is unaffected
    await recordRoll(ctx, s, b.id, 6);
    await recordRoll(ctx, s, b.id, 2);
    await setFinalIntent(ctx, s, a.id, ok); // A may finalize while B plays
    await expect(setFinalIntent(ctx, s, b.id, ok)).rejects.toThrow();
    const bundle = (await loadSession(ctx, s))!;
    expect(journeyCompletion(bundle.events, a.id, boardRules)).toMatchObject({ status: 'INCOMPLETE', endedBy: 'participant_finished' });
    expect(journeyCompletion(bundle.events, b.id, boardRules).status).toBe('IN_PROGRESS');
    expect(buildJourneyContext(bundle, b.id, 'participant', deps).stats.totalRolls).toBe(2);
  });

  it('a participant who reached 68 may finalize while the session is paused for the others', async () => {
    const { ctx, s, a, b } = await group();
    await reach68(ctx, s, a.id);
    await recordRoll(ctx, s, b.id, 6);
    await pauseSession(ctx, s);
    await setFinalIntent(ctx, s, a.id, ok);
    await expect(setFinalIntent(ctx, s, b.id, ok)).rejects.toThrow(/Пауза/);
  });

  it('session end makes every unfinished journey INCOMPLETE', async () => {
    const { ctx, s, a, b } = await group();
    await reach68(ctx, s, a.id);
    await recordRoll(ctx, s, b.id, 6);
    await endSession(ctx, s);
    const bundle = (await loadSession(ctx, s))!;
    expect(journeyCompletion(bundle.events, a.id, boardRules).status).toBe('COMPLETED');
    expect(journeyCompletion(bundle.events, b.id, boardRules)).toMatchObject({ status: 'INCOMPLETE', endedBy: 'session_ended' });
    await setFinalIntent(ctx, s, b.id, ok);
  });

  it('cancelling a completion: event kept, play resumes, final intent not actual, reports and AI context stale, stats recomputed; re-finish allows a new version', async () => {
    const { ctx, s, a } = await group();
    await recordRoll(ctx, s, a.id, 6);
    const fin = await finishParticipantJourney(ctx, s, a.id, 'ошибка');
    await setFinalIntent(ctx, s, a.id, { newIntent: 'Первая версия', confirmedByParticipant: true });
    const report = await generateReport(ctx, deps, s, a.id, 'facilitator');
    const before = (await loadSession(ctx, s))!;
    const aiBefore = buildAiContext(buildJourneyContext(before, a.id, 'facilitator', deps));
    expect(report.completeness).toBe('incomplete');

    await voidEvent(ctx, s, fin.id, 'нажали по ошибке');
    const after = (await loadSession(ctx, s))!;
    expect(after.events.some((e) => e.id === fin.id)).toBe(true); // original kept
    expect(journeyCompletion(after.events, a.id, boardRules).status).toBe('IN_PROGRESS');
    const v = finalIntentValidity(after.intents, after.events, a.id, boardRules);
    expect([...v.values()]).toEqual(['not_actual']);
    expect(after.intents).toHaveLength(1); // kept in history
    expect(isStale(report, after, deps)).toBe(true);
    expect(isAiContextStale(aiContextHash(aiBefore), buildAiContext(buildJourneyContext(after, a.id, 'facilitator', deps)))).toBe(true);
    const ctxAfter = buildJourneyContext(after, a.id, 'facilitator', deps);
    expect(ctxAfter.stats).toMatchObject({ cancelledCompletions: 1, cancelledEvents: 0, journeyStatus: 'IN_PROGRESS' });
    expect(ctxAfter.completeness).toBe('interim');
    expect(ctxAfter.participant.finalIntent).toBeNull();

    await recordRoll(ctx, s, a.id, 2); // play continues
    await expect(setFinalIntent(ctx, s, a.id, ok)).rejects.toThrow();
    await finishParticipantJourney(ctx, s, a.id, 'теперь правда');
    await setFinalIntent(ctx, s, a.id, { newIntent: 'Вторая версия', confirmedByParticipant: true });
    const last = (await loadSession(ctx, s))!;
    const v2 = finalIntentValidity(last.intents, last.events, a.id, boardRules);
    expect(last.intents.map((i) => [i.newIntent, v2.get(i.id)])).toEqual([['Первая версия', 'not_actual'], ['Вторая версия', 'current']]);
    expect(last.intents[1].previousIntent).toBe('Исходный А'); // a not-actual version is not the previous wording
  });

  it('cancelling a completion is refused once the session is closed', async () => {
    const { ctx, s, a } = await group();
    const fin = await finishParticipantJourney(ctx, s, a.id);
    await endSession(ctx, s);
    await expect(voidEvent(ctx, s, fin.id)).rejects.toThrow(/закрыта/);
  });
});

describe('versions, absence and immutability', () => {
  it('keeps every final version; latest is current, earlier superseded', async () => {
    const { ctx, s, a } = await group();
    await finishParticipantJourney(ctx, s, a.id);
    await setFinalIntent(ctx, s, a.id, { newIntent: 'v1', confirmedByParticipant: true });
    await setFinalIntent(ctx, s, a.id, { newIntent: 'v2', confirmedByParticipant: true });
    const b = (await loadSession(ctx, s))!;
    const v = finalIntentValidity(b.intents, b.events, a.id, boardRules);
    expect(b.intents.map((i) => [i.newIntent, v.get(i.id)])).toEqual([['v1', 'superseded'], ['v2', 'current']]);
    expect(b.intents[1].previousIntent).toBe('v1');
  });

  it('without a final intent and without refinements: unchanged, clearly marked, nothing invented', async () => {
    const { ctx, s, a } = await group();
    await recordRoll(ctx, s, a.id, 6);
    await finishParticipantJourney(ctx, s, a.id);
    const r = await generateReport(ctx, deps, s, a.id, 'participant');
    const doc = text(buildReportDocument(r, { format: 'full', target: 'screen' }));
    expect(doc).toContain('Финальный запрос не записан');
    expect(doc).toContain('Промежуточных уточнений не записано');
    expect(doc).toContain('Запрос не менялся');
    expect(doc).toContain('Intent Evolution (эволюция запроса)');
    const c = buildJourneyContext((await loadSession(ctx, s))!, a.id, 'participant', deps);
    expect(c.missing).toEqual(expect.arrayContaining(['finalIntent', 'incompleteJourney']));
    expect(c.intentEvolution).toMatchObject({ unchanged: true, intermediateCount: 0, finalVersions: 0, currentFinalId: null });
  });

  it('the initial intent never changes and legacy fields cannot be edited (single source)', async () => {
    const { ctx, s, a } = await group();
    await recordRoll(ctx, s, a.id, 6);
    await addIntermediateIntent(ctx, s, a.id, { newIntent: 'Новое 1', confirmedByParticipant: true });
    await addIntermediateIntent(ctx, s, a.id, { newIntent: 'Новое 2', confirmedByParticipant: true });
    await expect(updateParticipant(ctx, a.id, { insights: 'x' } as never)).rejects.toThrow(/insights/);
    await expect(updateParticipant(ctx, a.id, { intendedAction: 'x' } as never)).rejects.toThrow(/intendedAction/);
    await expect(updateParticipant(ctx, a.id, { initialIntent: 'x' } as never)).rejects.toThrow(/initialIntent/);
    const b = (await loadSession(ctx, s))!;
    expect(b.participants.find((p) => p.id === a.id)!.initialIntent).toBe('Исходный А');
    expect(b.intents.map((i) => i.previousIntent)).toEqual(['Исходный А', 'Новое 1']);
  });
});

describe('report kinds by journey status', () => {
  it('interim while in progress or paused, incomplete for an early finish, completed at 68', async () => {
    const { ctx, s, a, b } = await group();
    await recordRoll(ctx, s, a.id, 6);
    expect((await generateReport(ctx, deps, s, a.id, 'participant')).completeness).toBe('interim');
    await pauseSession(ctx, s);
    const paused = await generateReport(ctx, deps, s, a.id, 'participant');
    expect(paused.completeness).toBe('interim');
    expect(text(buildReportDocument(paused, { format: 'short', target: 'screen' }))).toContain('Interim Report');
    await resumeSession(ctx, s);
    await reach68Tail(ctx, s, a.id);
    const done = await generateReport(ctx, deps, s, a.id, 'participant');
    expect(done.completeness).toBe('completed');
    expect(text(buildReportDocument(done, { format: 'short', target: 'screen' }))).toContain('Completed Journey Report');
    await finishParticipantJourney(ctx, s, b.id);
    const inc = await generateReport(ctx, deps, s, b.id, 'participant');
    expect(inc.completeness).toBe('incomplete');
    expect(text(buildReportDocument(inc, { format: 'short', target: 'screen' }))).toContain('Incomplete Journey Report');
  });
});

// ---------------------------------------------------------------------------
// AI context: facts vs hypotheses, evidence references, privacy
// ---------------------------------------------------------------------------

async function demoAi(audience: 'participant' | 'facilitator') {
  const ctx = makeCtx();
  const d = await buildDemoSession(ctx);
  const bundle = (await loadSession(ctx, d.sessionId))!;
  const ai = buildAiContext(buildJourneyContext(bundle, d.anna.id, audience, deps));
  return { ...d, bundle, ai };
}

function analysis(ai: ReturnType<typeof buildAiContext>, over: Record<string, unknown> = {}) {
  const intent = ai.evidenceIndex.intents[0];
  const move = ai.evidenceIndex.moves[0];
  const part = (t: string) => ({ text: t, evidence: [{ type: 'intent', id: intent }] });
  return {
    schema: INTENT_ANALYSIS_SCHEMA, version: INTENT_ANALYSIS_VERSION,
    contextHash: aiContextHash(ai), audience: ai.audience,
    interpretation: {
      label: 'AI interpretation — hypotheses, not facts',
      hypotheses: [{
        id: 'H1', kind: 'meaning_link', statement: 'Возможно, уточнение связано с темой выбора.',
        evidence: [{ type: 'intent', id: intent }, { type: 'move', id: move }],
        confidence: 'low', insufficientEvidence: false, insufficientNote: null,
      }],
      insufficientDataNote: null,
    },
    synthesis: {
      label: 'Holistic synthesis — interpretation, not facts',
      cameWith: part('Запрос о профессии.'), journeyDevelopment: part('Путь по журналу.'),
      recurringThemes: part('Знание и дисциплина.'), recordedInsights: part('Право выбирать.'),
      understandingChange: part('Формулировка стала конкретнее.'), endingUnderstanding: part('Проверить одно направление.'),
      openQuestions: part('Разговор с родителями.'), recordedChange: 'changed',
    },
    ...over,
  };
}

describe('AI context and Intent Evolution Analysis contract', () => {
  it('separates recorded facts (A) from hypothesis (B) and synthesis (C) contracts', async () => {
    const { ai } = await demoAi('facilitator');
    expect(ai.version).toBe('1.1');
    expect(ai.intentEvolution.recordedFacts.records.map((r) => r.kind)).toEqual(['intermediate', 'final']);
    expect(ai.intentEvolution.recordedFacts.movesBefore.every((m) => m.relation === 'temporal_adjacency_only')).toBe(true);
    expect(ai.outputContract.schema).toBe(INTENT_ANALYSIS_SCHEMA);
    expect(ai.guidance.join(' ')).toMatch(/Never establish a cause of an intent change from dice rolls, cells, snakes or arrows alone/);
    expect(JSON.stringify(ai)).not.toMatch(/"interpretation"|"hypotheses"/); // no generated interpretations
    expect(validateIntentAnalysis(analysis(ai), ai)).toEqual([]);
  });

  it('rejects hypotheses resting on dice/cells only, unknown references and claimed change that was not recorded', async () => {
    const { ai } = await demoAi('facilitator');
    const a = analysis(ai);
    a.interpretation.hypotheses[0].evidence = [{ type: 'move', id: ai.evidenceIndex.moves[0] }, { type: 'card', id: '68' }];
    expect(validateIntentAnalysis(a, ai).map((i) => i.code)).toContain('mechanics_only_evidence');
    const b = analysis(ai);
    b.interpretation.hypotheses[0].evidence = [{ type: 'intent', id: 'invented-id' }];
    expect(validateIntentAnalysis(b, ai).map((i) => i.code)).toContain('unknown_reference');
    const c = analysis(ai, { contextHash: '0'.repeat(64) });
    expect(validateIntentAnalysis(c, ai).map((i) => i.code)).toContain('context_mismatch');
    const d = analysis(ai);
    (d.interpretation.hypotheses[0] as Record<string, unknown>).confidence = 'high';
    expect(validateIntentAnalysis(d, ai)[0].code).toBe('schema');
    const e = analysis(ai);
    e.interpretation.hypotheses[0].insufficientEvidence = true;
    expect(validateIntentAnalysis(e, ai).map((i) => i.code)).toContain('insufficient_without_note');
  });

  it('refuses a claimed transformation when the intent did not change', async () => {
    const { ctx, s, a } = await group();
    await recordRoll(ctx, s, a.id, 6);
    await finishParticipantJourney(ctx, s, a.id);
    await setFinalIntent(ctx, s, a.id, { newIntent: 'Исходный А', confirmedByParticipant: true }); // same wording
    const ai = buildAiContext(buildJourneyContext((await loadSession(ctx, s))!, a.id, 'facilitator', deps));
    expect(ai.intentEvolution.recordedFacts.unchanged).toBe(true);
    const x = analysis(ai);
    x.interpretation.hypotheses[0].evidence = [{ type: 'move', id: ai.evidenceIndex.moves[0] }];
    const codes = validateIntentAnalysis(x, ai).map((i) => i.code);
    expect(codes).toContain('claimed_change_not_recorded');
  });

  it('privacy: participant context holds no facilitator-only material; such references are rejected', async () => {
    const { ai: pa, bundle, anna } = await demoAi('participant');
    const s = serializeAiContext(pa);
    expect(s).not.toContain('Важный поворот'); // facilitator comment on the intermediate intent
    expect(s).not.toContain('Формулировка стала конкретной'); // facilitator comment on the final intent
    expect(s).not.toContain('долго молчала'); // facilitator-only note
    expect(s).not.toContain('боюсь разочаровать'); // private note
    expect(s).not.toContain('Борис');
    expect(pa.intentEvolution.recordedFacts.records.every((r) => r.facilitatorComment === null)).toBe(true);
    const facOnly = bundle.reflections.find((r) => r.visibility === 'facilitator' && r.participantId === anna.id)!;
    const x = analysis(pa);
    x.interpretation.hypotheses[0].evidence = [{ type: 'note', id: facOnly.id }];
    expect(validateIntentAnalysis(x, pa).map((i) => i.code)).toContain('unknown_reference');
    const { ai: fa } = await demoAi('facilitator');
    expect(serializeAiContext(fa)).toContain('Формулировка стала конкретной');
  });

  it('building reports and AI contexts makes no network requests', async () => {
    const spy = vi.fn(() => { throw new Error('network'); });
    vi.stubGlobal('fetch', spy);
    const ctx = makeCtx();
    const { sessionId, anna } = await buildDemoSession(ctx);
    const r = await generateReport(ctx, deps, sessionId, anna.id, 'facilitator');
    buildReportDocument(r, { format: 'full', target: 'pdf' });
    buildAiContext(buildJourneyContext((await loadSession(ctx, sessionId))!, anna.id, 'participant', deps));
    expect(spy).not.toHaveBeenCalled();
  });
});

afterEach(() => { vi.unstubAllGlobals(); });

// ---------------------------------------------------------------------------
// Compatibility with existing sessions (data model v2 → v3)
// ---------------------------------------------------------------------------

describe('migration of existing sessions', () => {
  async function v2Export() {
    const ctx = makeCtx();
    const d = await buildDemoSession(ctx);
    await generateReport(ctx, deps, d.sessionId, d.anna.id, 'participant');
    const v3 = JSON.parse(JSON.stringify(await exportData(ctx)));
    const anna = v3.participants.find((p: { id: string }) => p.id === d.anna.id);
    anna.insights = 'Мне важнее право выбирать.';
    anna.intendedAction = 'Пробный проект';
    anna.finalIntent = 'Выбрать одно направление и проверить его за месяц';
    const boris = v3.participants.find((p: { id: string }) => p.id === d.boris.id);
    boris.insights = 'Осознание без финального запроса';
    // Boris had no final intent in v2
    v3.intents = v3.intents.filter((i: { participantId: string; kind: string }) => !(i.participantId === d.boris.id));
    v3.events = v3.events.filter((e: { type: string }) => e.type !== 'participant_finished');
    v3.intents = v3.intents.map(({ initialIntent: _a, lastIntermediateIntent: _b, answerToInitialQuestion: _c, openQuestions: _d, nextActions: _e, journeyStatus: _f, migratedFrom: _g, ...rest }: Record<string, unknown>) => ({ ...rest, insight: '' }));
    // reports as stored by v2: old completeness and an old (local-report/1.0) context snapshot
    v3.reports = v3.reports.map((r: { structuredOutput: { context: Record<string, unknown> } } & Record<string, unknown>) => {
      const c = r.structuredOutput.context;
      delete c.journeyStatus; delete c.journeyEndedBy; delete c.intentEvolution;
      c.completeness = 'complete';
      const p = c.participant as Record<string, unknown>;
      delete p.legacy; p.insights = 'старое осознание'; p.intendedAction = '';
      c.intents = (c.intents as Record<string, unknown>[]).map(({ final: _f, sequence: _s, ...rest }) => rest);
      return { ...r, completeness: 'complete' };
    });
    return { ...v3, formatVersion: 2, d };
  }

  it('imports format 2: moves legacy fields into the confirmed final record, invents nothing', async () => {
    const { d, ...file } = await v2Export();
    const target = makeCtx();
    await importData(target, file);
    const b = (await loadSession(target, d.sessionId))!;
    const anna = b.participants.find((p) => p.id === d.anna.id)!;
    const boris = b.participants.find((p) => p.id === d.boris.id)!;
    const final = b.intents.find((i) => i.participantId === d.anna.id && i.kind === 'final')!;
    expect(final).toMatchObject({
      kind: 'final', migratedFrom: 'v2', journeyStatus: null, insight: 'Мне важнее право выбирать.', nextActions: 'Пробный проект',
      answerToInitialQuestion: '', openQuestions: '', lastIntermediateIntent: 'Понять, чего я сама хочу от работы, а не чего ждут другие',
    });
    expect(anna).toMatchObject({ insights: '', intendedAction: '', finalIntent: null }); // no duplicate source
    // no final record for Boris → no fictitious confirmation; legacy text kept read-only
    expect(b.intents.filter((i) => i.participantId === d.boris.id)).toHaveLength(0);
    expect(boris.insights).toBe('Осознание без финального запроса');
    expect(buildJourneyContext(b, d.boris.id, 'facilitator', deps).participant.legacy).toMatchObject({ insights: 'Осознание без финального запроса' });
  });

  it('upgrades a version-2 IndexedDB without losing data', async () => {
    const { d, ...file } = await v2Export();
    const name = `v2-${Math.random()}`;
    const old = new Dexie(name);
    old.version(1).stores({
      sessions: 'id, createdAt, status', participants: 'id, sessionId',
      events: 'id, sessionId, participantId, [sessionId+sequence]', reflections: 'id, sessionId, participantId, eventId',
      reports: 'id, participantId', meta: 'key',
    });
    old.version(2).stores({
      intents: 'id, sessionId, participantId, eventId', discussions: 'id, sessionId, participantId, eventId',
      reports: 'id, participantId, sessionId, [participantId+audience]',
    });
    await old.open();
    for (const t of ['sessions', 'participants', 'events', 'reflections', 'intents', 'discussions', 'reports']) {
      await old.table(t).bulkAdd(file[t]);
    }
    old.close();
    const db = openDb(name);
    const intents = await db.intents.toArray();
    expect(intents.find((i) => i.kind === 'final')).toMatchObject({ migratedFrom: 'v2', insight: 'Мне важнее право выбирать.' });
    expect((await db.reports.toArray()).every((r) => r.completeness === 'completed')).toBe(true);
    expect(await db.events.count()).toBe(file.events.length);
    expect((await db.participants.get(d.boris.id))!.insights).toBe('Осознание без финального запроса');
    // an old report snapshot (v1 context) still renders
    const r = (await db.reports.toArray())[0];
    expect(() => buildReportDocument(r, { format: 'full', target: 'screen' })).not.toThrow();
  });
});
