import { useEffect, useSyncExternalStore, useState } from 'react';
import { DEFAULT_STUDY_SETTINGS, IDLE_TIMER } from '../types/study';
import type { BlockSchedule, PomodoroSession, StudyRef, StudySettings, TimerState } from '../types/study';
import { putSession } from './studyDb';

/**
 * ポモドーロタイマー(アプリを開いている間だけ動く)。
 * - 状態は「終わる時刻」で持つので、画面の更新が止まっても、時間はずれない
 * - 状態は localStorage に置き、本体の窓と手前の小窓で共有する(storage イベントで、もう一方の窓に伝わる)
 * - 区間の切り替えは、終わる時刻から決まる値だけで作る → 2つの窓が同時に処理しても、同じ結果・同じ記録 id になる
 * - アプリを閉じる/スリープで動きが途切れたら、その作業は「アプリ終了で中断」として、動いていた分だけ記録する
 */

export const TIMER_KEY = 'pomodoro_state_v1';
export const SETTINGS_KEY = 'study_settings';
const ANNOUNCED_KEY = 'pomodoro_last_announced';
const STALE_MS = 45_000; // この時間、どの窓も動いていなければ「アプリが閉じられていた」とみなす
const HEARTBEAT_MS = 10_000;
const MIN_RECORD_MS = 60_000; // これより短い中断は、記録しない

const clampInt = (v: unknown, lo: number, hi: number, fb: number): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : fb;
};

/** 実行ファイル名(英数字・_・-・. の .exe)だけを残す。小文字にそろえ、重複と多すぎるものは除く */
export function cleanExeNames(list: unknown[]): string[] {
  const out = new Set<string>();
  for (const raw of list) {
    const n = String(raw).trim().toLowerCase();
    if (/^[a-z0-9_.-]{1,64}.exe$/.test(n)) out.add(n);
  }
  return [...out].slice(0, 20);
}

/** 'HH:MM'(0:00〜23:59)だけを通す。それ以外は、既定値 */
export function cleanTime(v: unknown, fallback: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v ?? '').trim());
  if (!m) return fallback;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h <= 23 && min <= 59 ? `${String(h).padStart(2, '0')}:${m[2]}` : fallback;
}

export function normalizeSchedule(raw: Partial<BlockSchedule> | null | undefined): BlockSchedule {
  const d = DEFAULT_STUDY_SETTINGS.blockSchedule;
  const days = Array.isArray(raw?.days) ? [...new Set(raw.days.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))].sort() : d.days;
  return { enabled: raw?.enabled === true, start: cleanTime(raw?.start, d.start), end: cleanTime(raw?.end, d.end), days };
}

export function normalizeSettings(raw: Partial<StudySettings> | null | undefined): StudySettings {
  const d = DEFAULT_STUDY_SETTINGS;
  return {
    workMin: clampInt(raw?.workMin, 1, 180, d.workMin),
    shortBreakMin: clampInt(raw?.shortBreakMin, 1, 60, d.shortBreakMin),
    longBreakMin: clampInt(raw?.longBreakMin, 1, 120, d.longBreakMin),
    cyclesBeforeLong: clampInt(raw?.cyclesBeforeLong, 2, 12, d.cyclesBeforeLong),
    autoStartNext: typeof raw?.autoStartNext === 'boolean' ? raw.autoStartNext : d.autoStartNext,
    sound: typeof raw?.sound === 'boolean' ? raw.sound : d.sound,
    notify: typeof raw?.notify === 'boolean' ? raw.notify : d.notify,
    blockEnabled: typeof raw?.blockEnabled === 'boolean' ? raw.blockEnabled : d.blockEnabled,
    blockMode: raw?.blockMode === 'always' ? 'always' : 'work',
    blockNames: Array.isArray(raw?.blockNames) ? cleanExeNames(raw.blockNames) : d.blockNames,
    blockSchedule: normalizeSchedule(raw?.blockSchedule),
  };
}

export function loadSettings(): StudySettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return normalizeSettings(raw ? (JSON.parse(raw) as Partial<StudySettings>) : null);
  } catch {
    return normalizeSettings(null);
  }
}

