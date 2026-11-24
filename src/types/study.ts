/**
 * 学習の記録(ポモドーロ・今日のタスク)の型。デスクトップ版だけで使い、この端末の中にだけ保存する。
 * 単語帳・日記・作文・解説・質問応対のデータの形には、一切手を加えない。
 */

/** 何についての作業か(解説の年度など)。生徒の名前などの個人情報は入れない */
export interface StudyRef {
  kind: 'explain' | 'teach' | 'vocab' | 'free';
  docId?: string; // 解説の id(kind = 'explain' のとき)
  title: string;
  year?: number;
  prefecture?: string;
}

/** 1回の作業(ポモドーロ)の記録。休憩は記録しない */
export interface PomodoroSession {
  id: string; // 's-' + 開始時刻(同じ作業を2つの窓から記録しても、1件にまとまる)
  startedAt: string; // ISO
  endedAt: string; // ISO
  plannedMin: number;
  actualMin: number; // 実際に作業した分(一時停止を除く)
  completed: boolean; // 最後まで終えた
  interrupted?: 'stopped' | 'app-closed'; // 途中で止めた / アプリが閉じられた
  label: string;
  ref?: StudyRef;
  taskId?: string;
}

export interface StudyTask {
  id: string;
  title: string;
  date: string; // この日のタスク 'YYYY-MM-DD'(持ち越すと、日付が今日に変わる)
  estimate: number; // 見積もり(ポモドーロ何回分)。0 = 見積もりなし
  done: boolean;
  doneAt?: string;
  createdAt: string;
  source: 'manual' | 'explain' | 'teach' | 'vocab';
  ref?: StudyRef;
}

export interface StudySettings {
  workMin: number;
  shortBreakMin: number;
  longBreakMin: number;
  cyclesBeforeLong: number; // 何回作業したら、長い休憩にするか
  autoStartNext: boolean; // 作業と休憩を、自動で切り替える
  sound: boolean;
  notify: boolean;
  // 集中のための、アプリの起動ブロック(デスクトップ版・Windows)
  blockEnabled: boolean;
  blockMode: 'work' | 'always'; // 作業中だけ / このアプリを開いている間ずっと
  blockNames: string[]; // 閉じる実行ファイル名(例: steam.exe)
  blockSchedule: BlockSchedule; // 時間帯でのブロック(作業中のブロックと、どちらか当てはまれば閉じる)
}

/** 時間帯でのブロック。日をまたぐ指定(22:00〜06:00)もできる */
export interface BlockSchedule {
  enabled: boolean;
  start: string; // 'HH:MM'
  end: string; // 'HH:MM'
  days: number[]; // 有効な曜日(0 = 日曜 … 6 = 土曜)。日をまたぐ指定では、開始した日の曜日
}

export const DEFAULT_STUDY_SETTINGS: StudySettings = {
  workMin: 25,
  shortBreakMin: 5,
  longBreakMin: 15,
  cyclesBeforeLong: 4,
  autoStartNext: true,
  sound: true,
  notify: true,
  blockEnabled: false, // 初期は無効。設定で自分で有効にする
  blockMode: 'work',
  blockNames: ['steam.exe', 'steamwebhelper.exe'],
  blockSchedule: { enabled: false, start: '08:00', end: '22:00', days: [0, 1, 2, 3, 4, 5, 6] },
};

export type TimerPhase = 'idle' | 'work' | 'break';

/** タイマーの状態。2つの窓(本体と小窓)で共有する(localStorage) */
export interface TimerState {
  phase: TimerPhase;
  plannedMs: number; // この区間の長さ
  endsAt: number; // 動いているとき: 終わる時刻(ms)
  paused: boolean; // 一時停止中(または、次の区間の開始待ち)
  remainingMs: number; // 一時停止中の残り(ms)
  cycle: number; // この続きで終えた作業の回数
  isLong: boolean; // 休憩が「長い休憩」か
  sessionId: string; // 作業の記録 id
  label: string;
  ref?: StudyRef;
  taskId?: string;
  lastSeenAt: number; // 動いている窓が、最後に確認した時刻(アプリ終了の検出に使う)
}

export const IDLE_TIMER: TimerState = {
  phase: 'idle',
  plannedMs: 0,
  endsAt: 0,
  paused: false,
  remainingMs: 0,
  cycle: 0,
  isLong: false,
  sessionId: '',
  label: '',
  lastSeenAt: 0,
};
