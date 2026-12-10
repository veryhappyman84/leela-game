import { describe, expect, it } from 'vitest';
import Dexie from 'dexie';
import { openDb } from '../src/db/db';
import {
  addIntermediateIntent, addReflection, createSession, endSession, exportData, importData, loadSession, recordRoll,
  setDiscussionTopics, setFinalIntent, setInitialAssessment, startSession, updateNotePermissions,
} from '../src/db/repo';
import { emptyAssessment } from '../src/domain/model';
import { makeCtx } from './helpers';

async function solo() {
  const ctx = makeCtx();
  const { session, participants: [p] } = await createSession(ctx, {
    title: 'Solo', mode: 'individual',
    participants: [{ displayName: 'Игрок', initialIntent: 'Исходный запрос', intentCategory: 'career', initialRatings: { innerPeace: 4 } }],
  });
  return { ctx, session, p };
}

describe('intent evolution', () => {
  it('records intermediate and final intents with move number, cell and previous wording', async () => {
    const { ctx, session, p } = await solo();
    await expect(addIntermediateIntent(ctx, session.id, p.id, { newIntent: 'x', confirmedByParticipant: true })).rejects.toThrow(/не начата/);
    await startSession(ctx, session.id);
    await recordRoll(ctx, session.id, p.id, 6);
    await recordRoll(ctx, session.id, p.id, 3);
    await expect(addIntermediateIntent(ctx, session.id, p.id, { newIntent: 'x', confirmedByParticipant: false })).rejects.toThrow(/подтвердить/);
    await addIntermediateIntent(ctx, session.id, p.id, { newIntent: 'Уточнённый запрос', reason: 'увидел страх', insight: 'дело не в работе', facilitatorComment: 'важный поворот', confirmedByParticipant: true });
    await recordRoll(ctx, session.id, p.id, 2);
    await addIntermediateIntent(ctx, session.id, p.id, { newIntent: 'Второе уточнение', confirmedByParticipant: true });
    await endSession(ctx, session.id);
    await setFinalIntent(ctx, session.id, p.id, { newIntent: 'Итоговый запрос', confirmedByParticipant: true });
    const b = (await loadSession(ctx, session.id))!;
    expect(b.intents.map((i) => [i.kind, i.moveNumber, i.currentCell, i.previousIntent, i.newIntent])).toEqual([
      ['intermediate', 2, 9, 'Исходный запрос', 'Уточнённый запрос'],
      ['intermediate', 3, 11, 'Уточнённый запрос', 'Второе уточнение'],
      ['final', 3, 11, 'Второе уточнение', 'Итоговый запрос'],
    ]);
    expect(b.participants[0].initialIntent).toBe('Исходный запрос');
    expect(b.participants[0].finalIntent).toBeNull();
    expect(b.events.filter((e) => e.type === 'intent_updated')).toHaveLength(2);
  });
});

describe('self-assessment', () => {
  it('stores 7 metrics with null for missing values and locks "before" after first move', async () => {
    const { ctx, session, p } = await solo();
    expect(p.initialRatings).toEqual({ ...emptyAssessment(), innerPeace: 4 });
    await setInitialAssessment(ctx, p.id, { ...emptyAssessment(), intentClarity: 3 });
    await expect(setInitialAssessment(ctx, p.id, { ...emptyAssessment(), intentClarity: 11 })).rejects.toThrow();
    await expect(setInitialAssessment(ctx, p.id, { ...emptyAssessment(), intentClarity: 0 })).rejects.toThrow();
    await startSession(ctx, session.id);
    await recordRoll(ctx, session.id, p.id, 2);
    await expect(setInitialAssessment(ctx, p.id, emptyAssessment())).rejects.toThrow(/до первого хода/);
  });
});

