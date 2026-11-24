import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowRightCircle, BrainCircuit, CheckSquare, Lock, ShieldOff, MessageCircleQuestion, Pause, PictureInPicture2, Play, Plus, SkipForward, Square, Trash2 } from 'lucide-react';
import type { PomodoroSession, StudyTask } from '../../types/study';
import type { LocalExplainDoc } from '../../types/explain';
import type { ViewMode } from '../../types/vocab';
import {
  formatClock,
  isRunning,
  loadSettings,
  remainingAt,
  timerPause,
  timerResume,
  timerSkipBreak,
  timerStart,
  timerStop,
  useNow,
  useTimer,
} from '../../services/pomodoro';
import { deleteTask, listAllSessions, listAllTasks, putTask } from '../../services/studyDb';
import { buildCandidates, dateKeyOf } from '../../services/studyStats';
import { listDocs } from '../../services/explainDb';
import { DAILY_GOAL, countAnsweredOn, loadAllAttempts, localDateKey } from '../../services/teachingStore';
import { getDesktopFocus, getDesktopMini } from '../../services/desktopBridge';
import { blockLabel, pauseBlockFor, useFocusInfo } from '../../services/focusBlock';

interface TodayPanelProps {
  dueCount: number;
  onNavigate: (view: ViewMode) => void;
}

