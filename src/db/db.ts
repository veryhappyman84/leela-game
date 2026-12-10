import Dexie, { type EntityTable } from 'dexie';
import type { GameEvent, Participant, Reflection, Report, Session } from '../domain/model';

export interface MetaRow {
  key: string;
  value: unknown;
}

export type LeelaDB = Dexie & {
  sessions: EntityTable<Session, 'id'>;
  participants: EntityTable<Participant, 'id'>;
  events: EntityTable<GameEvent, 'id'>;
  reflections: EntityTable<Reflection, 'id'>;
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
  return db;
}
