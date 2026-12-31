import type { AppSettings, SentencePracticeLog, VocabDatabase } from '../types/vocab';
import type { DiaryItem } from '../types/diary';

const SETTINGS_KEY = 'vocab_app_settings';
const LOCAL_VOCAB_CACHE_KEY = 'vocab_local_cache';
const LOCAL_SENTENCE_HISTORY_KEY = 'sentence_history_local_cache';
const LOCAL_DIARY_CACHE_KEY = 'diary_local_cache';

export const DEFAULT_SETTINGS: AppSettings = {
  githubToken: '',
  repoOwner: '',
  repoName: '',
  branch: 'main',
  filePath: 'vocab.json',
  geminiApiKey: '',
  defaultLanguage: 'en',
  diaryPasswordEnabled: false,
  diaryPasswordHash: '',
};

export const getStoredSettings = (): AppSettings => {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch (e) {
    console.error('Failed to load settings from localStorage', e);
    return DEFAULT_SETTINGS;
  }
};

export const saveStoredSettings = (settings: AppSettings): void => {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch (e) {
    console.error('Failed to save settings to localStorage', e);
  }
};

export const getCachedVocab = (): VocabDatabase => {
  try {
    const raw = localStorage.getItem(LOCAL_VOCAB_CACHE_KEY);
    if (!raw) return [];
    return JSON.parse(raw);
  } catch (e) {
    console.error('Failed to read cached vocab', e);
    return [];
  }
};

export const setCachedVocab = (data: VocabDatabase): void => {
  try {
    localStorage.setItem(LOCAL_VOCAB_CACHE_KEY, JSON.stringify(data));
  } catch (e) {
    console.error('Failed to cache vocab', e);
  }
};

export const getCachedSentenceHistory = (): SentencePracticeLog[] => {
  try {
    const raw = localStorage.getItem(LOCAL_SENTENCE_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    console.error('Failed to read cached sentence history', e);
    return [];
  }
};

export const setCachedSentenceHistory = (data: SentencePracticeLog[]): void => {
  try {
    localStorage.setItem(LOCAL_SENTENCE_HISTORY_KEY, JSON.stringify(data));
  } catch (e) {
    console.error('Failed to cache sentence history', e);
  }
};

export const getCachedDiary = (): DiaryItem[] => {
  try {
    const raw = localStorage.getItem(LOCAL_DIARY_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    console.error('Failed to read cached diary', e);
    return [];
  }
};

export const setCachedDiary = (data: DiaryItem[]): void => {
  try {
    localStorage.setItem(LOCAL_DIARY_CACHE_KEY, JSON.stringify(data));
  } catch (e) {
    console.error('Failed to cache diary', e);
  }
};

// ---------------- 削除の記録と、未送信の印(同期用) ----------------

export type SyncKind = 'vocab' | 'sentence' | 'diary';

/** 種類ごとの、削除したID → 削除した日時(ISO 8601) */
export type Tombstones = Record<SyncKind, Record<string, string>>;

const TOMBSTONES_KEY = 'sync_deleted_ids_v1';
const UNSYNCED_KEY_PREFIX = 'sync_unsent_';
/** 以前の形(IDだけの一覧)。初回に引き継ぐ */
const LEGACY_DELETED_KEYS: Record<SyncKind, string> = {
  vocab: 'vocab_deleted_item_ids',
  sentence: 'sentence_deleted_log_ids',
  diary: 'diary_deleted_ids',
};
const KINDS: SyncKind[] = ['vocab', 'sentence', 'diary'];

/** 削除の記録を合わせる。同じIDは新しい日時を残す。形の合わないものは捨てる */
export function mergeTombstones(...sources: (Partial<Tombstones> | null | undefined)[]): Tombstones {
  const out: Tombstones = { vocab: {}, sentence: {}, diary: {} };
  for (const src of sources) {
    for (const kind of KINDS) {
      for (const [id, at] of Object.entries(src?.[kind] ?? {})) {
        if (typeof at === 'string' && (!Object.hasOwn(out[kind], id) || at > out[kind][id])) out[kind][id] = at;
      }
    }
  }
  return out;
}

export function getTombstones(): Tombstones {
  try {
    const raw = localStorage.getItem(TOMBSTONES_KEY);
    if (raw) return mergeTombstones(JSON.parse(raw));
    const legacy = mergeTombstones();
    const now = new Date().toISOString();
    for (const kind of KINDS) {
      const ids: unknown = JSON.parse(localStorage.getItem(LEGACY_DELETED_KEYS[kind]) ?? '[]');
      if (Array.isArray(ids)) ids.forEach((id) => (legacy[kind][String(id)] = now));
    }
    localStorage.setItem(TOMBSTONES_KEY, JSON.stringify(legacy));
    return legacy;
  } catch (e) {
    console.error('Failed to read deletion records', e);
    return mergeTombstones();
  }
}

export function addTombstones(more: Partial<Tombstones>): void {
  try {
    localStorage.setItem(TOMBSTONES_KEY, JSON.stringify(mergeTombstones(getTombstones(), more)));
  } catch (e) {
    console.error('Failed to save deletion records', e);
  }
}

/** 削除を記録する。端末の時計がずれていても、消したものの最終更新(updatedAt)より前の日時にはしない */
export const markDeleted = (kind: SyncKind, id: string, updatedAt = ''): void => {
  const now = new Date().toISOString();
  addTombstones({ [kind]: { [id]: updatedAt > now ? updatedAt : now } });
};

/** GitHub にまだ届いていない変更があるか */
export const isUnsynced = (kind: SyncKind): boolean => localStorage.getItem(UNSYNCED_KEY_PREFIX + kind) === '1';

export const setUnsynced = (kind: SyncKind, unsent: boolean): void => {
  try {
    if (unsent) localStorage.setItem(UNSYNCED_KEY_PREFIX + kind, '1');
    else localStorage.removeItem(UNSYNCED_KEY_PREFIX + kind);
  } catch (e) {
    console.error('Failed to save sync state', e);
  }
};