const newId = (): string =>
  typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `t-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const btn = 'flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-medium border cursor-pointer disabled:opacity-40';
const btnGray = `${btn} bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700`;

export const TodayPanel: React.FC<TodayPanelProps> = ({ dueCount, onNavigate }) => {
  const timer = useTimer();
  const now = useNow(1000);
  const [tasks, setTasks] = useState<StudyTask[]>([]);
  const [sessions, setSessions] = useState<PomodoroSession[]>([]);
  const [docs, setDocs] = useState<LocalExplainDoc[]>([]);
  const [teachRemaining, setTeachRemaining] = useState(0);
  const [freeLabel, setFreeLabel] = useState('');
  const [pickTaskId, setPickTaskId] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newEstimate, setNewEstimate] = useState(0);
  const [miniOpen, setMiniOpen] = useState(false);
  const today = dateKeyOf(new Date(now));
  const settings = loadSettings();
  const focus = useFocusInfo();

  const reload = useCallback(async () => {
    const [allTasks, allSessions, allDocs] = await Promise.all([listAllTasks(), listAllSessions(), listDocs().catch(() => [])]);
    setTasks(allTasks);
    setSessions(allSessions);
    setDocs(allDocs);
    setTeachRemaining(Math.max(0, DAILY_GOAL - countAnsweredOn(loadAllAttempts(), localDateKey())));
  }, []);

  // 開いたとき、作業が終わったとき(記録が増えたとき)に読み直す
  useEffect(() => {
    void reload();
  }, [reload, timer.phase, timer.sessionId]);

  useEffect(() => {
    const mini = getDesktopMini();
    if (!mini) return;
    void mini.isMiniTimerOpen().then(setMiniOpen).catch(() => undefined);
    return mini.onMiniTimerState(setMiniOpen);
  }, []);

  const todayTasks = useMemo(() => tasks.filter((t) => t.date === today), [tasks, today]);
  const carryOver = useMemo(() => tasks.filter((t) => !t.done && t.date < today), [tasks, today]);
  const todaySessions = useMemo(() => sessions.filter((s) => dateKeyOf(new Date(s.startedAt)) === today), [sessions, today]);
  const todayMin = Math.round(todaySessions.reduce((n, s) => n + s.actualMin, 0));
  const todayDone = todaySessions.filter((s) => s.completed).length;
  const actualOf = (taskId: string) => sessions.filter((s) => s.taskId === taskId && s.completed).length;

  const candidates = useMemo(
    () => buildCandidates({ docs, teachRemaining, dueCount, existingTitles: todayTasks.map((t) => t.title) }),
    [docs, teachRemaining, dueCount, todayTasks]
  );

  const addTask = async (t: Partial<StudyTask> & { title: string }) => {
    const title = t.title.trim();
    if (!title) return;
    await putTask({
      id: newId(),
      title,
      date: today,
      estimate: t.estimate ?? 0,
      done: false,
      createdAt: new Date().toISOString(),
      source: t.source ?? 'manual',
      ref: t.ref,
    });
    await reload();
  };

  const patchTask = async (t: StudyTask, patch: Partial<StudyTask>) => {
    await putTask({ ...t, ...patch });
    await reload();
  };

  const startFor = (task: StudyTask | null) => {
    const begin = () =>
      timerStart(
        task
          ? { label: task.title, ref: task.ref, taskId: task.id }
          : { label: freeLabel.trim() || '作業' }
      );
    if (timer.phase !== 'idle') {
      if (!window.confirm('いまのタイマーを止めて、新しく始めますか?(1分以上の作業は記録に残ります)')) return;
      timerStop();
    }
    begin();
  };

  const running = isRunning(timer);
  const left = remainingAt(timer, now);
  const pct = timer.plannedMs > 0 ? Math.min(100, Math.max(0, ((timer.plannedMs - left) / timer.plannedMs) * 100)) : 0;
  const phaseColor = timer.phase === 'work' ? 'text-emerald-300' : timer.phase === 'break' ? 'text-sky-300' : 'text-slate-300';
  const openTasks = todayTasks.filter((t) => !t.done);

  return (
    <div className="space-y-5">
      {/* タイマー */}
      <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-bold text-slate-100">ポモドーロ</h3>
          <span className="text-[11px] text-slate-400">
            今日 {todayDone}回 / {todayMin}分
          </span>
          <div className="ml-auto">
            {getDesktopMini() && (
              <button
                className={btnGray}
                onClick={() => void (miniOpen ? getDesktopMini()?.closeMiniTimer() : getDesktopMini()?.openMiniTimer())}
                title="常に手前に出る、小さなタイマー窓"
              >
                <PictureInPicture2 className="w-3.5 h-3.5" />
                {miniOpen ? '小窓を閉じる' : '小窓を出す'}
              </button>
            )}
          </div>
        </div>

        {timer.phase === 'idle' ? (
          <div className="space-y-2">
            <p className="text-[11px] text-slate-400">何に取り組むか選んで、始めます({settings.workMin}分作業 → {settings.shortBreakMin}分休憩)。解説タブで解説を開くと、その解説で始める提案も出ます。</p>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={pickTaskId}
                onChange={(e) => setPickTaskId(e.target.value)}
                className="bg-slate-800 border border-slate-700 rounded-md px-2 py-1.5 text-xs text-slate-100 max-w-[260px]"
                aria-label="取り組むタスク"
              >
                <option value="">(タスクを選ばない)</option>
                {openTasks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
              {!pickTaskId && (
                <input
                  value={freeLabel}
                  onChange={(e) => setFreeLabel(e.target.value)}
                  placeholder="内容(任意)例: 教材づくり"
                  className="flex-1 min-w-[160px] bg-slate-800 border border-slate-700 rounded-md px-2 py-1.5 text-xs text-slate-100"
                  aria-label="作業の内容"
                />
              )}
              <button
                className={`${btn} bg-emerald-600 border-emerald-500 text-white hover:bg-emerald-500 px-4 py-2`}
                onClick={() => startFor(openTasks.find((t) => t.id === pickTaskId) ?? null)}
              >
                <Play className="w-4 h-4" />
                開始
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-end gap-3">
              <div className={`font-mono text-5xl font-bold tabular-nums ${phaseColor}`}>{formatClock(left)}</div>
              <div className="pb-1 text-xs text-slate-300 space-y-0.5 min-w-0">
                <div className={`font-semibold ${phaseColor}`}>
                  {timer.phase === 'work' ? '作業' : timer.isLong ? '長い休憩' : '休憩'}
                  {timer.paused && (timer.remainingMs === timer.plannedMs ? '(開始待ち)' : '(停止中)')}
                </div>
                <div className="truncate" title={timer.label}>{timer.label || '(内容なし)'}</div>
                <div className="text-[11px] text-slate-500" aria-label="この続きで終えた作業の回数">
                  {Array.from({ length: settings.cyclesBeforeLong }, (_, i) => (i < timer.cycle % settings.cyclesBeforeLong || (timer.isLong && timer.phase === 'break') ? '●' : '○')).join(' ')}
                </div>
              </div>
            </div>
            <div className="w-full h-1.5 rounded bg-slate-800 overflow-hidden">
              <div className={`h-full ${timer.phase === 'break' ? 'bg-sky-500' : 'bg-emerald-500'}`} style={{ width: `${pct}%` }} />
            </div>
            <div className="flex flex-wrap gap-2">
              <button className={`${btn} bg-emerald-600 border-emerald-500 text-white hover:bg-emerald-500`} onClick={running ? timerPause : timerResume}>
                {running ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                {running ? '一時停止' : '開始・再開'}
              </button>
              {timer.phase === 'break' && (
                <button className={btnGray} onClick={timerSkipBreak}>
                  <SkipForward className="w-3.5 h-3.5" />
                  休憩を飛ばす
                </button>
              )}
              <button
                className={btnGray}
                onClick={() => {
                  if (window.confirm('タイマーを止めますか?(1分以上の作業は、中断として記録に残ります)')) timerStop();
                }}
              >
                <Square className="w-3.5 h-3.5" />
                止める
              </button>
            </div>
            {timer.phase === 'break' && (
              <div className="rounded-md border border-sky-900 bg-sky-950/30 p-2 space-y-1.5">
                <p className="text-[11px] text-sky-200">休憩のおすすめ(画面を離れても、タイマーは動き続けます)</p>
                <div className="flex flex-wrap gap-2">
                  <button className={btnGray} onClick={() => onNavigate('quiz')}>
                    <BrainCircuit className="w-3.5 h-3.5" />
                    単語クイズ{dueCount > 0 ? `(復習 ${dueCount}語)` : ''}
                  </button>
                  <button className={btnGray} onClick={() => onNavigate('teach')}>
                    <MessageCircleQuestion className="w-3.5 h-3.5" />
                    質問応対を1問{teachRemaining > 0 ? `(今日あと${teachRemaining}問)` : ''}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 集中モード(アプリの起動ブロック) */}
      {getDesktopFocus() && (
        <section className="rounded-lg border border-slate-800 bg-slate-900/60 px-4 py-3 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Lock className={`w-4 h-4 ${focus.active ? 'text-amber-300' : 'text-slate-500'}`} />
            <span className="font-semibold text-slate-100">集中モード</span>
            {!focus.settings.blockEnabled ? (
              <span className="text-slate-400">オフです(「設定」タブで、閉じたいアプリを決めて、有効にできます)</span>
            ) : focus.pausedUntil > 0 ? (
              <span className="text-sky-300">一時解除中(あと{Math.max(1, Math.ceil((focus.pausedUntil - now) / 60000))}分)</span>
            ) : focus.active ? (
              <span className="text-amber-300">
                {focus.settings.blockNames.map(blockLabel).filter((v, i, a) => a.indexOf(v) === i).join('・')}の起動をブロック中
                {focus.reason === 'schedule'
                  ? `(時間帯 ${focus.settings.blockSchedule.start}〜${focus.settings.blockSchedule.end})`
                  : focus.reason === 'work'
                    ? '(作業中)'
                    : '(常時)'}
              </span>
            ) : (
              <span className="text-slate-300">
                待機中({focus.settings.blockMode === 'work' ? '作業を始めると、' : ''}
                {focus.settings.blockSchedule.enabled ? `時間帯(${focus.settings.blockSchedule.start}〜${focus.settings.blockSchedule.end})になると、` : ''}
                {focus.settings.blockNames.map(blockLabel).filter((v, i, a) => a.indexOf(v) === i).join('・')}の起動をブロックします)
              </span>
            )}
            {focus.settings.blockEnabled && (
              <span className="ml-auto flex items-center gap-1">
                {focus.pausedUntil > 0 ? (
                  <button className={btnGray} onClick={() => pauseBlockFor(0)}>
                    <Lock className="w-3.5 h-3.5" />
                    ブロックを再開
                  </button>
                ) : (
                  <button
                    className={btnGray}
                    onClick={() => {
                      if (window.confirm('集中モードを10分だけ止めますか?(10分たつと、自動でブロックに戻ります)')) pauseBlockFor(10);
                    }}
                    title="どうしても必要なときの、一時解除(10分)"
                  >
                    <ShieldOff className="w-3.5 h-3.5" />
                    10分だけ解除
                  </button>
                )}
              </span>
            )}
          </div>
          {focus.failed.length > 0 && (
            <p className="text-[11px] text-rose-300">
              {focus.failed.map(blockLabel).join('・')}を閉じられませんでした。管理者権限で動いているアプリは、閉じられないことがあります。
            </p>
          )}
        </section>
      )}

      {/* 今日のタスク */}
      <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 space-y-3">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-bold text-slate-100">今日のタスク</h3>
          <span className="text-[11px] text-slate-400">
            {todayTasks.filter((t) => t.done).length} / {todayTasks.length} 完了
          </span>
        </div>

        {carryOver.length > 0 && (
          <div className="rounded-md border border-amber-900 bg-amber-950/30 p-2 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[11px] text-amber-200">前の日の未完了が {carryOver.length}件 あります</p>
              <button
                className={btnGray}
                onClick={() => void Promise.all(carryOver.map((t) => putTask({ ...t, date: today }))).then(reload)}
              >
                <ArrowRightCircle className="w-3.5 h-3.5" />
                全部を今日に移す
              </button>
            </div>
            <ul className="space-y-1">
              {carryOver.map((t) => (
                <li key={t.id} className="flex items-center gap-2 text-xs text-slate-200">
                  <span className="text-slate-500">{t.date.slice(5)}</span>
                  <span className="flex-1 min-w-0 truncate">{t.title}</span>
                  <button className="text-amber-300 hover:text-amber-200 cursor-pointer" onClick={() => void patchTask(t, { date: today })}>
                    今日に移す
                  </button>
                  <button className="text-slate-500 hover:text-rose-400 cursor-pointer" aria-label="削除" onClick={() => void deleteTask(t.id).then(reload)}>
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <input
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                void addTask({ title: newTitle, estimate: newEstimate }).then(() => setNewTitle(''));
              }
            }}
            placeholder="タスクを追加(例: 千葉2025 大問8の解説)"
            className="flex-1 min-w-[200px] bg-slate-800 border border-slate-700 rounded-md px-2 py-1.5 text-xs text-slate-100"
            aria-label="新しいタスク"
          />
          <select
            value={newEstimate}
            onChange={(e) => setNewEstimate(Number(e.target.value))}
            className="bg-slate-800 border border-slate-700 rounded-md px-2 py-1.5 text-xs text-slate-100"
            aria-label="見積もり(ポモドーロ何回分)"
          >
            <option value={0}>見積もりなし</option>
            {[1, 2, 3, 4, 5, 6, 8].map((n) => (
              <option key={n} value={n}>
                {n}回分
              </option>
            ))}
          </select>
          <button className={btnGray} onClick={() => void addTask({ title: newTitle, estimate: newEstimate }).then(() => setNewTitle(''))}>
            <Plus className="w-3.5 h-3.5" />
            追加
          </button>
        </div>

        {candidates.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="text-slate-400">候補:</span>
            {candidates.map((c) => (
              <button
                key={c.key}
                className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer max-w-[280px] truncate"
                title="クリックで、今日のタスクに追加します"
                onClick={() => void addTask({ title: c.title, estimate: c.estimate, source: c.source, ref: c.ref })}
              >
                + {c.title}
              </button>
            ))}
          </div>
        )}

        {todayTasks.length === 0 ? (
          <p className="text-xs text-slate-500 py-2">今日のタスクは、まだありません。上の入力か、候補から追加できます。</p>
        ) : (
          <ul className="divide-y divide-slate-800">
            {todayTasks.map((t) => {
              const actual = actualOf(t.id);
              return (
                <li key={t.id} className="flex items-center gap-2 py-1.5 text-xs">
                  <input
                    type="checkbox"
                    checked={t.done}
                    onChange={(e) => void patchTask(t, { done: e.target.checked, doneAt: e.target.checked ? new Date().toISOString() : undefined })}
                    aria-label={`${t.title}を完了にする`}
                  />
                  <span className={`flex-1 min-w-0 truncate ${t.done ? 'line-through text-slate-500' : 'text-slate-100'}`} title={t.title}>
                    {t.title}
                  </span>
                  <span className="text-[11px] text-slate-400 shrink-0" title="実績(最後まで終えた作業の回数) / 見積もり">
                    {t.estimate > 0 ? `${actual} / ${t.estimate}回` : actual > 0 ? `${actual}回` : ''}
                  </span>
                  {!t.done && (
                    <button className="text-emerald-300 hover:text-emerald-200 cursor-pointer" onClick={() => startFor(t)} aria-label={`${t.title}でタイマーを始める`} title="このタスクでタイマーを始める">
                      <Play className="w-4 h-4" />
                    </button>
                  )}
                  <button className="text-slate-500 hover:text-rose-400 cursor-pointer" aria-label="削除" onClick={() => void deleteTask(t.id).then(reload)}>
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <p className="text-[10px] text-slate-500 flex items-center gap-1">
          <CheckSquare className="w-3 h-3" />
          タスクと記録は、このパソコンの中だけに保存されます(GitHubには送りません)。
        </p>
      </section>
    </div>
  );
};

export default TodayPanel;
