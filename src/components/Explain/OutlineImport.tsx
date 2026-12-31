import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, ScanText, Trash2, X } from 'lucide-react';
import type { ExamSection, QuestionType } from '../../types/explain';
import { AiError, planFor } from '../../services/aiRouter';
import { countPdfPages, parsePageSpec, renderPdfPages } from '../../services/pdfImages';
import { QUESTION_TYPES, QUESTION_TYPE_LABEL } from '../../services/explainSections';
import { duplicateRowIds, emptyOutline, mergeOutline, readOutlinePage, statusOf } from '../../services/examOutline';
import type { Outline, OutlineRow, OutlineStatus } from '../../services/examOutline';

interface OutlineImportProps {
  sections: ExamSection[];
  pdf: Blob | null; // 開いている問題PDF
  defaultSplit: boolean; // 見開きとして表示しているPDFか
  onApply: (outline: Outline) => void;
  onClose: () => void;
}

const field = 'bg-slate-800 border border-slate-700 rounded px-1.5 py-1 text-xs text-slate-100';
const STATUS: Record<OutlineStatus, { text: string; style: string }> = {
  newSection: { text: '新規(大問も作る)', style: 'text-emerald-300' },
  new: { text: '新規', style: 'text-emerald-300' },
  exists: { text: 'あり(空欄だけ補う)', style: 'text-slate-400' },
};