export function saveSettings(s: StudySettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(normalizeSettings(s)));
    window.dispatchEvent(new Event('study-settings-changed'));
  } catch {
    /* 保存できなくても、画面では使える */
  }
}

// ---------------- 純粋な状態の計算 ----------------

const ms = (min: number): number => min * 60_000;

export function remainingAt(s: TimerState, now: number): number {
  if (s.phase === 'idle') return 0;
  return s.paused ? s.remainingMs : Math.max(0, s.endsAt - now);
}

/** 作業区間で、実際に作業した時間(一時停止中は進まない) */
export function actualMsAt(s: TimerState, now: number): number {
  return Math.max(0, Math.min(s.plannedMs, s.plannedMs - remainingAt(s, now)));
}

export function isRunning(s: TimerState): boolean {
  return s.phase !== 'idle' && !s.paused;
}

export interface StartOptions {
  label: string;
  ref?: StudyRef;
  taskId?: string;
}

export function startWork(prev: TimerState, o: StartOptions, now: number, st: StudySettings): TimerState {
  const plannedMs = ms(st.workMin);
  return {
    phase: 'work',
    plannedMs,
    endsAt: now + plannedMs,
    paused: false,
    remainingMs: plannedMs,
    cycle: prev.phase === 'idle' ? 0 : prev.cycle,
    isLong: false,
    sessionId: `s-${now}`,
    label: o.label,
    ref: o.ref,
    taskId: o.taskId,
    lastSeenAt: now,
  };
}

export function pauseTimer(s: TimerState, now: number): TimerState {
  if (!isRunning(s)) return s;
  return { ...s, paused: true, remainingMs: Math.max(0, s.endsAt - now), lastSeenAt: now };
}

export function resumeTimer(s: TimerState, now: number): TimerState {
  if (s.phase === 'idle' || !s.paused) return s;
  const fresh = s.remainingMs === s.plannedMs; // 開始待ちから始めるとき
  return {
    ...s,
    paused: false,
    endsAt: now + s.remainingMs,
    sessionId: s.phase === 'work' && fresh ? `s-${now}` : s.sessionId,
    lastSeenAt: now,
  };
}

function sessionStartMs(s: TimerState): number {
  const n = Number(s.sessionId.slice(2));
  return Number.isFinite(n) && n > 0 ? n : s.endsAt - s.plannedMs;
}

function makeSession(s: TimerState, endedAtMs: number, actualMs: number, completed: boolean, interrupted?: PomodoroSession['interrupted']): PomodoroSession {
  const rec: PomodoroSession = {
    id: s.sessionId,
    startedAt: new Date(sessionStartMs(s)).toISOString(),
    endedAt: new Date(endedAtMs).toISOString(),
    plannedMin: Math.round(s.plannedMs / 60_000),
    actualMin: Math.round(actualMs / 6_000) / 10,
    completed,
    label: s.label,
  };
  if (interrupted) rec.interrupted = interrupted;
  if (s.ref) rec.ref = s.ref;
  if (s.taskId) rec.taskId = s.taskId;
  return rec;
}

export interface Transition {
  next: TimerState;
  record?: PomodoroSession;
  finished?: 'work' | 'break' | 'stale';
}

/** 止めた(利用者の操作)。作業が1分以上なら、中断として記録する */
export function stopTimer(s: TimerState, now: number): Transition {
  if (s.phase === 'work') {
    const actual = actualMsAt(s, now);
    if (actual >= MIN_RECORD_MS) {
      return { next: IDLE_TIMER, record: makeSession(s, now, actual, false, 'stopped') };
    }
  }
  return { next: IDLE_TIMER };
}

/** 休憩を飛ばして、次の作業をすぐ始める */
export function skipBreak(s: TimerState, now: number, st: StudySettings): TimerState {
  if (s.phase !== 'break') return s;
  const plannedMs = ms(st.workMin);
  return {
    ...s,
    phase: 'work',
    plannedMs,
    endsAt: now + plannedMs,
    paused: false,
    remainingMs: plannedMs,
    cycle: s.isLong ? 0 : s.cycle,
    isLong: false,
    sessionId: `s-${now}`,
    lastSeenAt: now,
  };
}

