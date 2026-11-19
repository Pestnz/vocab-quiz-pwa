import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { PomodoroSession, StudyTask } from '../types/study';

/** 学習の記録の保存(IndexedDB。この端末だけ。GitHub には送らない) */

interface StudyDbSchema extends DBSchema {
  sessions: {
    key: string;
    value: PomodoroSession;
    indexes: { 'by-start': string };
  };
  tasks: {
    key: string;
    value: StudyTask;
    indexes: { 'by-date': string };
  };
}

const DB_NAME = 'study-log';
let dbPromise: Promise<IDBPDatabase<StudyDbSchema>> | null = null;

function getDb(): Promise<IDBPDatabase<StudyDbSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<StudyDbSchema>(DB_NAME, 1, {
      upgrade(db) {
        const s = db.createObjectStore('sessions', { keyPath: 'id' });
        s.createIndex('by-start', 'startedAt');
        const t = db.createObjectStore('tasks', { keyPath: 'id' });
        t.createIndex('by-date', 'date');
      },
    });
  }
  return dbPromise;
}

// ---------------- 作業の記録 ----------------

/** 同じ id なら上書き(2つの窓から同じ作業を記録しても、1件になる) */
export async function putSession(s: PomodoroSession): Promise<void> {
  const db = await getDb();
  await db.put('sessions', s);
}

/** 開始が [fromIso, toIso) の記録 */
export async function listSessions(fromIso: string, toIso: string): Promise<PomodoroSession[]> {
  const db = await getDb();
  const all = await db.getAllFromIndex('sessions', 'by-start', IDBKeyRange.bound(fromIso, toIso, false, true));
  return all.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

export async function listAllSessions(): Promise<PomodoroSession[]> {
  const db = await getDb();
  return (await db.getAll('sessions')).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

export async function deleteSession(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('sessions', id);
}

// ---------------- タスク ----------------

export async function putTask(t: StudyTask): Promise<void> {
  const db = await getDb();
  await db.put('tasks', t);
}

export async function deleteTask(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('tasks', id);
}

export async function listAllTasks(): Promise<StudyTask[]> {
  const db = await getDb();
  return (await db.getAll('tasks')).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function listTasksOn(date: string): Promise<StudyTask[]> {
  const db = await getDb();
  return (await db.getAllFromIndex('tasks', 'by-date', date)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
