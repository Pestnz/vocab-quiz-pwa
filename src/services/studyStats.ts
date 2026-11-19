import type { PomodoroSession, StudyRef, StudyTask } from '../types/study';
import type { PracticeAttempt } from '../types/teaching';
import type { LocalExplainDoc } from '../types/explain';

/** 振り返り・タスク候補の計算(画面から切り離した、純粋な関数) */

export const dateKeyOf = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** 'YYYY-MM-DD' を、その日の正午の Date にする(夏時間などで日付がずれないように) */
const parseKey = (key: string): Date => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0);
};

export function addDays(key: string, n: number): string {
  const d = parseKey(key);
  d.setDate(d.getDate() + n);
  return dateKeyOf(d);
}

/** その日を含む週の、月曜日 */
export function weekStartKey(key: string): string {
  const d = parseKey(key);
  const dow = (d.getDay() + 6) % 7; // 月曜 = 0
  return addDays(key, -dow);
}

export const weekDays = (startKey: string): string[] => Array.from({ length: 7 }, (_, i) => addDays(startKey, i));

export const sessionDate = (s: PomodoroSession): string => dateKeyOf(new Date(s.startedAt));

export interface RefTotal {
  key: string;
  title: string;
  minutes: number;
  count: number; // 作業の回数
}

export interface WeekSummary {
  start: string;
  focusMin: number; // 作業した合計(分)
  completedCount: number; // 最後まで終えた回数
  sessionCount: number; // 中断を含む回数
  daily: Array<{ date: string; min: number }>;
  byRef: RefTotal[]; // 解説・題材ごと(多い順)
  hours: number[]; // 開始した時間帯(0〜23時)ごとの分
  activeDays: number;
}

const refKeyOf = (s: PomodoroSession): { key: string; title: string } => {
  if (s.ref?.docId) return { key: `doc:${s.ref.docId}`, title: s.ref.title || s.label || '(題名なし)' };
  const title = (s.ref?.title || s.label || 'その他').trim() || 'その他';
  return { key: `t:${title}`, title };
};

export function summarizeSessions(sessions: PomodoroSession[], startKey: string): WeekSummary {
  const days = weekDays(startKey);
  const daily = days.map((date) => ({ date, min: 0 }));
  const hours = new Array<number>(24).fill(0);
  const refs = new Map<string, RefTotal>();
  let focusMin = 0;
  let completedCount = 0;
  let sessionCount = 0;

  for (const s of sessions) {
    const di = days.indexOf(sessionDate(s));
    if (di < 0) continue;
    daily[di].min += s.actualMin;
    focusMin += s.actualMin;
    sessionCount++;
    if (s.completed) completedCount++;
    hours[new Date(s.startedAt).getHours()] += s.actualMin;
    const { key, title } = refKeyOf(s);
    const cur = refs.get(key) ?? { key, title, minutes: 0, count: 0 };
    cur.minutes += s.actualMin;
    cur.count += 1;
    refs.set(key, cur);
  }
  const round1 = (n: number) => Math.round(n * 10) / 10;
  return {
    start: startKey,
    focusMin: round1(focusMin),
    completedCount,
    sessionCount,
    daily: daily.map((d) => ({ ...d, min: round1(d.min) })),
    byRef: [...refs.values()].map((r) => ({ ...r, minutes: round1(r.minutes) })).sort((a, b) => b.minutes - a.minutes),
    hours: hours.map(round1),
    activeDays: daily.filter((d) => d.min > 0).length,
  };
}

export interface TaskWeekSummary {
  doneCount: number;
  estimatedPomodoros: number; // 見積もりのあるタスクの、見積もり合計
  actualPomodoros: number; // そのタスクの実績(最後まで終えた作業の回数)
}

export function summarizeTasks(tasks: StudyTask[], sessions: PomodoroSession[], startKey: string): TaskWeekSummary {
  const days = new Set(weekDays(startKey));
  const done = tasks.filter((t) => t.done && t.doneAt && days.has(dateKeyOf(new Date(t.doneAt))));
  const withEstimate = done.filter((t) => t.estimate > 0);
  const ids = new Set(withEstimate.map((t) => t.id));
  return {
    doneCount: done.length,
    estimatedPomodoros: withEstimate.reduce((n, t) => n + t.estimate, 0),
    actualPomodoros: sessions.filter((s) => s.completed && s.taskId && ids.has(s.taskId)).length,
  };
}

export interface TeachWeek {
  count: number;
  avgScore: number | null;
  daily: Array<{ date: string; count: number; avg: number | null }>;
}

export function summarizeTeaching(attempts: PracticeAttempt[], startKey: string): TeachWeek {
  const days = weekDays(startKey);
  const buckets = days.map(() => [] as number[]);
  let count = 0;
  const all: number[] = [];
  for (const a of attempts) {
    if (!a.answer.trim()) continue;
    const di = days.indexOf(dateKeyOf(new Date(a.createdAt)));
    if (di < 0) continue;
    count++;
    if (a.evaluation) {
      buckets[di].push(a.evaluation.score);
      all.push(a.evaluation.score);
    }
  }
  const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((n, x) => n + x, 0) / xs.length) : null);
  return {
    count,
    avgScore: avg(all),
    daily: days.map((date, i) => ({ date, count: buckets[i].length, avg: avg(buckets[i]) })),
  };
}

// ---------------- 今日のタスクの候補 ----------------

export interface TaskCandidate {
  key: string;
  title: string;
  source: StudyTask['source'];
  ref?: StudyRef;
  estimate: number;
}

export function buildCandidates(opts: {
  docs: LocalExplainDoc[];
  teachRemaining: number; // 質問応対の、今日の残り問題数
  dueCount: number; // 復習が期限切れの単語数
  existingTitles: string[]; // 今日のタスクにすでにあるもの
}): TaskCandidate[] {
  const have = new Set(opts.existingTitles.map((t) => t.trim()));
  const out: TaskCandidate[] = [];
  for (const d of opts.docs.filter((x) => x.status === 'writing')) {
    out.push({
      key: `doc:${d.id}`,
      title: `解説: ${d.title || '無題'}`,
      source: 'explain',
      ref: { kind: 'explain', docId: d.id, title: d.title || '無題', year: d.year || undefined, prefecture: d.prefecture || undefined },
      estimate: 2,
    });
  }
  if (opts.teachRemaining > 0) {
    out.push({ key: 'teach', title: `質問応対 あと${opts.teachRemaining}問`, source: 'teach', ref: { kind: 'teach', title: '質問応対' }, estimate: 1 });
  }
  if (opts.dueCount > 0) {
    out.push({ key: 'vocab', title: `単語クイズ(復習 ${opts.dueCount}語)`, source: 'vocab', ref: { kind: 'vocab', title: '単語クイズ' }, estimate: 1 });
  }
  return out.filter((c) => !have.has(c.title));
}
