import { useEffect, useState } from 'react';
import type { BlockSchedule, StudySettings, TimerState } from '../types/study';
import { isRunning, loadSettings, useTimer } from './pomodoro';
import { getDesktopFocus, getDesktopPrefs } from './desktopBridge';

/**
 * 集中のための、アプリの起動ブロック(デスクトップ版・Windows)。
 * - 設定で有効にしたときだけ働く(初期は無効)
 * - 「作業中だけ」(タイマーの作業が動いている間)か、「このアプリを開いている間ずっと」を選べる
 * - 閉じる対象は、設定に書いた実行ファイル名(初期値は Steam: steam.exe / steamwebhelper.exe)に完全一致するプロセスだけ
 * - 一時解除(10分など)ができる。休憩中・タイマー停止中は、作業中だけのモードでは、ブロックしない
 * - 閉じた回数は、この端末の中に記録し、振り返りに出す
 */

const PAUSE_KEY = 'focus_block_pause_until';
const LOG_KEY = 'focus_block_log';
const FAILED_KEY = 'focus_block_failed';
const LOG_MAX = 300;
const HEARTBEAT_MS = 5000; // 画面側が、いまもブロック中であることを、本体側に知らせ続ける間隔

export interface BlockEvent {
  name: string;
  at: string; // ISO
}

const minutesOf = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** 時間帯の中か。開始 ≦ 時刻 < 終了。終了が開始より前なら、日をまたぐ(曜日は「開始した日」で数える)。開始 = 終了 は、空の時間帯 */
export function inSchedule(sc: BlockSchedule, nowMs: number): boolean {
  if (!sc.enabled || sc.days.length === 0) return false;
  const d = new Date(nowMs);
  const t = d.getHours() * 60 + d.getMinutes();
  const s = minutesOf(sc.start);
  const e = minutesOf(sc.end);
  if (s === e) return false;
  const today = d.getDay();
  const yesterday = (today + 6) % 7;
  if (s < e) return t >= s && t < e && sc.days.includes(today);
  return (t >= s && sc.days.includes(today)) || (t < e && sc.days.includes(yesterday));
}

export type BlockReason = 'always' | 'work' | 'schedule';

/** いまブロックすべきなら、その理由(純粋な判定)。作業中・常時・時間帯のどれかに当てはまれば閉じる */
export function blockReason(st: StudySettings, timer: TimerState, pausedUntil: number, now: number): BlockReason | null {
  if (!st.blockEnabled || st.blockNames.length === 0) return null;
  if (pausedUntil > now) return null;
  if (st.blockMode === 'always') return 'always';
  if (timer.phase === 'work' && isRunning(timer)) return 'work';
  if (inSchedule(st.blockSchedule, now)) return 'schedule';
  return null;
}

export const shouldBlock = (st: StudySettings, timer: TimerState, pausedUntil: number, now: number): boolean => blockReason(st, timer, pausedUntil, now) !== null;