/** どの窓も動いていなかった(アプリが閉じられていた)ときの後始末 */
export function resolveStale(s: TimerState, now: number): Transition | null {
  if (!isRunning(s) || now - s.lastSeenAt <= STALE_MS) return null;
  if (s.phase === 'work') {
    const actual = actualMsAt(s, s.lastSeenAt);
    const record = actual >= MIN_RECORD_MS ? makeSession(s, s.lastSeenAt, actual, false, 'app-closed') : undefined;
    return { next: IDLE_TIMER, record, finished: 'stale' };
  }
  return { next: IDLE_TIMER, finished: 'stale' };
}

/** 区間が終わる時刻に達していたら、次の区間へ進める。2つの窓が処理しても、同じ結果になる */
export function completeIfDue(s: TimerState, now: number, st: StudySettings): Transition | null {
  if (!isRunning(s) || now < s.endsAt) return null;

  if (s.phase === 'work') {
    const record = makeSession(s, s.endsAt, s.plannedMs, true);
    const cycle = s.cycle + 1;
    const isLong = cycle % st.cyclesBeforeLong === 0;
    const breakMs = ms(isLong ? st.longBreakMin : st.shortBreakMin);
    const next: TimerState = {
      ...s,
      phase: 'break',
      plannedMs: breakMs,
      cycle,
      isLong,
      sessionId: '',
      endsAt: st.autoStartNext ? s.endsAt + breakMs : 0,
      paused: !st.autoStartNext,
      remainingMs: breakMs,
      lastSeenAt: now,
    };
    return { next, record, finished: 'work' };
  }

  // 休憩が終わった → 次の作業
  const workMs = ms(st.workMin);
  const next: TimerState = {
    ...s,
    phase: 'work',
    plannedMs: workMs,
    cycle: s.isLong ? 0 : s.cycle,
    isLong: false,
    sessionId: st.autoStartNext ? `s-${s.endsAt}` : '',
    endsAt: st.autoStartNext ? s.endsAt + workMs : 0,
    paused: !st.autoStartNext,
    remainingMs: workMs,
    lastSeenAt: now,
  };
  return { next, finished: 'break' };
}

export function formatClock(msLeft: number): string {
  const total = Math.max(0, Math.ceil(msLeft / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

// ---------------- 状態の保存と共有 ----------------

function validState(raw: unknown): TimerState | null {
  const r = raw as Partial<TimerState> | null;
  if (!r || (r.phase !== 'idle' && r.phase !== 'work' && r.phase !== 'break')) return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    phase: r.phase,
    plannedMs: num(r.plannedMs),
    endsAt: num(r.endsAt),
    paused: Boolean(r.paused),
    remainingMs: num(r.remainingMs),
    cycle: num(r.cycle),
    isLong: Boolean(r.isLong),
    sessionId: typeof r.sessionId === 'string' ? r.sessionId : '',
    label: typeof r.label === 'string' ? r.label : '',
    ref: r.ref,
    taskId: typeof r.taskId === 'string' ? r.taskId : undefined,
    lastSeenAt: num(r.lastSeenAt),
  };
}

function readState(): TimerState {
  try {
    const raw = localStorage.getItem(TIMER_KEY);
    return (raw && validState(JSON.parse(raw))) || IDLE_TIMER;
  } catch {
    return IDLE_TIMER;
  }
}

let current: TimerState = typeof localStorage === 'undefined' ? IDLE_TIMER : readState();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

function commit(next: TimerState): void {
  current = next;
  try {
    localStorage.setItem(TIMER_KEY, JSON.stringify(next));
  } catch {
    /* 保存できなくても、この窓では動く */
  }
  notify();
}

if (typeof window !== 'undefined') {
  // もう一方の窓が状態を変えたとき
  window.addEventListener('storage', (e) => {
    if (e.key === TIMER_KEY) {
      current = readState();
      notify();
    }
  });
}

export const getTimer = (): TimerState => current;

export function subscribeTimer(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** テスト用: 状態を直接置き換える */
export function __setTimerForTest(s: TimerState): void {
  commit(s);
}

// ---------------- 操作(画面から呼ぶ) ----------------

const save = (rec?: PomodoroSession) => {
  if (rec) void putSession(rec).catch((e) => console.error('Failed to save pomodoro session', e));
};

export function timerStart(o: StartOptions): void {
  commit(startWork(current, o, Date.now(), loadSettings()));
}

export function timerPause(): void {
  commit(pauseTimer(current, Date.now()));
}

export function timerResume(): void {
  commit(resumeTimer(current, Date.now()));
}

export function timerStop(): void {
  const t = stopTimer(current, Date.now());
  save(t.record);
  commit(t.next);
}

export function timerSkipBreak(): void {
  commit(skipBreak(current, Date.now(), loadSettings()));
}

/** いまの作業の紐づけ(解説・タスク)を変える */
export function timerRelink(o: Partial<StartOptions>): void {
  if (current.phase === 'idle') return;
  commit({ ...current, ...o });
}

// ---------------- 通知 ----------------

function beep(): void {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    [0, 0.25].forEach((delay) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.value = 0.15;
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + delay);
      osc.stop(ctx.currentTime + delay + 0.18);
    });
    window.setTimeout(() => void ctx.close(), 1000);
  } catch {
    /* 音が出なくても、画面の表示は変わる */
  }
}

