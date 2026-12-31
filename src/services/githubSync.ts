import type { AppSettings, SentencePracticeLog, VocabItem } from '../types/vocab';
import type { DiaryItem } from '../types/diary';
import { addTombstones, getTombstones, mergeTombstones } from './storage';
import type { SyncKind, Tombstones } from './storage';

export function toBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function fromBase64Utf8(b64: string): string {
  const cleanB64 = b64.replace(/\s/g, '');
  const binary = atob(cleanB64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export interface SyncItems {
  vocab: VocabItem;
  sentence: SentencePracticeLog;
  diary: DiaryItem;
}

/** 削除の記録(端末どうしで共有する)。単語帳などのデータとは別のファイルに置く */
export const DELETED_FILE = 'deleted_ids.json';

interface DeletedFile extends Tombstones {
  schemaVersion: 1;
}

const MAX_ATTEMPTS = 5;
const RETRY_WAIT_MS = 400;

class ShaConflictError extends Error {}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const timeOf = (iso: string | undefined): number => new Date(iso ?? '').getTime() || 0;

/**
 * 削除済みか。単語と作文履歴は、一度消したら(IDを使い回さないので)戻さない。
 * 日記は同じIDで書き直せるので、消したあとに保存し直したものは残す。
 */
export function isDeleted(kind: SyncKind, item: { id: string; updatedAt?: string; createdAt: string }, tombs: Tombstones): boolean {
  if (!Object.hasOwn(tombs[kind], item.id)) return false;
  if (kind !== 'diary') return true;
  return timeOf(item.updatedAt || item.createdAt) <= timeOf(tombs.diary[item.id]);
}

/** 2つの一覧を、IDごとに統合する。同じIDは updatedAt の新しい方(作文履歴は変更がないので先にある方)を残す */
export function mergeLists<K extends SyncKind>(
  kind: K,
  local: SyncItems[K][],
  remote: SyncItems[K][],
  tombs: Tombstones = getTombstones()
): SyncItems[K][] {
  const map = new Map<string, SyncItems[K]>();
  const stamp = (i: SyncItems[K]): number => timeOf(('updatedAt' in i && i.updatedAt) || i.createdAt);
  for (const item of remote) {
    if (!isDeleted(kind, item, tombs)) map.set(item.id, item);
  }
  for (const item of local) {
    if (isDeleted(kind, item, tombs)) continue;
    const existing = map.get(item.id);
    if (!existing || (kind !== 'sentence' && stamp(item) >= stamp(existing))) map.set(item.id, item);
  }
  const list = Array.from(map.values());
  if (kind === 'diary') {
    // 日付の新しい順。同じ日付が2件あるとき(別々の端末で書いたとき)は、あとで保存した方が前
    return (list as DiaryItem[]).sort((a, b) => b.date.localeCompare(a.date) || timeOf(b.updatedAt) - timeOf(a.updatedAt)) as SyncItems[K][];
  }
  return list.sort((a, b) => timeOf(b.createdAt) - timeOf(a.createdAt));
}

/** 並び順を除いて、中身が同じか */
function sameItems(a: { id: string }[], b: { id: string }[]): boolean {
  if (a.length !== b.length) return false;
  const byId = new Map(b.map((i) => [i.id, JSON.stringify(i)]));
  return a.every((i) => byId.get(i.id) === JSON.stringify(i));
}

interface RemoteText {
  text: string;
  sha: string | null;
}

export class GitHubSyncService {
  private getHeaders(token: string): HeadersInit {
    return {
      'Authorization': `Bearer ${token.trim()}`,
      'Accept': 'application/vnd.github.v3+json',
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
  }

  private repoUrl(s: AppSettings): string {
    return `https://api.github.com/repos/${encodeURIComponent(s.repoOwner.trim())}/${encodeURIComponent(s.repoName.trim())}`;
  }

  private pathOf(kind: SyncKind, s: AppSettings): string {
    if (kind === 'vocab') return s.filePath ? s.filePath.replace(/^\/+/, '') : 'vocab.json';
    return kind === 'sentence' ? 'sentence_history.json' : 'diary.json';
  }

  private async failure(res: Response, what: string): Promise<Error> {
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    return new Error(body.message || `GitHub${what}エラー (${res.status} ${res.statusText})`);
  }

  /** ファイルを読む。無ければ sha = null。1MBを超えて中身が付いてこないときは、blob として読み直す */
  private async readFile(s: AppSettings, path: string): Promise<RemoteText> {
    const branch = encodeURIComponent(s.branch.trim() || 'main');
    const init: RequestInit = { method: 'GET', headers: this.getHeaders(s.githubToken), cache: 'no-store' };
    const res = await fetch(`${this.repoUrl(s)}/contents/${path}?ref=${branch}&_t=${Date.now()}`, init);
    if (res.status === 404) return { text: '', sha: null };
    if (!res.ok) throw await this.failure(res, '取得');
    const data = (await res.json()) as { sha: string; content?: string; size?: number };
    if (data.content) return { text: fromBase64Utf8(data.content), sha: data.sha };
    if (data.size === 0) return { text: '', sha: data.sha };

    const blob = await fetch(`${this.repoUrl(s)}/git/blobs/${data.sha}`, init);
    if (!blob.ok) throw await this.failure(blob, '取得');
    const body = (await blob.json()) as { content?: string };
    if (!body.content) throw new Error(`${path} の中身を取得できませんでした。上書きを防ぐため、同期を止めました。`);
    return { text: fromBase64Utf8(body.content), sha: data.sha };
  }

  private async writeFile(s: AppSettings, path: string, value: unknown, sha: string | null, message: string): Promise<void> {
    const res = await fetch(`${this.repoUrl(s)}/contents/${path}`, {
      method: 'PUT',
      headers: this.getHeaders(s.githubToken),
      body: JSON.stringify({
        message,
        content: toBase64Utf8(JSON.stringify(value, null, 2)),
        branch: s.branch.trim() || 'main',
        ...(sha ? { sha } : {}),
      }),
    });
    // 422 は、読んだ時点では無かったファイルが、書くときにはあった場合
    if (res.status === 409 || (res.status === 422 && !sha)) throw new ShaConflictError();
    if (!res.ok) throw await this.failure(res, '保存');
  }

  /** 読めない形のときは、空とみなさず止める(空で上書きしないため) */
  private parse(path: string, text: string): unknown {
    if (!text.trim()) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`${path} の中身が壊れていて読めません。上書きを防ぐため、同期を止めました。`);
    }
  }

  private async readList<K extends SyncKind>(kind: K, s: AppSettings): Promise<{ items: SyncItems[K][]; sha: string | null }> {
    const path = this.pathOf(kind, s);
    const file = await this.readFile(s, path);
    const data = this.parse(path, file.text);
    if (data !== null && !Array.isArray(data)) {
      throw new Error(`${path} が一覧の形になっていません。上書きを防ぐため、同期を止めました。`);
    }
    return { items: (data ?? []) as SyncItems[K][], sha: file.sha };
  }

  private async readDeleted(s: AppSettings): Promise<{ tombs: Tombstones; sha: string | null }> {
    const file = await this.readFile(s, DELETED_FILE);
    return { tombs: mergeTombstones(this.parse(DELETED_FILE, file.text) as Partial<Tombstones> | null), sha: file.sha };
  }

  /**
   * 1種類の一覧を同期する。必ず「最新を読む → 統合 → 書く」の順に行い、統合した結果を返す。
   * - message が null なら、読むだけ(GitHub には何も書かない)
   * - 一覧 → 削除の記録 の順に読み、削除の記録 → 一覧 の順に書く。
   *   こうすると、他の端末が消した直後に読んでも「一覧から消えているのに、削除の記録が無い」ことが起きない
   */
  public async syncList<K extends SyncKind>(
    kind: K,
    s: AppSettings,
    getLocal: () => SyncItems[K][],
    message: string | null
  ): Promise<SyncItems[K][]> {
    if (!s.githubToken || !s.repoOwner || !s.repoName) {
      throw new Error('GitHub設定（PAT、所有者、リポジトリ名）が未完了です。');
    }

    for (let attempt = 1; ; attempt++) {
      const remote = await this.readList(kind, s);
      const deleted = await this.readDeleted(s);
      addTombstones(deleted.tombs);
      const merged = mergeLists(kind, getLocal(), remote.items);
      if (message === null) return merged;

      try {
        const all = getTombstones();
        const isNew = (['vocab', 'sentence', 'diary'] as const).some((k) =>
          Object.keys(all[k]).some((id) => all[k][id] !== deleted.tombs[k][id])
        );
        if (isNew) {
          const file: DeletedFile = { schemaVersion: 1, ...all };
          await this.writeFile(s, DELETED_FILE, file, deleted.sha, 'sync: record deletions');
        }
        if (!sameItems(merged, remote.items)) {
          await this.writeFile(s, this.pathOf(kind, s), merged, remote.sha, message);
        }
        return merged;
      } catch (e) {
        if (!(e instanceof ShaConflictError)) throw e;
        if (attempt >= MAX_ATTEMPTS) {
          throw new Error('他の端末の保存と重なり続けたため、まだ送れていません。少し待って、もう一度同期してください。');
        }
        await wait(RETRY_WAIT_MS * attempt);
      }
    }
  }

  /**
   * GitHub PAT & リポジトリ接続テスト
   */
  public async testConnection(settings: AppSettings): Promise<{ success: boolean; message: string }> {
    const { githubToken, repoOwner, repoName } = settings;
    if (!githubToken.trim() || !repoOwner.trim() || !repoName.trim()) {
      return { success: false, message: 'トークン、所有者、リポジトリ名を入力してください。' };
    }

    try {
      const url = `https://api.github.com/repos/${encodeURIComponent(repoOwner.trim())}/${encodeURIComponent(repoName.trim())}`;
      const response = await fetch(url, {
        method: 'GET',
        headers: this.getHeaders(githubToken),
      });

      if (response.status === 200) {
        const data = await response.json();
        return {
          success: true,
          message: `接続成功: ${data.full_name} (${data.private ? 'Private' : 'Public'})`,
        };
      } else if (response.status === 401) {
        return { success: false, message: '認証エラー (401): PATの有効期限や権限(repoスコープ)を確認してください。' };
      } else if (response.status === 404) {
        return { success: false, message: 'リポジトリが見つかりません (404): 所有者名・リポジトリ名を確認してください。' };
      } else {
        return { success: false, message: `接続失敗: ステータスコード ${response.status}` };
      }
    } catch (e: unknown) {
      const err = e as Error;
      return { success: false, message: `通信エラー: ${err.message || '接続できませんでした'}` };
    }
  }
}

export const githubSyncService = new GitHubSyncService();
