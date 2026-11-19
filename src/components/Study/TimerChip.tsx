import React from 'react';
import { Timer } from 'lucide-react';
import { formatClock, isRunning, remainingAt, useNow, useTimer, useTimerEngine } from '../../services/pomodoro';

/**
 * ヘッダーのタイマー表示(デスクトップ版のみ)。画面を切り替えても動き続けるよう、
 * タイマーの時計(useTimerEngine)もここで動かす。
 */
export const TimerChip: React.FC<{ onClick: () => void }> = ({ onClick }) => {
  useTimerEngine(true);
  const s = useTimer();
  const now = useNow(1000);
  const running = isRunning(s);
  const active = s.phase !== 'idle';
  const color = !active ? 'text-slate-400' : s.phase === 'work' ? 'text-emerald-300' : 'text-sky-300';

  return (
    <button
      onClick={onClick}
      title={active ? `${s.phase === 'work' ? '作業' : '休憩'}中: ${s.label || ''}(クリックで「今日」タブへ)` : 'ポモドーロタイマー(「今日」タブへ)'}
      className={`flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-xs font-mono cursor-pointer ${color}`}
    >
      <Timer className={`w-3.5 h-3.5 ${running ? 'animate-pulse' : ''}`} />
      {active ? formatClock(remainingAt(s, now)) : '--:--'}
    </button>
  );
};

export default TimerChip;