export function announce(t: Transition, st: StudySettings): void {
  if (t.finished !== 'work' && t.finished !== 'break') return;
  const title = t.finished === 'work' ? '作業が終わりました' : '休憩が終わりました';
  const body =
    t.finished === 'work'
      ? `お疲れさま。${t.next.isLong ? '長い' : ''}休憩に入ります。`
      : st.autoStartNext
        ? '次の作業を始めます。'
        : '次の作業を始めるときは、タイマーの「開始」を押してください。';
  if (st.sound) beep();
  if (st.notify && typeof Notification !== 'undefined') {
    try {
      if (Notification.permission === 'granted') new Notification(title, { body });
      else if (Notification.permission === 'default') {
        void Notification.requestPermission().then((p) => {
          if (p === 'granted') new Notification(title, { body });
        });
      }
    } catch {
      /* 通知が出せなくても、音と画面で分かる */
    }
  }
}

// ---------------- 時計(動いている窓で1秒ごとに確認する) ----------------

/** 1回分の確認。isMain の窓だけが、音と通知を出す */
export function tickOnce(isMain: boolean, now: number = Date.now()): void {
  const st = loadSettings();
  for (let i = 0; i < 4; i++) {
    const stale = resolveStale(current, now);
    if (stale) {
      save(stale.record);
      commit(stale.next);
      return;
    }
    const before = current;
    const due = completeIfDue(before, now, st);
    if (!due) break;
    save(due.record);
    commit(due.next);
    // 音と通知は、先に気づいた窓が1回だけ出す(終わる時刻を目印にして、2つの窓の重複を防ぐ)。遅れて気づいたときは出さない
    if (now - before.endsAt < 8_000) {
      try {
        const key = `${before.phase}-${before.endsAt}`;
        if (localStorage.getItem(ANNOUNCED_KEY) !== key) {
          localStorage.setItem(ANNOUNCED_KEY, key);
          announce(due, st);
        }
      } catch {
        if (isMain) announce(due, st);
      }
    }
  }
  if (isRunning(current) && now - current.lastSeenAt > HEARTBEAT_MS) {
    commit({ ...current, lastSeenAt: now });
  }
}

export function useTimerEngine(isMain: boolean): void {
  useEffect(() => {
    tickOnce(isMain);
    const id = window.setInterval(() => tickOnce(isMain), 1000);
    return () => window.clearInterval(id);
  }, [isMain]);
}

export function useTimer(): TimerState {
  return useSyncExternalStore(subscribeTimer, getTimer, getTimer);
}

/** 1秒ごとに更新される「いま」の時刻(残り時間の表示用) */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}
