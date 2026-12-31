import type { AppSettings } from '../types/vocab';
import { githubSyncService, mergeLists } from './githubSync';
import type { GitHubSyncService, SyncItems } from './githubSync';
import { isUnsynced, setUnsynced } from './storage';
import type { SyncKind } from './storage';

/** 単語帳・作文履歴・日記の同期の順番待ち。1つずつ行い、待っている間の同じ種類の保存は1回にまとめる */

export interface ListSyncHost {
  getSettings: () => AppSettings;
  /** いまの一覧(必ず最新のもの) */
  getList: <K extends SyncKind>(kind: K) => SyncItems[K][];
  /** 統合した結果を、画面と端末内の控えに反映する */
  applyList: <K extends SyncKind>(kind: K, list: SyncItems[K][]) => void;
}

interface Waiting {
  messages: string[];
  promise: Promise<void>;
}

export class ListSync {
  private chain: Promise<unknown> = Promise.resolve();
  private waiting = new Map<SyncKind, Waiting>();
  private edits: Record<SyncKind, number> = { vocab: 0, sentence: 0, diary: 0 };
  private host: ListSyncHost;
  private service: GitHubSyncService;

  constructor(host: ListSyncHost, service: GitHubSyncService = githubSyncService) {
    this.host = host;
    this.service = service;
  }

  /** 端末内で変更したときに呼ぶ。GitHub に届くまで「未送信」の印を残し、失敗しても次の同期で送り直す */
  public save(kind: SyncKind, message: string): Promise<void> {
    this.edits[kind]++;
    setUnsynced(kind, true);
    return this.enqueue(kind, message);
  }

  /** 最新を取り込む。未送信の変更があれば、あわせて送る */
  public refresh(kind: SyncKind): Promise<void> {
    return this.enqueue(kind);
  }

  private enqueue(kind: SyncKind, message?: string): Promise<void> {
    const queued = this.waiting.get(kind);
    if (queued) {
      if (message) queued.messages.push(message);
      return queued.promise;
    }
    const messages = message ? [message] : [];
    const promise = this.chain.then(() => {
      this.waiting.delete(kind); // ここから先の変更は、次の回で送る
      return this.run(kind, messages);
    });
    this.waiting.set(kind, { messages, promise });
    this.chain = promise.catch(() => undefined);
    return promise;
  }

  private async run<K extends SyncKind>(kind: K, messages: string[]): Promise<void> {
    const settings = this.host.getSettings();
    if (!settings.githubToken || !settings.repoOwner || !settings.repoName) return;
    let sent = this.edits[kind];
    let message: string | null = null;
    if (messages.length > 0) {
      message = messages.length === 1 ? messages[0] : `${messages[messages.length - 1]} (+${messages.length - 1} changes)`;
    } else if (isUnsynced(kind)) {
      message = `sync(${kind}): send pending changes`;
    }
    const merged = await this.service.syncList(
      kind,
      settings,
      () => {
        sent = this.edits[kind];
        return this.host.getList(kind);
      },
      message
    );
    // 通信している間の変更を消さないよう、いまの一覧ともう一度統合する
    this.host.applyList(kind, mergeLists(kind, this.host.getList(kind), merged));
    if (message !== null && sent === this.edits[kind]) setUnsynced(kind, false);
  }
}
