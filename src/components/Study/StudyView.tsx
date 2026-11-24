import React, { Suspense, lazy, useEffect, useState } from 'react';
import { BarChart3, ListChecks, Settings2, Timer } from 'lucide-react';
import type { ViewMode } from '../../types/vocab';
import { DEFAULT_STUDY_SETTINGS } from '../../types/study';
import type { StudySettings } from '../../types/study';
import { cleanExeNames, loadSettings, saveSettings } from '../../services/pomodoro';
import { getDesktopFocus, getDesktopPrefs } from '../../services/desktopBridge';
import type { AppPrefs } from '../../services/desktopBridge';
import { TodayPanel } from './TodayPanel';

const ReviewPanel = lazy(() => import('./ReviewPanel'));

type Tab = 'today' | 'review' | 'settings';

const tabBtn = (on: boolean) =>
  `flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer ${
    on ? 'bg-teal-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700 border border-slate-700'
  }`;

const field = 'w-16 bg-slate-800 border border-slate-700 rounded-md px-2 py-1 text-xs text-slate-100';

const DAY_LABELS = ['日', '月', '火', '水', '木', '金', '土'];

/** 常駐(通知領域のアイコン)・自動起動の設定。保存先は、アプリ本体(この端末)の設定ファイル */
const AppPrefsPanel: React.FC = () => {
  const api = getDesktopPrefs();
  const [prefs, setPrefs] = useState<AppPrefs | null>(null);
  useEffect(() => {
    if (!api) return;
    let alive = true;
    api.getAppPrefs().then((p) => alive && setPrefs(p)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [api]);
  if (!api || !prefs) return null;

  const update = async (patch: { closeToTray?: boolean; openAtLogin?: boolean }) => {
    if (patch.closeToTray === true) {
      const ok = window.confirm(
        '閉じるボタン(×)を押しても、アプリは終わらず、タスクバー右下の通知領域(トレイ)に隠れます。\n終了するときは、トレイのアイコンを右クリックして「終了」を選んでください。\n\nオンにしますか?'
      );
      if (!ok) return;
    }
    if (patch.openAtLogin === true && !window.confirm('パソコンにログインしたとき、このアプリを、ウィンドウを出さずにトレイで起動します。オンにしますか?')) return;
    setPrefs(await api.setAppPrefs(patch));
  };

  return (
    <div className="pt-3 mt-1 border-t border-slate-800 space-y-2">
      <h3 className="text-sm font-bold text-slate-100">常駐と自動起動(このパソコンだけ)</h3>
      <p className="text-[11px] text-slate-400 leading-relaxed">
        集中モードは、アプリが動いている間だけ働きます。トレイに常駐させると、ウィンドウを閉じても、ブロックとタイマーが動き続けます。
      </p>
      <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
        <input type="checkbox" checked={prefs.closeToTray} onChange={(e) => void update({ closeToTray: e.target.checked })} />
        閉じるボタン(×)で、終了せずにトレイに隠れる
      </label>
      <label className={`flex items-center gap-2 text-xs ${prefs.loginSupported ? 'text-slate-300 cursor-pointer' : 'text-slate-500'}`}>
        <input
          type="checkbox"
          checked={prefs.openAtLogin}
          disabled={!prefs.loginSupported}
          onChange={(e) => void update({ openAtLogin: e.target.checked })}
        />
        パソコンにログインしたとき、自動でトレイに起動する
        {!prefs.loginSupported && <span className="text-[10px]">(インストールしたWindows版だけ設定できます)</span>}
      </label>
      <p className="text-[11px] text-slate-500">トレイのアイコンの右クリックで、「開く」「タイマーの小窓」「集中モードを10分だけ解除」「終了」を選べます。</p>
    </div>
  );
};

const SettingsPanel: React.FC = () => {
  const [s, setS] = useState<StudySettings>(() => loadSettings());
  const [namesText, setNamesText] = useState<string>(() => loadSettings().blockNames.join('\n'));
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
  const check = (label: string, key: 'autoStartNext' | 'sound' | 'notify' | 'blockEnabled') => (
    <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
      <input type="checkbox" checked={s[key]} onChange={(e) => set({ [key]: e.target.checked })} />
      {label}
    </label>
  );
  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 space-y-3 max-w-lg">
      <h3 className="text-sm font-bold text-slate-100">タイマーの設定</h3>
      {num('作業の長さ', 'workMin', '分')}
      {num('短い休憩', 'shortBreakMin', '分')}
      {num('長い休憩', 'longBreakMin', '分')}
      {num('長い休憩までの回数', 'cyclesBeforeLong', '回')}
      {check('作業と休憩を自動で切り替える', 'autoStartNext')}
      {check('終わったときに音を鳴らす', 'sound')}
      {check('終わったときにOSの通知を出す', 'notify')}
      <p className="text-[11px] text-slate-500">変更は、次に始める作業から反映されます。</p>

      {getDesktopFocus() && (
        <div className="pt-3 mt-1 border-t border-slate-800 space-y-2.5">
          <h3 className="text-sm font-bold text-slate-100">集中モード(アプリの起動ブロック)</h3>
          <p className="text-[11px] text-slate-400 leading-relaxed">
            有効にすると、集中している間、下に書いたアプリが起動していたら、自動で閉じます(Windowsのみ)。
            閉じるアプリは、書いた名前と完全に同じ実行ファイルだけです。初期値は Steam です。
          </p>
          {check('集中モードを有効にする', 'blockEnabled')}
          <div className="space-y-1 text-xs text-slate-300">
            <span>いつブロックするか</span>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="radio" name="blockMode" checked={s.blockMode === 'work'} onChange={() => set({ blockMode: 'work' })} />
              ポモドーロの作業中だけ(休憩中・タイマー停止中は、起動できます)
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="radio" name="blockMode" checked={s.blockMode === 'always'} onChange={() => set({ blockMode: 'always' })} />
              このアプリを開いている間ずっと
            </label>
          </div>
          <div className="space-y-1.5 rounded-md border border-slate-800 p-2">
            <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={s.blockSchedule.enabled}
                onChange={(e) => set({ blockSchedule: { ...s.blockSchedule, enabled: e.target.checked } })}
              />
              さらに、決まった時間帯でもブロックする(作業中かどうかに関係なく)
            </label>
            <div className={`flex flex-wrap items-center gap-2 text-xs text-slate-300 ${s.blockSchedule.enabled ? '' : 'opacity-50'}`}>
              <input
                type="time"
                value={s.blockSchedule.start}
                onChange={(e) => e.target.value && set({ blockSchedule: { ...s.blockSchedule, start: e.target.value } })}
                aria-label="ブロックの開始時刻"
                className="bg-slate-800 border border-slate-700 rounded-md px-2 py-1 text-xs text-slate-100"
              />
              <span>〜</span>
              <input
                type="time"
                value={s.blockSchedule.end}
                onChange={(e) => e.target.value && set({ blockSchedule: { ...s.blockSchedule, end: e.target.value } })}
                aria-label="ブロックの終了時刻"
                className="bg-slate-800 border border-slate-700 rounded-md px-2 py-1 text-xs text-slate-100"
              />
              <span className="flex gap-1" role="group" aria-label="ブロックする曜日">
                {DAY_LABELS.map((label, d) => {
                  const on = s.blockSchedule.days.includes(d);
                  return (
                    <button
                      key={d}
                      type="button"
                      aria-pressed={on}
                      aria-label={`${label}曜日`}
                      onClick={() =>
                        set({
                          blockSchedule: {
                            ...s.blockSchedule,
                            days: on ? s.blockSchedule.days.filter((x) => x !== d) : [...s.blockSchedule.days, d].sort(),
                          },
                        })
                      }
                      className={`w-6 h-6 rounded text-[11px] cursor-pointer border ${on ? 'bg-teal-600 border-teal-500 text-white' : 'bg-slate-800 border-slate-700 text-slate-400'}`}
                    >
                      {label}
                    </button>
                  );
                })}
              </span>
            </div>
            <p className="text-[10px] text-slate-500">終了が開始より前なら、日をまたぎます(例: 22:00〜06:00)。曜日は、開始した日で数えます。</p>
          </div>
          <label className="block text-xs text-slate-300">
            閉じるアプリの名前(1行に1つ。例: steam.exe)
            <textarea
              value={namesText}
              onChange={(e) => setNamesText(e.target.value)}
              onBlur={() => {
                const names = cleanExeNames(namesText.split(/[\r\n,、]+/));
                set({ blockNames: names });
                setNamesText(names.join('\n'));
              }}
              rows={4}
              aria-label="閉じるアプリの名前"
              className="mt-1 w-full bg-slate-800 border border-slate-700 rounded-md px-2 py-1 text-xs text-slate-100 font-mono"
            />
          </label>
          <button
            className="px-2 py-1 rounded-md text-[11px] bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700 cursor-pointer"
            onClick={() => {
              set({ blockNames: DEFAULT_STUDY_SETTINGS.blockNames });
              setNamesText(DEFAULT_STUDY_SETTINGS.blockNames.join('\n'));
            }}
          >
            Steamだけに戻す
          </button>
          <ul className="text-[11px] text-slate-500 space-y-0.5 list-disc pl-4">
            <li>名前は、英数字・「_」「-」「.」だけの「〜.exe」の形で書きます(タスクマネージャーの「詳細」タブで確認できます)。</li>
            <li>起動中のゲームそのものは、閉じません。Steamのアプリ本体だけが対象です。ゲームの保存は、ご自身で済ませてください。</li>
            <li>どうしても必要なときは、「今日」タブの「10分だけ解除」を使えます。</li>
            <li>このアプリが動いている間だけ働きます。アプリを終了すると、ブロックもなくなります(下の「常駐」で、隠して動かし続けられます)。</li>
          </ul>
        </div>
      )}
      <AppPrefsPanel />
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
