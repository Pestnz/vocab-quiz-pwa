import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Trash2 } from 'lucide-react';
import type { PomodoroSession, StudyTask } from '../../types/study';
import type { PracticeAttempt } from '../../types/teaching';
import { deleteSession, listAllSessions, listAllTasks } from '../../services/studyDb';
import { addDays, dateKeyOf, summarizeSessions, summarizeTasks, summarizeTeaching, weekDays, weekStartKey } from '../../services/studyStats';
import { loadAllAttempts } from '../../services/teachingStore';
import { blockLabel, countBlocks, loadBlockLog } from '../../services/focusBlock';

const DOW = ['月', '火', '水', '木', '金', '土', '日'];

const fmtMin = (m: number): string => (m >= 60 ? `${Math.floor(m / 60)}時間${Math.round(m % 60)}分` : `${Math.round(m)}分`);

/** 横に並べた棒グラフ(値の最大を100%に) */
const Bars: React.FC<{ items: Array<{ label: string; value: number; sub?: string }>; color: string; height?: number }> = ({ items, color, height = 90 }) => {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <div className="flex items-end gap-1.5" style={{ height: height + 34 }}>
      {items.map((it) => (
        <div key={it.label} className="flex-1 min-w-0 flex flex-col items-center justify-end gap-1" title={`${it.label}: ${it.sub ?? it.value}`}>
          <span className="text-[10px] text-slate-400 h-3">{it.value > 0 ? it.sub ?? Math.round(it.value) : ''}</span>
          <div className={`w-full rounded-t ${color}`} style={{ height: Math.max(it.value > 0 ? 3 : 0, (it.value / max) * height) }} />
          <span className="text-[10px] text-slate-500">{it.label}</span>
        </div>
      ))}
    </div>
  );
};

const Card: React.FC<{ label: string; value: string; sub?: string }> = ({ label, value, sub }) => (
  <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2">
    <div className="text-[11px] text-slate-400">{label}</div>
    <div className="text-xl font-bold text-slate-100">{value}</div>
    {sub && <div className="text-[10px] text-slate-500">{sub}</div>}
  </div>
);

