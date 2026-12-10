import Dexie, { type EntityTable } from 'dexie';
import type {
  DiscussionRecord, GameEvent, IntentRecord, Participant, Reflection, Report, Session,
} from '../domain/model';
import { migrateDataV2toV3, participantV1toV2, reflectionV1toV2 } from './migrations';

export interface MetaRow {
  key: string;
  value: unknown;
}

export type LeelaDB = Dexie & {
  sessions: EntityTable<Session, 'id'>;
  participants: EntityTable<Participant, 'id'>;
  events: EntityTable<GameEvent, 'id'>;
  reflections: EntityTable<Reflection, 'id'>;
  intents: EntityTable<IntentRecord, 'id'>;
  discussions: EntityTable<DiscussionRecord, 'id'>;
  reports: EntityTable<Report, 'id'>;
  meta: EntityTable<MetaRow, 'key'>;
};

export const DB_NAME = 'leela-ai';

/**
 * IndexedDB schema. Versioned migrations: never edit an existing version();
 * add a new one with .upgrade() when the shape changes.
 */
export function openDb(name = DB_NAME): LeelaDB {
  const db = new Dexie(name) as LeelaDB;
  db.version(1).stores({
    sessions: 'id, createdAt, status',
    participants: 'id, sessionId',
    events: 'id, sessionId, participantId, [sessionId+sequence]',
    reflections: 'id, sessionId, participantId, eventId',
    reports: 'id, participantId',
    meta: 'key',
  });
  // v2 (Stage C): intents, discussion themes, report audiences, note permissions, 7-metric self-assessment.
  db.version(2)
    .stores({
      intents: 'id, sessionId, participantId, eventId',
      discussions: 'id, sessionId, participantId, eventId',
      reports: 'id, participantId, sessionId, [participantId+audience]',
    })
    .upgrade(async (tx) => {
      await tx.table('participants').toCollection().modify((p, ref) => {
        ref.value = participantV1toV2(p);
      });
      await tx.table('reflections').toCollection().modify((r, ref) => {
        ref.value = reflectionV1toV2(r);
      });
      // v1 reports had no audience/versioning (and no UI created them): archive, don't lose.
      const old = await tx.table('reports').toArray();
      if (old.length) await tx.table('meta').put({ key: 'archivedReportsV1', value: old });
      await tx.table('reports').clear();
    });
  // v3 (Intent Evolution): extended final intent, single source for insight / next actions,
  // report completeness by journey status. No index changes.
  db.version(3).upgrade(async (tx) => {
    const [sessions, participants, events, intents, reports] = await Promise.all([
      tx.table('sessions').toArray(), tx.table('participants').toArray(), tx.table('events').toArray(),
      tx.table('intents').toArray(), tx.table('reports').toArray(),
    ]);
    const d = migrateDataV2toV3({ sessions, participants, events, intents, reports });
    await tx.table('participants').bulkPut(d.participants);
    await tx.table('intents').bulkPut(d.intents);
    await tx.table('reports').bulkPut(d.reports);
    if (d.notes.length) await tx.table('meta').put({ key: 'migrationV3Notes', value: d.notes });
  });
  return db;
}
