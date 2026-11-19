import React, { useEffect } from 'react';
import { Pause, Play, SkipForward, Square } from 'lucide-react';
import { formatClock, isRunning, remainingAt, timerPause, timerResume, timerSkipBreak, timerStop, useNow, useTimer, useTimerEngine } from '../../services/pomodoro';

/** 手前に出し続ける、ポモドーロの小窓。本体の窓と、状態を共有する */
export const PomodoroMini: React.FC = () => {
  useTimerEngine(false);
  const s = useTimer();
  const now = useNow(500);
  const left = remainingAt(s, now);
  const running = isRunning(s);

  useEffect(() => {
    document.title = s.phase === 'idle' ? 'タイマー' : `${formatClock(left)} ${s.phase === 'work' ? '作業' : '休憩'}`;
  }, [s.phase, left]);

  const color = s.phase === 'work' ? 'text-emerald-300' : s.phase === 'break' ? 'text-sky-300' : 'text-slate-400';
  const pct = s.plannedMs > 0 ? Math.min(100, Math.max(0, ((s.plannedMs - left) / s.plannedMs) * 100)) : 0;
  const btn = 'p-2 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 cursor-pointer';

  return (
    <div className="h-screen bg-slate-900 text-slate-100 flex flex-col items-center justify-center gap-2 px-3 select-none">
      <div className={`text-xs font-semibold ${color}`}>
        {s.phase === 'idle' ? '待機中' : s.phase === 'work' ? '作業' : s.isLong ? '長い休憩' : '休憩'}
        {s.phase !== 'idle' && s.paused && '(停止中)'}
      </div>
      <div className={`font-mono text-4xl font-bold tabular-nums ${color}`}>{s.phase === 'idle' ? '--:--' : formatClock(left)}</div>
      <div className="w-full h-1 rounded bg-slate-800 overflow-hidden">
        <div className={`h-full ${s.phase === 'break' ? 'bg-sky-500' : 'bg-emerald-500'}`} style={{ width: `${pct}%` }} />
      </div>
      <p className="text-[10px] text-slate-400 max-w-full truncate" title={s.label}>
        {s.phase === 'idle' ? '本体の「今日」タブで始められます' : s.label || '(題名なし)'}
      </p>
      <div className="flex items-center gap-2">
        {s.phase !== 'idle' && (
          <button className={btn} onClick={running ? timerPause : timerResume} aria-label={running ? '一時停止' : '開始・再開'} title={running ? '一時停止' : '開始・再開'}>
            {running ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
          </button>
        )}
        {s.phase === 'break' && (
          <button className={btn} onClick={timerSkipBreak} aria-label="休憩を飛ばす" title="休憩を飛ばして、次の作業へ">
            <SkipForward className="w-4 h-4" />
          </button>
        )}
        {s.phase !== 'idle' && (
          <button className={btn} onClick={timerStop} aria-label="止める" title="止める(作業が1分以上なら、記録に残ります)">
            <Square className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
  );
};

export default PomodoroMini;