/** 問題PDFから、大問・設問・小問の枠組みを読み取り、確認してから取り込む画面 */
export const OutlineImport: React.FC<OutlineImportProps> = ({ sections, pdf, defaultSplit, onApply, onClose }) => {
  const [pageCount, setPageCount] = useState(0);
  const [pageSpec, setPageSpec] = useState('');
  const [split, setSplit] = useState(defaultSplit);
  const [outline, setOutline] = useState<Outline>(emptyOutline);
  const [progress, setProgress] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    countPdfPages(pdf)
      .then((n) => {
        if (cancelled) return;
        setPageCount(n);
        setPageSpec(n > 1 ? `1-${n}` : '1');
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [pdf]);

  const pages = parsePageSpec(pageSpec, pageCount);
  const calls = pages.length * (split ? 2 : 1);
  const plan = planFor('ocr');
  const next = plan.models.find((m) => m.model === plan.next);
  const busy = progress !== null;
  const rows = outline.rows;
  const dup = duplicateRowIds(rows);
  const invalid = (r: OutlineRow): boolean => dup.has(r.id) || !r.section.trim() || !r.label.trim();
  const applyCount = rows.filter((r) => r.apply && !invalid(r)).length;

  const run = async () => {
    if (!pdf || pages.length === 0) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setError(null);
    setNotes([]);
    const memo: string[] = [];
    let done = 0;
    let last = '';
    try {
      for (const p of pages) {
        setProgress(`${done}/${calls}`);
        const images = await renderPdfPages(pdf, [p], { splitSpread: split });
        for (const image of images) {
          if (ctrl.signal.aborted) return;
          try {
            const r = await readOutlinePage(image, last, ctrl.signal);
            if (ctrl.signal.aborted) return;
            last = r.outline.rows[r.outline.rows.length - 1]?.section ?? r.outline.sections[r.outline.sections.length - 1]?.number ?? last;
            setOutline((o) => mergeOutline(o, r.outline));
            if (r.withoutText) memo.push(`${image.label}: 文は読めず、番号と形式だけを読みました`);
          } catch (e) {
            if (ctrl.signal.aborted) return;
            // 枠切れ・キー・通信の問題は、続けても同じなので止める。そのページだけの失敗なら、次へ進む
            if (e instanceof AiError && ['exhausted', 'no-key', 'auth', 'network'].includes(e.code)) {
              throw new Error(`${image.label} で止まりました。それまでに読めた分は、下に残っています。${e.message}`);
            }
            memo.push(`${image.label}: 読み取れませんでした(このページだけ指定して、もう一度読めます)`);
          }
          done++;
          setProgress(`${done}/${calls}`);
        }
      }
      if (memo.length === 0) memo.push('読み取りが終わりました。原本と見比べて、番号・小問・形式を確認してください。');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      if (abort.current === ctrl) {
        abort.current = null;
        setProgress(null);
        setNotes(memo);
      }
    }
  };

  const edit = (id: string, patch: Partial<OutlineRow>) => setOutline((o) => ({ ...o, rows: o.rows.map((r) => (r.id === id ? { ...r, ...patch } : r)) }));
  const remove = (id: string) => setOutline((o) => ({ ...o, rows: o.rows.filter((r) => r.id !== id) }));

  const close = () => {
    if (rows.length > 0 && !window.confirm('読み取った一覧を取り込まずに閉じますか?(読み直すと、また回数を消費します)')) return;
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[65] bg-black/60 flex items-start justify-center overflow-auto p-4" role="dialog" aria-label="問題PDFから枠を作る">
      <div className="w-full max-w-5xl rounded-xl border border-slate-700 bg-slate-900 shadow-xl mt-4">
        <div className="flex items-center px-4 py-3 border-b border-slate-800">
          <h2 className="text-sm font-bold text-slate-100">問題PDFから、大問・設問の枠を作る</h2>
          <button className="ml-auto p-1 rounded text-slate-400 hover:text-white hover:bg-slate-700 cursor-pointer" onClick={close} title="閉じる">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 text-xs text-slate-300">
          {!pdf ? (
            <p className="text-amber-300">先に、左側で問題のPDFを開いてください。</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1">
                  読むページ
                  <input value={pageSpec} onChange={(e) => setPageSpec(e.target.value)} disabled={busy} className={`${field} w-24`} aria-label="読むページ" placeholder="例: 2-9" />
                  <span className="text-slate-500">(全{pageCount || '…'}ページ。表紙や解答用紙は外すと節約できます)</span>
                </label>
                <label className="flex items-center gap-1">
                  <input type="checkbox" checked={split} disabled={busy} onChange={(e) => setSplit(e.target.checked)} />
                  見開きを左右に分けて読む
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-3 rounded border border-slate-800 bg-slate-950/60 px-3 py-2">
                <span>
                  この操作は約 <strong className="text-slate-100">{calls}回</strong> 消費します。
                  {next ? (
                    <>
                      {' '}
                      使うモデル: <span className="font-mono">{next.model}</span>(今日の残り <strong className="text-emerald-400">{next.remaining}</strong>回)
                    </>
                  ) : (
                    <span className="text-rose-400"> 今日使えるモデルの枠がありません。</span>
                  )}
                </span>
                <button
                  onClick={() => void run()}
                  disabled={busy || pages.length === 0 || !plan.canRun}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-medium cursor-pointer disabled:opacity-40"
                >
                  {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ScanText className="w-3.5 h-3.5" />}
                  {busy ? `読み取り中…(${progress})` : `読み取る(約${calls}回消費)`}
                </button>
                {busy && (
                  <button
                    onClick={() => {
                      abort.current?.abort();
                      abort.current = null;
                      setProgress(null);
                      setNotes(['中止しました。読めた分は、下に残っています。']);
                    }}
                    className="underline cursor-pointer"
                  >
                    中止
                  </button>
                )}
              </div>
            </>
          )}

          {error && (
            <p className="flex items-start gap-1 rounded border border-rose-800/60 bg-rose-950/30 px-3 py-2 text-rose-200">
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              {error}
            </p>
          )}
          {notes.map((n) => (
            <p key={n} className="text-sky-200">
              {n}
            </p>
          ))}

          {rows.length > 0 && (
            <>
              <div className="flex items-center gap-3">
                <h3 className="font-semibold text-slate-200">確認({rows.length}件)</h3>
                <span className="text-[11px] text-slate-500">まだ取り込まれていません。すでにある設問の、入力済みの内容は変わりません。</span>
                <button onClick={() => setOutline(emptyOutline())} disabled={busy} className="ml-auto underline cursor-pointer disabled:opacity-40">
                  一覧を空にする
                </button>
              </div>
              <div className="rounded-lg border border-slate-800 overflow-auto max-h-[48vh]">
                <table className="w-full">
                  <thead className="bg-slate-950 text-slate-400 sticky top-0">
                    <tr className="text-left">
                      <th className="px-2 py-1.5 w-8" aria-label="取り込む" />
                      <th className="px-1 py-1.5 font-medium">大問</th>
                      <th className="px-1 py-1.5 font-medium">設問</th>
                      <th className="px-1 py-1.5 font-medium">小問</th>
                      <th className="px-1 py-1.5 font-medium">形式</th>
                      <th className="px-1 py-1.5 font-medium">問題文・選択肢</th>
                      <th className="px-1 py-1.5 font-medium">状態</th>
                      <th className="w-8" aria-label="削除" />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const st = STATUS[statusOf(sections, r)];
                      const bad = r.apply && invalid(r);
                      return (
                        <tr key={r.id} className={`border-t border-slate-800 align-top ${r.apply ? '' : 'opacity-50'}`}>
                          <td className="px-2 py-1.5">
                            <input type="checkbox" checked={r.apply} onChange={(e) => edit(r.id, { apply: e.target.checked })} aria-label={`大問${r.section} ${r.label}${r.sub} を取り込む`} />
                          </td>
                          <td className="px-1 py-1">
                            <input value={r.section} onChange={(e) => edit(r.id, { section: e.target.value })} aria-label="大問" className={`${field} w-10`} />
                          </td>
                          <td className="px-1 py-1">
                            <input value={r.label} onChange={(e) => edit(r.id, { label: e.target.value })} aria-label="設問" className={`${field} w-14`} />
                          </td>
                          <td className="px-1 py-1">
                            <input value={r.sub} onChange={(e) => edit(r.id, { sub: e.target.value })} aria-label="小問" placeholder="なし" className={`${field} w-12`} />
                          </td>
                          <td className="px-1 py-1">
                            <select value={r.type} onChange={(e) => edit(r.id, { type: e.target.value as QuestionType })} aria-label="形式" className={field}>
                              {QUESTION_TYPES.map((t) => (
                                <option key={t} value={t}>
                                  {QUESTION_TYPE_LABEL[t]}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="px-1 py-1.5 text-[11px] text-slate-400 max-w-[24rem]">
                            <div className="line-clamp-2" title={r.text}>
                              {r.text || '(問題文なし)'}
                            </div>
                            {r.choices.length > 0 && (
                              <div className="line-clamp-2 text-slate-300" title={r.choices.map((c) => `${c.label} ${c.text}`).join('\n')}>
                                {r.choices.map((c) => `${c.label} ${c.text}`.trim()).join(' / ')}
                              </div>
                            )}
                          </td>
                          <td className={`px-1 py-1.5 whitespace-nowrap ${bad ? 'text-rose-300' : st.style}`}>
                            {bad ? (dup.has(r.id) ? '番号が重複' : '番号が空') : st.text}
                          </td>
                          <td className="py-1.5">
                            <button onClick={() => remove(r.id)} className="p-0.5 text-slate-400 hover:text-rose-300 cursor-pointer" title="この行を一覧から外す">
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => onApply(outline)}
                  disabled={busy || applyCount === 0}
                  className="px-4 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer disabled:opacity-40"
                >
                  チェックした {applyCount} 件を取り込む
                </button>
                <button onClick={close} className="px-3 py-2 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer">
                  取り込まずに閉じる
                </button>
                {rows.some((r) => r.apply && invalid(r)) && <span className="text-rose-300">赤い行は取り込まれません。番号を直してください。</span>}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