describe('discussion themes and note permissions', () => {
  it('discussion topics attach only to own moves; latest wins', async () => {
    const { ctx, session, p } = await solo();
    await startSession(ctx, session.id);
    const e = await recordRoll(ctx, session.id, p.id, 6);
    await setDiscussionTopics(ctx, session.id, p.id, e.id, ['career']);
    await setDiscussionTopics(ctx, session.id, p.id, e.id, ['career', 'emotions']);
    const b = (await loadSession(ctx, session.id))!;
    expect(b.discussions.map((d) => d.topics)).toEqual([['career'], ['career', 'emotions']]);
    const start = b.events.find((x) => x.type === 'session_started')!;
    await expect(setDiscussionTopics(ctx, session.id, p.id, start.id, ['self'])).rejects.toThrow();
  });

  it('widening access ("include") requires explicit author consent', async () => {
    const { ctx, session, p } = await solo();
    await startSession(ctx, session.id);
    const n = await addReflection(ctx, { sessionId: session.id, participantId: p.id, eventId: null, authorRole: 'player', text: 'личное', visibility: 'private' });
    expect(n.permissions).toEqual({ participantReport: 'default', facilitatorReport: 'default', ai: 'default', pdf: 'default' });
    const incl = { ...n.permissions, facilitatorReport: 'include' as const };
    await expect(updateNotePermissions(ctx, n.id, incl)).rejects.toThrow(/согласия автора/);
    const u = await updateNotePermissions(ctx, n.id, incl, true);
    expect(u.permissions.facilitatorReport).toBe('include');
    expect(u.text).toBe('личное');
    expect(u.permissionsUpdatedAt).not.toBeNull();
  });
});

describe('migrations', () => {
  it('upgrades a version-1 IndexedDB without losing data', async () => {
    const name = `upgrade-${Math.random()}`;
    const v1 = new Dexie(name);
    v1.version(1).stores({
      sessions: 'id, createdAt, status', participants: 'id, sessionId',
      events: 'id, sessionId, participantId, [sessionId+sequence]', reflections: 'id, sessionId, participantId, eventId',
      reports: 'id, participantId', meta: 'key',
    });
    await v1.open();
    await v1.table('participants').add({
      id: 'p1', sessionId: 's1', displayName: 'A', initialIntent: 'I', intentCategory: 'self',
      initialRatings: {}, finalIntent: null, finalRatings: {}, answerStatus: 'pending', insights: '', intendedAction: '',
      consentAI: false, consentSharing: false,
    });
    await v1.table('reflections').add({
      id: 'r1', sessionId: 's1', participantId: 'p1', eventId: null, authorRole: 'player', authorId: 'p1',
      text: 'заметка', visibility: 'group', createdAt: '2026-01-01T00:00:00.000Z',
    });
    v1.close();
    const db = openDb(name);
    const p = await db.participants.get('p1');
    const r = await db.reflections.get('r1');
    expect(p!.initialRatings).toEqual(emptyAssessment());
    expect(p!.allowReportExport).toBe(false);
    expect(r).toMatchObject({ text: 'заметка', visibility: 'group', permissions: { ai: 'default' } });
    expect(await db.intents.count()).toBe(0);
  });

  it('imports an export file of format version 1', async () => {
    const { ctx, session, p } = await solo();
    await startSession(ctx, session.id);
    await recordRoll(ctx, session.id, p.id, 6);
    await addReflection(ctx, { sessionId: session.id, participantId: p.id, eventId: null, authorRole: 'player', text: 'x', visibility: 'facilitator' });
    const v2 = JSON.parse(JSON.stringify(await exportData(ctx)));
    const v1 = {
      ...v2, formatVersion: 1, intents: undefined, discussions: undefined,
      participants: v2.participants.map(({ allowReportExport: _a, ...rest }: Record<string, unknown>) => ({ ...rest, initialRatings: { innerPeace: 0 }, finalRatings: {} })),
      reflections: v2.reflections.map(({ permissions: _p, permissionsUpdatedAt: _u, ...rest }: Record<string, unknown>) => rest),
    };
    delete v1.intents; delete v1.discussions;
    const target = makeCtx();
    const r = await importData(target, v1);
    expect(r.sessions).toBe(1);
    const b = (await loadSession(target, session.id))!;
    expect(b.participants[0].initialRatings.innerPeace).toBeNull();
    expect(b.reflections[0].permissions.pdf).toBe('default');
  });
});