export const ReviewPanel: React.FC = () => {
  const [offset, setOffset] = useState(0); // 0 = 今週、-1 = 先週 …
  const [sessions, setSessions] = useState<PomodoroSession[]>([]);
  const [tasks, setTasks] = useState<StudyTask[]>([]);
  const [attempts, setAttempts] = useState<PracticeAttempt[]>([]);

  const reload = useCallback(async () => {
    const [s, t] = await Promise.all([listAllSessions(), listAllTasks()]);
    setSessions(s);
    setTasks(t);
    setAttempts(loadAllAttempts());
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const todayKey = dateKeyOf(new Date());
  const start = addDays(weekStartKey(todayKey), offset * 7);
  const days = weekDays(start);
  const week = useMemo(() => summarizeSessions(sessions, start), [sessions, start]);
  const prev = useMemo(() => summarizeSessions(sessions, addDays(start, -7)), [sessions, start]);
  const taskSum = useMemo(() => summarizeTasks(tasks, sessions, start), [tasks, sessions, start]);
  const teach = useMemo(() => summarizeTeaching(attempts, start), [attempts, start]);
  const weekSessions = useMemo(
    () => sessions.filter((s) => days.includes(dateKeyOf(new Date(s.startedAt)))).sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
    [sessions, days]
  );

  const blockLog = useMemo(() => loadBlockLog(), []);
  const blocks = useMemo(() => {
    const from = new Date(`${start}T00:00:00`).getTime();
    const merged = new Map<string, number>();
    for (const b of countBlocks(blockLog, from, from + 7 * 86_400_000).byName) merged.set(blockLabel(b.name), (merged.get(blockLabel(b.name)) ?? 0) + b.count);
    return { total: [...merged.values()].reduce((n, c) => n + c, 0), byName: [...merged.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count) };
  }, [blockLog, start]);
  const diff = week.focusMin - prev.focusMin;
  const bestHour = week.hours.reduce((bi, v, i, a) => (v > a[bi] ? i : bi), 0);
  const hourBlocks = useMemo(() => Array.from({ length: 24 }, (_, h) => ({ label: h % 3 === 0 ? String(h) : '', value: week.hours[h] })), [week.hours]);
  const maxRef = Math.max(1, ...week.byRef.map((r) => r.minutes));
  const btn = 'p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer';

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2">
        <button className={btn} onClick={() => setOffset((o) => o - 1)} aria-label="前の週">
          <ChevronLeft className="w-4 h-4" />
        </button>
        <h3 className="text-sm font-bold text-slate-100">
          {start.slice(5).replace('-', '/')} 〜 {days[6].slice(5).replace('-', '/')}
          {offset === 0 && <span className="ml-2 text-[11px] font-normal text-teal-300">今週</span>}
        </h3>
        <button className={btn} onClick={() => setOffset((o) => Math.min(0, o + 1))} disabled={offset === 0} aria-label="次の週">
          <ChevronRight className="w-4 h-4" />
        </button>
        {offset !== 0 && (
          <button className="text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer" onClick={() => setOffset(0)}>
            今週に戻る
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <Card label="作業した時間" value={fmtMin(week.focusMin)} sub={prev.focusMin > 0 || diff !== 0 ? `前の週より ${diff >= 0 ? '+' : '-'}${fmtMin(Math.abs(diff))}` : undefined} />
        <Card label="ポモドーロ" value={`${week.completedCount}回`} sub={`中断を含めて ${week.sessionCount}回`} />
        <Card label="作業した日" value={`${week.activeDays}日`} sub={week.activeDays > 0 ? `1日平均 ${fmtMin(week.focusMin / week.activeDays)}` : undefined} />
        <Card
          label="完了したタスク"
          value={`${taskSum.doneCount}件`}
          sub={taskSum.estimatedPomodoros > 0 ? `見積もり ${taskSum.estimatedPomodoros}回分 → 実績 ${taskSum.actualPomodoros}回` : undefined}
        />
      </div>

      <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 space-y-2">
        <h4 className="text-xs font-semibold text-slate-200">日ごとの作業時間(分)</h4>
        <Bars
          items={week.daily.map((d, i) => ({ label: `${DOW[i]}${d.date === todayKey ? '*' : ''}`, value: d.min, sub: String(Math.round(d.min)) }))}
          color="bg-emerald-500"
        />
      </section>

      <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 space-y-2">
        <h4 className="text-xs font-semibold text-slate-200">解説・題材ごとの作業時間</h4>
        {week.byRef.length === 0 ? (
          <p className="text-xs text-slate-500">この週の記録は、まだありません。</p>
        ) : (
          <ul className="space-y-1.5">
            {week.byRef.slice(0, 10).map((r) => (
              <li key={r.key} className="text-xs">
                <div className="flex items-center gap-2 text-slate-200">
                  <span className="flex-1 min-w-0 truncate" title={r.title}>{r.title}</span>
                  <span className="text-slate-400 shrink-0">{fmtMin(r.minutes)}({r.count}回)</span>
                </div>
                <div className="h-1.5 rounded bg-slate-800 overflow-hidden">
                  <div className="h-full bg-sky-500" style={{ width: `${(r.minutes / maxRef) * 100}%` }} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 space-y-2">
        <h4 className="text-xs font-semibold text-slate-200">
          集中しやすい時間帯(開始した時刻ごとの作業時間)
          {week.focusMin > 0 && <span className="ml-2 font-normal text-slate-400">いちばん多いのは {bestHour}時台</span>}
        </h4>
        <Bars items={hourBlocks} color="bg-violet-500" height={60} />
      </section>

      {blocks.total > 0 && (
        <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 space-y-1">
          <h4 className="text-xs font-semibold text-slate-200">集中モードで閉じたアプリ</h4>
          <p className="text-xs text-slate-300">
            この週 {blocks.total}回({blocks.byName.map((b) => `${b.name} ${b.count}回`).join(' / ')})
          </p>
        </section>
      )}

      <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 space-y-2">
        <h4 className="text-xs font-semibold text-slate-200">質問応対(同じ週)</h4>
        {teach.count === 0 ? (
          <p className="text-xs text-slate-500">この週は、答えた質問がありません。</p>
        ) : (
          <>
            <p className="text-xs text-slate-300">
              {teach.count}問に回答 / 平均 {teach.avgScore ?? '-'}点
            </p>
            <Bars items={teach.daily.map((d, i) => ({ label: DOW[i], value: d.avg ?? 0, sub: d.avg !== null ? `${d.avg}点` : '' }))} color="bg-teal-500" height={60} />
          </>
        )}
      </section>

      <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 space-y-2">
        <h4 className="text-xs font-semibold text-slate-200">この週の作業の記録</h4>
        {weekSessions.length === 0 ? (
          <p className="text-xs text-slate-500">まだありません。</p>
        ) : (
          <ul className="divide-y divide-slate-800 max-h-64 overflow-auto">
            {weekSessions.map((s) => (
              <li key={s.id} className="flex items-center gap-2 py-1 text-xs">
                <span className="text-slate-500 shrink-0 font-mono">
                  {new Date(s.startedAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </span>
                <span className="flex-1 min-w-0 truncate text-slate-200" title={s.label}>{s.ref?.title || s.label}</span>
                <span className="text-slate-400 shrink-0">
                  {s.actualMin}分{s.completed ? '' : s.interrupted === 'app-closed' ? '(アプリ終了)' : '(中断)'}
                </span>
                <button
                  className="text-slate-500 hover:text-rose-400 cursor-pointer"
                  aria-label="この記録を削除"
                  onClick={() => {
                    if (window.confirm('この記録を削除しますか?')) void deleteSession(s.id).then(reload);
                  }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
};

export default ReviewPanel;
