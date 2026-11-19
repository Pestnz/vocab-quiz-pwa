import React, { useState } from 'react';
import { Link2, Play, Timer, X } from 'lucide-react';
import type { StudyRef } from '../../types/study';
import { loadSettings, timerRelink, timerStart, useTimer } from '../../services/pomodoro';
import { getDesktop } from '../../services/desktopBridge';

// このアプリを開いている間に、「聞かない」を選んだ解説(開き直すたびに聞かないよう、覚えておく)
const dismissed = new Set<string>();

interface PomodoroPromptProps {
  doc: { id: string; title: string; year: number; prefecture: string };
}

/**
 * 解説を開いたときの、タイマーの提案(デスクトップ版のみ)。
 * - タイマーが止まっている → この解説で始めるか聞く
 * - 別の内容で動いている → いまのタイマーを、この解説に紐づけるか聞く
 */
export const PomodoroPrompt: React.FC<PomodoroPromptProps> = ({ doc }) => {
  const timer = useTimer();
  const [hidden, setHidden] = useState(() => dismissed.has(doc.id));
  if (!getDesktop() || hidden) return null;
  if (timer.phase !== 'idle' && timer.ref?.docId === doc.id) return null; // すでに、この解説で動いている

  const title = doc.title.trim() || '無題';
  const ref: StudyRef = { kind: 'explain', docId: doc.id, title, year: doc.year || undefined, prefecture: doc.prefecture || undefined };
  const close = () => {
    dismissed.add(doc.id);
    setHidden(true);
  };
  const btn = 'flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium border cursor-pointer';

  return (
    <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 border-b border-teal-900 bg-teal-950/50 text-xs text-teal-100" role="status">
      <Timer className="w-3.5 h-3.5 shrink-0" />
      {timer.phase === 'idle' ? (
        <>
          <span className="min-w-0 truncate">「{title}」でポモドーロタイマーを始めますか?</span>
          <button
            className={`${btn} bg-teal-600 border-teal-500 text-white hover:bg-teal-500`}
            onClick={() => {
              timerStart({ label: `解説: ${title}`, ref });
              setHidden(true);
            }}
          >
            <Play className="w-3 h-3" />
            {loadSettings().workMin}分で始める
          </button>
        </>
      ) : (
        <>
          <span className="min-w-0 truncate">
            いま動いているタイマー({timer.label || '内容なし'})を、「{title}」に紐づけますか?
          </span>
          <button
            className={`${btn} bg-teal-600 border-teal-500 text-white hover:bg-teal-500`}
            onClick={() => {
              timerRelink({ label: `解説: ${title}`, ref });
              setHidden(true);
            }}
          >
            <Link2 className="w-3 h-3" />
            紐づける
          </button>
        </>
      )}
      <button className={`${btn} ml-auto bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700`} onClick={close} title="この解説では、もう聞きません">
        <X className="w-3 h-3" />
        今回は聞かない
      </button>
    </div>
  );
};

export default PomodoroPrompt;