export function getPausedUntil(): number {
  try {
    const n = Number(localStorage.getItem(PAUSE_KEY));
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

export function pauseBlockFor(minutes: number): void {
  try {
    if (minutes > 0) localStorage.setItem(PAUSE_KEY, String(Date.now() + minutes * 60_000));
    else localStorage.removeItem(PAUSE_KEY);
  } catch {
    /* 保存できなくても、この窓では切り替わらない(何も起きない) */
  }
  window.dispatchEvent(new Event('focus-pause-changed'));
}

/** 閉じられなかった名前(管理者権限で動いているアプリなど)。今日のタブに案内を出すために覚えておく */
export function getFailedNames(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(FAILED_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function setFailedNames(names: string[]): void {
  try {
    if (names.length > 0) localStorage.setItem(FAILED_KEY, JSON.stringify(names));
    else localStorage.removeItem(FAILED_KEY);
  } catch {
    /* 保存できなくても、ブロックは働く */
  }
  window.dispatchEvent(new Event('focus-block-log-changed'));
}

export function loadBlockLog(): BlockEvent[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LOG_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((e): e is BlockEvent => e && typeof e.name === 'string' && typeof e.at === 'string') : [];
  } catch {
    return [];
  }
}

export function appendBlockLog(e: BlockEvent): void {
  try {
    localStorage.setItem(LOG_KEY, JSON.stringify([...loadBlockLog(), e].slice(-LOG_MAX)));
  } catch {
    /* 記録できなくても、ブロックは働く */
  }
  window.dispatchEvent(new Event('focus-block-log-changed'));
}

/** [fromMs, toMs) に閉じた回数(アプリごと) */
export function countBlocks(log: BlockEvent[], fromMs: number, toMs: number): { total: number; byName: Array<{ name: string; count: number }> } {
  const by = new Map<string, number>();
  let total = 0;
  for (const e of log) {
    const t = Date.parse(e.at);
    if (!(t >= fromMs && t < toMs)) continue;
    total++;
    by.set(e.name, (by.get(e.name) ?? 0) + 1);
  }
  return { total, byName: [...by.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count) };
}

const labelOf = (name: string): string => (name === 'steam.exe' || name === 'steamwebhelper.exe' ? 'Steam' : name);

export const blockLabel = labelOf;

export interface FocusInfo {
  settings: StudySettings;
  active: boolean; // いま、ブロックが働いている
  reason: BlockReason | null; // 働いている理由
  pausedUntil: number; // 一時解除の終わる時刻(0 = 解除していない)
  failed: string[]; // 閉じられなかったアプリ
}

/** 画面の表示用: 設定・一時解除・タイマーの状態から、いまのブロックの状態を返す(読み取り専用) */
export function useFocusInfo(): FocusInfo {
  const timer = useTimer();
  const [settings, setSettings] = useState<StudySettings>(() => loadSettings());
  const [pausedUntil, setPausedUntil] = useState<number>(() => getPausedUntil());
  const [failed, setFailed] = useState<string[]>(() => getFailedNames());
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const onFailed = () => setFailed(getFailedNames());
    window.addEventListener('focus-block-log-changed', onFailed);
    const onSettings = () => setSettings(loadSettings());
    const onPause = () => setPausedUntil(getPausedUntil());
    window.addEventListener('study-settings-changed', onSettings);
    window.addEventListener('focus-pause-changed', onPause);
    window.addEventListener('storage', onSettings);
    const id = window.setInterval(() => setNow(Date.now()), 1000); // 一時解除の終わりを検出する
    return () => {
      window.removeEventListener('focus-block-log-changed', onFailed);
      window.removeEventListener('study-settings-changed', onSettings);
      window.removeEventListener('focus-pause-changed', onPause);
      window.removeEventListener('storage', onSettings);
      window.clearInterval(id);
    };
  }, []);

  return { settings, failed, pausedUntil: pausedUntil > now ? pausedUntil : 0, active: shouldBlock(settings, timer, pausedUntil, now), reason: blockReason(settings, timer, pausedUntil, now) };
}

/**
 * ブロックの本体(本体の窓で1つだけ動かす)。ブロックすべきあいだ、本体(Electron)に、名前の一覧を知らせ続ける。
 * 知らせが途切れると(アプリの異常終了など)、本体側が自動でブロックをやめる。
 */
export function useFocusBlockEngine(): { supported: boolean | null } {
  const info = useFocusInfo();
  const [supported, setSupported] = useState<boolean | null>(null);
  const namesKey = info.settings.blockNames.join(',');

  useEffect(() => {
    const api = getDesktopFocus();
    if (!api) return;
    const send = () => void api.setFocusBlock(info.active, info.settings.blockNames).then((r) => setSupported(r.supported)).catch(() => undefined);
    send();
    if (!info.active) {
      setFailedNames([]);
      return;
    }
    const id = window.setInterval(send, HEARTBEAT_MS);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info.active, namesKey]);

  useEffect(() => {
    const api = getDesktopFocus();
    if (!api) return;
    const offBlocked = api.onFocusBlocked((e) => {
      appendBlockLog(e);
      setFailedNames(getFailedNames().filter((n) => n !== e.name));
      try {
        if (loadSettings().notify && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          new Notification('集中中です', { body: `${labelOf(e.name)} を閉じました` });
        }
      } catch {
        /* 通知が出せなくても、ブロックは働く */
      }
    });
    const offTray = getDesktopPrefs()?.onTrayCommand((cmd) => {
      if (cmd === 'pause-focus') pauseBlockFor(10);
    });
    const offFailed = api.onFocusFailed((e) => {
      const cur = getFailedNames();
      if (!cur.includes(e.name)) setFailedNames([...cur, e.name]);
    });
    return () => {
      offBlocked();
      offFailed();
      offTray?.();
      setFailedNames([]);
      void api.setFocusBlock(false, []); // この画面が閉じられるとき、ブロックをやめる
    };
  }, []);

  return { supported };
}
