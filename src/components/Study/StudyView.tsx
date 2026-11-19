import React, { Suspense, lazy, useState } from 'react';
import { BarChart3, ListChecks, Settings2, Timer } from 'lucide-react';
import type { ViewMode } from '../../types/vocab';
import type { StudySettings } from '../../types/study';
import { loadSettings, saveSettings } from '../../services/pomodoro';
import { TodayPanel } from './TodayPanel';

const ReviewPanel = lazy(() => import('./ReviewPanel'));

type Tab = 'today' | 'review' | 'settings';

const tabBtn = (on: boolean) =>
  `flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer ${
    on ? 'bg-teal-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700 border border-slate-700'
  }`;

const field = 'w-16 bg-slate-800 border border-slate-700 rounded-md px-2 py-1 text-xs text-slate-100';

const SettingsPanel: React.FC = () => {
  const [s, setS] = useState<StudySettings>(() => loadSettings());
  const set = (patch: Partial<StudySettings>) => {
    const next = { ...s, ...patch };
    setS(next);
    saveSettings(next);
  };
  const num = (label: string, key: 'workMin' | 'shortBreakMin' | 'longBreakMin' | 'cyclesBeforeLong', unit: string) => (
    <label className="flex items-center gap-2 text-xs text-slate-300">
      <span className="w-32">{label}</span>
      <input
        type="number"
        min={1}
        value={s[key]}
        onChange={(e) => set({ [key]: Number(e.target.value) || 1 })}
        className={field}
        aria-label={label}
      />
      <span className="text-slate-500">{unit}</span>
    </label>
  );
  const check = (label: string, key: 'autoStartNext' | 'sound' | 'notify') => (
    <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
      <input type="checkbox" checked={s[key]} onChange={(e) => set({ [key]: e.target.checked })} />
      {label}
    </label>
  );
  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 space-y-3 max-w-md">
      <h3 className="text-sm font-bold text-slate-100">タイマーの設定</h3>
      {num('作業の長さ', 'workMin', '分')}
      {num('短い休憩', 'shortBreakMin', '分')}
      {num('長い休憩', 'longBreakMin', '分')}
      {num('長い休憩までの回数', 'cyclesBeforeLong', '回')}
      {check('作業と休憩を自動で切り替える', 'autoStartNext')}
      {check('終わったときに音を鳴らす', 'sound')}
      {check('終わったときにOSの通知を出す', 'notify')}
      <p className="text-[11px] text-slate-500">変更は、次に始める作業から反映されます。</p>
    </section>
  );
};

interface StudyViewProps {
  dueCount: number;
  onNavigate: (view: ViewMode) => void;
}

/** 「今日」タブ(デスクトップ版のみ): ポモドーロ・今日のタスク・振り返り・設定 */
export const StudyView: React.FC<StudyViewProps> = ({ dueCount, onNavigate }) => {
  const [tab, setTab] = useState<Tab>('today');
  return (
    <div className="max-w-3xl mx-auto w-full p-3 sm:p-5 space-y-4 pb-24">
      <div className="flex flex-wrap items-center gap-2">
        <Timer className="w-5 h-5 text-teal-400" />
        <h2 className="text-base font-bold text-slate-100 mr-2">今日</h2>
        <button className={tabBtn(tab === 'today')} onClick={() => setTab('today')}>
          <ListChecks className="w-3.5 h-3.5" />
          タイマーとタスク
        </button>
        <button className={tabBtn(tab === 'review')} onClick={() => setTab('review')}>
          <BarChart3 className="w-3.5 h-3.5" />
          振り返り
        </button>
        <button className={tabBtn(tab === 'settings')} onClick={() => setTab('settings')}>
          <Settings2 className="w-3.5 h-3.5" />
          設定
        </button>
      </div>
      {tab === 'today' && <TodayPanel dueCount={dueCount} onNavigate={onNavigate} />}
      {tab === 'review' && (
        <Suspense fallback={<p className="text-xs text-slate-400">読み込み中…</p>}>
          <ReviewPanel />
        </Suspense>
      )}
      {tab === 'settings' && <SettingsPanel />}
    </div>
  );
};

export default StudyView;
