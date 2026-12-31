import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, ScanText, Sparkles, X } from 'lucide-react';
import type { Passage, Question } from '../../types/explain';
import { planFor } from '../../services/aiRouter';
import type { AiPurpose } from '../../services/aiRouter';
import { useCrop } from '../../services/cropStore';
import { draftReasons, needsReason, passagesForPrompt, readChoices, richToText, splitChoices, textToRich } from '../../services/choiceAi';

interface ChoiceReasonPanelProps {
  question: Question;
  passages: Passage[]; // 同じ大問の本文(根拠として、いっしょに送る)
  parentText: string; // 小問のとき、親の設問の問題文
  onChange: (patch: Partial<Question>) => void;
  onClose: () => void;
}

const field = 'bg-slate-800 border border-slate-700 rounded px-2 py-1 text-xs text-slate-100';
const btn =
  'flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer disabled:opacity-40 disabled:cursor-default';

/** 選択肢の理由を、AIで下書きするための欄(問題文と選択肢の文を入れて、下書きを作る) */
export const ChoiceReasonPanel: React.FC<ChoiceReasonPanelProps> = ({ question, passages, parentText, onChange, onClose }) => {
  const crop = useCrop();
  const [paste, setPaste] = useState('');
  const [redo, setRedo] = useState(false);
  const [withPassage, setWithPassage] = useState(true);
  const [busy, setBusy] = useState<null | 'read' | 'choiceReason' | 'translate'>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [concern, setConcern] = useState('');
  const [error, setError] = useState<string | null>(null);

  // AIを待っている間に、先生が別の欄を直しても、その変更を消さないように、最新の値に対して反映する
  const latest = useRef({ question, onChange });
  useEffect(() => {
    latest.current = { question, onChange };
  });
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const choices = question.choices ?? [];
  const labels = choices.map((c) => c.label);
  const passageText = passagesForPrompt(passages);
  const targets = choices.filter((c) => needsReason(c, redo));
  const noCorrect = !choices.some((c) => c.isCorrect);
  const noText = !choices.some((c) => c.text?.trim());

  const applyTexts = (texts: string[], questionText: string) => {
    const { question: q, onChange: change } = latest.current;
    change({
      choices: (q.choices ?? []).map((c, i) => ({ ...c, text: texts[i] || undefined })), // 読めなかったものは空に戻す(前の文を残さない)
      ...(questionText ? { questionText } : {}),
    });
  };

  const run = async (kind: 'read' | 'choiceReason' | 'translate', job: (signal: AbortSignal) => Promise<void>) => {
    const ctrl = new AbortController();
    abort.current = ctrl;
    setBusy(kind);
    setError(null);
    setMessage(null);
    setConcern('');
    try {
      await job(ctrl.signal);
    } catch (e) {
      if (!ctrl.signal.aborted) setError((e as Error).message);
    } finally {
      if (abort.current === ctrl) {
        abort.current = null;
        setBusy(null);
      }
    }
  };

  const applyPaste = () => {
    const r = splitChoices(paste, labels);
    if (!r) {
      setError(`選択肢の記号(${labels.join('・')})が順番に見つかりませんでした。下の欄に、1つずつ入れることもできます。`);
      return;
    }
    applyTexts(r.texts, r.question);
    setPaste('');
    setError(null);
    setMessage('選択肢に分けました。内容を確認してください。');
  };

  const read = () =>
    run('read', async (signal) => {
      const image = crop?.ocr?.base64;
      if (!image) return;
      const r = await readChoices(image, labels, signal);
      if (signal.aborted) return;
      applyTexts(r.texts, r.question);
      const missing = labels.filter((_, i) => !r.texts[i]);
      setMessage(`読み取りました(${r.model})。原文と見比べてください。${missing.length > 0 ? `読めなかった選択肢: ${missing.join('・')}` : ''}`);
    });

  const draft = (purpose: 'choiceReason' | 'translate') =>
    run(purpose, async (signal) => {
      const r = await draftReasons({
        purpose,
        questionText: [parentText, question.questionText ?? ''].filter((t) => t.trim()).join('\n'),
        note: [question.prompt ?? '', richToText(question.explanation)].filter(Boolean).join('\n'),
        choices,
        targetIds: targets.map((c) => c.id),
        passage: withPassage ? passageText : '',
        signal,
      });
      if (signal.aborted) return;
      const { question: q, onChange: change } = latest.current;
      const before = new Map(choices.map((c) => [c.id, c]));
      let written = 0;
      let skipped = 0;
      const next = (q.choices ?? []).map((c) => {
        const text = r.reasons.get(c.id);
        if (!text) return c;
        // 待っている間に、先生が理由や○×を変えていたら、そちらを優先する
        if (c.reason !== before.get(c.id)?.reason || c.isCorrect !== before.get(c.id)?.isCorrect) {
          skipped++;
          return c;
        }
        written++;
        return { ...c, reason: textToRich(text), reasonDraft: true };
      });
      if (written > 0) change({ choices: next });
      setConcern(r.concern);
      setMessage(
        `${written}件の理由を下書きしました(${r.model})。誤りを含むことがあるので、確認してください。` +
          (skipped > 0 ? ` 途中で変更された ${skipped}件は、そのままにしました。` : '') +
          (written + skipped < targets.length ? ' 一部は返りませんでした(もう一度実行できます)。' : '')
      );
    });

  const planText = (purpose: AiPurpose) => {
    const plan = planFor(purpose);
    const m = plan.models.find((x) => x.model === plan.next);
    return { canRun: plan.canRun, text: m ? `${m.model}・今日の残り ${m.remaining}回` : '今日の枠がありません' };
  };
  const ocr = planText('ocr');
  const lite = planText('choiceReason');
  const flash = planText('translate');
  const blocked = busy !== null || noCorrect || noText || targets.length === 0;

  return (
    <div className="rounded-lg border border-sky-800 bg-slate-950/60 p-3 space-y-3 text-xs text-slate-300">
      <div className="flex items-center gap-2">
        <span className="font-bold text-slate-100">AIで理由の下書きを作る</span>
        <button className="ml-auto text-slate-400 hover:text-white cursor-pointer" onClick={onClose} title="閉じる">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="space-y-2">
        <p className="text-[11px] text-slate-400">1. 問題文と選択肢を入れます(AIに渡すためのもので、印刷には出ません)</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="space-y-1">
            {crop?.ocr ? (
              <img src={crop.dataUrl} alt="切り抜き" className="max-h-28 max-w-full rounded border border-slate-700 bg-white" />
            ) : (
              <p className="text-[11px] text-slate-500">PDFの「切り抜き」で、この設問(問題文と選択肢)を囲むと、ここに出ます。</p>
            )}
            <button className={btn} disabled={busy !== null || !crop?.ocr || !ocr.canRun} onClick={() => void read()} title={ocr.text}>
              {busy === 'read' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ScanText className="w-3.5 h-3.5" />}
              {busy === 'read' ? '読み取り中…' : '切り抜きから読み取る(1回消費)'}
            </button>
          </div>
          <div className="space-y-1">
            <textarea
              value={paste}
              onChange={(e) => setPaste(e.target.value)}
              rows={3}
              placeholder={`文字があれば、ここに貼り付け(例: ${labels[0] ?? 'ア'} She likes ... ${labels[1] ?? 'イ'} He went ...)`}
              aria-label="問題文と選択肢の貼り付け"
              className={`${field} w-full`}
            />
            <button className={btn} disabled={!paste.trim()} onClick={applyPaste}>
              選択肢に分ける(AIなし)
            </button>
          </div>
        </div>
        <label className="block text-[11px] text-slate-400">
          問題文
          <textarea
            value={question.questionText ?? ''}
            onChange={(e) => onChange({ questionText: e.target.value || undefined })}
            rows={2}
            className={`${field} w-full`}
          />
        </label>
        {choices.map((c) => (
          <label key={c.id} className="flex items-center gap-2">
            <span className={`w-10 shrink-0 text-center ${c.isCorrect ? 'text-emerald-400 font-bold' : ''}`}>
              {c.isCorrect ? '○' : '×'} {c.label}
            </span>
            <input
              value={c.text ?? ''}
              onChange={(e) => onChange({ choices: choices.map((x) => (x.id === c.id ? { ...x, text: e.target.value || undefined } : x)) })}
              aria-label={`選択肢${c.label}の文`}
              className={`${field} flex-1 min-w-0`}
            />
          </label>
        ))}
      </div>

      <div className="space-y-2 border-t border-slate-800 pt-2">
        <p className="text-[11px] text-slate-400">2. 理由を作ります(対象 {targets.length}件。空の理由と、未確認の下書きだけ)</p>
        <div className="flex flex-wrap items-center gap-3 text-[11px]">
          {passageText && (
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={withPassage} onChange={(e) => setWithPassage(e.target.checked)} />
              この大問の本文も、根拠として送る
            </label>
          )}
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={redo} onChange={(e) => setRedo(e.target.checked)} />
            手で書いた理由・確認済みの理由も、作り直す
          </label>
        </div>
        {!passageText && <p className="text-[11px] text-slate-500">この大問には本文が入っていません。長文の問題では、先に本文を入れると、根拠が正確になります。</p>}
        {noCorrect && <p className="text-amber-400">先に、下の選択肢で正解に○を付けてください。</p>}
        {!noCorrect && noText && <p className="text-amber-400">選択肢の文を入れると、作れるようになります。</p>}
        <div className="flex flex-wrap items-center gap-2">
          <button className={`${btn} !bg-emerald-600 !border-emerald-500 !text-white`} disabled={blocked || !lite.canRun} onClick={() => void draft('choiceReason')} title={lite.text}>
            {busy === 'choiceReason' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            {busy === 'choiceReason' ? '作成中…' : '下書きを作る(1回消費)'}
          </button>
          <button className={btn} disabled={blocked || !flash.canRun} onClick={() => void draft('translate')} title={flash.text}>
            {busy === 'translate' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            {busy === 'translate' ? '作成中…' : 'Flashで作る(1回消費)'}
          </button>
          {busy !== null && (
            <button className={btn} onClick={() => abort.current?.abort()}>
              中止
            </button>
          )}
          <span className="text-[11px] text-slate-500">
            通常: {lite.text} / Flash: {flash.text}
          </span>
        </div>
      </div>

      {concern && (
        <p className="flex items-start gap-1 rounded border border-amber-700/60 bg-amber-950/30 px-2 py-1 text-amber-200">
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          正解の付け方を確認してください(AIの指摘): {concern}
        </p>
      )}
      {message && <p className="text-emerald-300">{message}</p>}
      {error && <p className="text-rose-300">{error}</p>}
    </div>
  );
};
