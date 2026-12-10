import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db/db';
import {
  addReflection, createSession, endSession, exportData, importData, loadSession, participantState,
  pauseSession, recordCell, recordRoll, resumeSession, setFinalIntent, finishParticipantJourney, startSession, updateParticipant, voidEvent,
} from '../src/db/repo';
import { sessionActiveMs } from '../src/db/time';
import { makeCtx } from './helpers';

const twoPlayers = {
  title: 'Группа', mode: 'group' as const,
  participants: [
    { displayName: 'Анна', initialIntent: 'Понять, куда двигаться в работе', intentCategory: 'career' as const },
    { displayName: 'Борис', initialIntent: 'Отношения с семьёй', intentCategory: 'relationships' as const },
  ],
};

describe('repository (IndexedDB)', () => {
  it('session survives a restart (new DB connection)', async () => {
    const name = `reload-${Math.random()}`;
    const ctx = makeCtx(name);
    const { session, participants } = await createSession(ctx, {
      title: 'Solo', mode: 'individual',
      participants: [{ displayName: 'Игрок', initialIntent: 'Запрос', intentCategory: 'self' }],
    });
    await startSession(ctx, session.id);
    await recordRoll(ctx, session.id, participants[0].id, 6);
    ctx.db.close();

    const ctx2 = { ...ctx, db: openDb(name) };
    const loaded = await loadSession(ctx2, session.id);
    expect(loaded!.session.status).toBe('active');
    expect(loaded!.events.map((e) => e.type)).toEqual(['session_started', 'roll']);
    expect(participantState(ctx2, loaded!.events, participants[0].id).position).toBe(6);
  });

  it('keeps two participants independent in a group', async () => {
    const ctx = makeCtx();
    const { session, participants: [a, b] } = await createSession(ctx, twoPlayers);
    await startSession(ctx, session.id);
    await recordRoll(ctx, session.id, a.id, 6);
    await recordRoll(ctx, session.id, b.id, 2);
    await recordRoll(ctx, session.id, a.id, 3);
    const { events } = (await loadSession(ctx, session.id))!;
    expect(participantState(ctx, events, a.id).position).toBe(9);
    expect(participantState(ctx, events, b.id).status).toBe('waiting');
    expect(events.map((e) => e.sequence)).toEqual([1, 2, 3, 4]);
  });

  it('rejects moves when not active and after a participant completes', async () => {
    const ctx = makeCtx();
    const { session, participants: [p] } = await createSession(ctx, {
      title: '', mode: 'individual', participants: [{ displayName: 'X', initialIntent: 'Y', intentCategory: 'other' }],
    });
    await expect(recordRoll(ctx, session.id, p.id, 6)).rejects.toThrow(/не активна/);
    await startSession(ctx, session.id);
    await recordRoll(ctx, session.id, p.id, 6);
    await recordCell(ctx, session.id, p.id, 66);
    await recordRoll(ctx, session.id, p.id, 2);
    await expect(recordRoll(ctx, session.id, p.id, 1)).rejects.toThrow(/завершена/);
    await pauseSession(ctx, session.id);
    await expect(recordRoll(ctx, session.id, p.id, 1)).rejects.toThrow(/пауз/);
  });

  it('void is a compensating event: original kept, route recomputed', async () => {
    const ctx = makeCtx();
    const { session, participants: [p] } = await createSession(ctx, {
      title: '', mode: 'individual', participants: [{ displayName: 'X', initialIntent: 'Y', intentCategory: 'other' }],
    });
    await startSession(ctx, session.id);
    await recordRoll(ctx, session.id, p.id, 6);
    const wrong = await recordRoll(ctx, session.id, p.id, 5);
    await voidEvent(ctx, session.id, wrong.id, 'ошибка ввода');
    await expect(voidEvent(ctx, session.id, wrong.id)).rejects.toThrow(/уже отменено/);
    await recordRoll(ctx, session.id, p.id, 1);
    const { events } = (await loadSession(ctx, session.id))!;
    expect(events.find((e) => e.id === wrong.id)).toBeDefined();
    expect(events.find((e) => e.type === 'void')!.participantId).toBe(p.id);
    expect(participantState(ctx, events, p.id).position).toBe(7);
  });

  it('marks manual override and manual cell records', async () => {
    const ctx = makeCtx();
    const { session, participants: [p] } = await createSession(ctx, {
      title: '', mode: 'individual', participants: [{ displayName: 'X', initialIntent: 'Y', intentCategory: 'other' }],
    });
    await startSession(ctx, session.id);
    await recordRoll(ctx, session.id, p.id, 6);
    const o = await recordRoll(ctx, session.id, p.id, 4, { overrideFinalCell: 20 });
    expect(o).toMatchObject({ manualOverride: true, landedCell: 10, finalCell: 20, transitionType: 'arrow' });
    const plain = await recordRoll(ctx, session.id, p.id, 1);
    expect(plain.manualOverride).toBe(false);
    const c = await recordCell(ctx, session.id, p.id, 30);
    expect(c).toMatchObject({ manualOverride: true, transitionType: 'manual_position', fromCell: 21 });
  });

  it('excludes pauses from active time; early end is explicitly incomplete', async () => {
    const ctx = makeCtx();
    const { session, participants: [p] } = await createSession(ctx, {
      title: '', mode: 'individual', participants: [{ displayName: 'X', initialIntent: 'Y', intentCategory: 'other' }],
    });
    await startSession(ctx, session.id);
    ctx.tick(60_000);
    await pauseSession(ctx, session.id);
    ctx.tick(600_000);
    await resumeSession(ctx, session.id);
    ctx.tick(30_000);
    const ev = await recordRoll(ctx, session.id, p.id, 3);
    expect(ev.durationMs).toBe(30_000);
    ctx.tick(10_000);
    await endSession(ctx, session.id);
    const s = (await loadSession(ctx, session.id))!.session;
    expect(s.status).toBe('ended_early');
    expect(sessionActiveMs(s, ctx.now!())).toBe(100_000);
  });

  it('session is "completed" when every participant reached 68', async () => {
    const ctx = makeCtx();
    const { session, participants: [p] } = await createSession(ctx, {
      title: '', mode: 'individual', participants: [{ displayName: 'X', initialIntent: 'Y', intentCategory: 'other' }],
    });
    await startSession(ctx, session.id);
    await recordRoll(ctx, session.id, p.id, 6);
    await recordCell(ctx, session.id, p.id, 50);
    await recordRoll(ctx, session.id, p.id, 4);
    await endSession(ctx, session.id);
    expect((await loadSession(ctx, session.id))!.session.status).toBe('completed');
  });

  it('initial intent is immutable; final intent goes through intent records', async () => {
    const ctx = makeCtx();
    const { session, participants: [p] } = await createSession(ctx, twoPlayers);
    await expect(updateParticipant(ctx, p.id, { initialIntent: 'x' } as never)).rejects.toThrow(/initialIntent/);
    await expect(updateParticipant(ctx, p.id, { finalIntent: 'x' } as never)).rejects.toThrow(/finalIntent/);
    await startSession(ctx, session.id);
    await finishParticipantJourney(ctx, session.id, p.id, 'ушла раньше');
    await setFinalIntent(ctx, session.id, p.id, { newIntent: 'Новый взгляд', confirmedByParticipant: true });
    const { participants: [u], intents } = (await loadSession(ctx, session.id))!;
    expect(u.initialIntent).toBe('Понять, куда двигаться в работе');
    expect(u.finalIntent).toBeNull(); // legacy field is not a second source
    expect(intents.map((i) => i.newIntent)).toEqual(['Новый взгляд']);
  });

  it('reflections are linked to the right participant', async () => {
    const ctx = makeCtx();
    const { session, participants: [a, b] } = await createSession(ctx, twoPlayers);
    await startSession(ctx, session.id);
    const e = await recordRoll(ctx, session.id, a.id, 6);
    await addReflection(ctx, { sessionId: session.id, participantId: a.id, eventId: e.id, authorRole: 'player', text: 'Чувствую начало', visibility: 'group' });
    await addReflection(ctx, { sessionId: session.id, participantId: a.id, eventId: e.id, authorRole: 'facilitator', text: 'Заметка проводника', visibility: 'facilitator' });
    await expect(addReflection(ctx, { sessionId: session.id, participantId: b.id, eventId: e.id, authorRole: 'player', text: 'x', visibility: 'private' }))
      .rejects.toThrow(/не относится/);
    const { reflections } = (await loadSession(ctx, session.id))!;
    expect(reflections.map((r) => r.authorRole)).toEqual(['player', 'facilitator']);
  });

  it('export → import round-trips into an empty DB', async () => {
    const ctx = makeCtx();
    const { session, participants: [a] } = await createSession(ctx, twoPlayers);
    await startSession(ctx, session.id);
    await recordRoll(ctx, session.id, a.id, 6);
    const file = await exportData(ctx);
    const json = JSON.parse(JSON.stringify(file));
    const ctx2 = makeCtx();
    expect(await importData(ctx2, json)).toMatchObject({ sessions: 1, events: 2 });
    const loaded = (await loadSession(ctx2, session.id))!;
    expect(participantState(ctx2, loaded.events, a.id).position).toBe(6);
    await expect(importData(ctx2, json)).rejects.toThrow(/уже есть/);
  });

  it('rejects invalid imports without writing anything', async () => {
    const ctx = makeCtx();
    const { session, participants: [a] } = await createSession(ctx, twoPlayers);
    await startSession(ctx, session.id);
    await recordRoll(ctx, session.id, a.id, 6);
    const good = JSON.parse(JSON.stringify(await exportData(ctx)));
    const target = makeCtx();

    await expect(importData(target, { foo: 1 })).rejects.toThrow(/формат/);
    await expect(importData(target, { ...good, formatVersion: 99 })).rejects.toThrow(/версия/);
    const badDice = structuredClone(good); badDice.events[1].dice = 9;
    await expect(importData(target, badDice)).rejects.toThrow(/схемы/);
    const orphan = structuredClone(good); orphan.events[1].participantId = 'nobody';
    await expect(importData(target, orphan)).rejects.toThrow(/целостность/);
    expect(await target.db.sessions.count()).toBe(0);
    expect(await target.db.events.count()).toBe(0);
  });
});

describe('time helpers', () => {
  it('never reports negative durations', async () => {
    const { sessionPausedMs, formatDuration } = await import('../src/db/time');
    const s = { startedAt: '2026-01-01T10:00:10.000Z', endedAt: null, pauseIntervals: [] } as never;
    expect(sessionPausedMs(s, new Date('2026-01-01T10:00:00.000Z'))).toBe(0);
    expect(formatDuration(-5000)).toBe('0:00');
  });
});
