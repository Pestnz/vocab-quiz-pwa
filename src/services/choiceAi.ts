import type { JSONContent } from '@tiptap/react';
import { AiError, callGeminiJson } from './aiRouter';
import type { AiPurpose } from './aiRouter';
import type { ChoiceExplanation, Passage } from '../types/explain';
import { isRichEmpty } from './explainSections';
import { bySentenceOrder } from './explainPassages';

/**
 * 選択肢の理由の下書き。
 * - 正解はAIに決めさせず、○×を渡して、理由だけを書かせる
 * - 出力はすべて下書き(reasonDraft)。先生が確認するまで「未確認」として扱う
 * - 問題文と選択肢の文は、AIに渡すためのもの。印刷には出さない
 */

const normLabel = (s: string): string => s.normalize('NFKC').replace(/[()\s.、:]/g, '');

// ---------------- 選択肢の文の取り込み ----------------

export interface ChoiceTexts {
  question: string;
  texts: string[]; // 選択肢の並び順。取り出せなかったものは空
}

/** 貼り付けた文字を、選択肢の記号(ア・イ…、A・B…)の位置で分ける(AIなし)。先頭の記号より前は、問題文とみなす */
export function splitChoices(raw: string, labels: string[]): ChoiceTexts | null {
  const text = raw.normalize('NFKC').replace(/\r\n?/g, '\n');
  const found: Array<{ start: number; end: number }> = [];
  let from = 0;
  for (const label of labels) {
    const l = normLabel(label).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!l) return null;
    // 英字の記号は、冠詞の A などと紛れるので、行頭か、直後に「.」「)」などがあるものだけを記号とみなす
    const re = /^[A-Za-z0-9]+$/.test(l)
      ? new RegExp(`(?:^|\\n)[ \\t]*\\(?${l}(?:[.):、]|[ \\t])[ \\t]*|[ \\t]\\(?${l}[.):、][ \\t]*`, 'g')
      : new RegExp(`(?:^|\\s)\\(?${l}[.):、\\s]*`, 'g');
    re.lastIndex = from;
    const m = re.exec(text);
    if (!m) return null;
    found.push({ start: m.index, end: m.index + m[0].length });
    from = m.index + m[0].length;
  }
  if (found.length === 0) return null;
  const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();
  return {
    question: text.slice(0, found[0].start).trim(),
    texts: found.map((f, i) => clean(text.slice(f.end, found[i + 1]?.start ?? text.length))),
  };
}

const READ_SYSTEM = `You read one multiple-choice question from an image of a Japanese high-school entrance exam paper.
Return:
- "question": the question statement as printed (instructions and the sentence with the blank, if any). Empty string if it is not in the image.
- "choices": each choice with its printed "label" and "text" exactly as written. Do not translate, correct or add anything. If a choice is a picture or graph, describe it briefly in Japanese in "text".
Do not solve the question. Return only JSON.`;

const READ_SCHEMA = {
  type: 'OBJECT',
  properties: {
    question: { type: 'STRING' },
    choices: {
      type: 'ARRAY',
      items: { type: 'OBJECT', properties: { label: { type: 'STRING' }, text: { type: 'STRING' } }, required: ['label', 'text'] },
    },
  },
  required: ['choices'],
};

/** 切り抜いた画像から、問題文と選択肢の文を読み取る(1回) */
export async function readChoices(imageBase64: string, labels: string[], signal?: AbortSignal): Promise<ChoiceTexts & { model: string }> {
  const { data, model } = await callGeminiJson<{ question?: unknown; choices?: Array<{ label?: unknown; text?: unknown }> }>({
    purpose: 'ocr',
    parts: [
      { text: `Read the question and its choices (labels: ${labels.join(', ')}).` },
      { inlineData: { mimeType: 'image/jpeg', data: imageBase64 } },
    ],
    system: READ_SYSTEM,
    schema: READ_SCHEMA,
    timeoutMs: 45_000,
    signal,
  });
  const rows = (Array.isArray(data.choices) ? data.choices : [])
    .map((c) => ({ label: normLabel(String(c?.label ?? '')), text: String(c?.text ?? '').trim() }))
    .filter((c) => c.text !== '');
  let texts = labels.map((l) => rows.find((r) => r.label === normLabel(l))?.text ?? '');
  // 記号の表記が違うだけ(ア と a など)で数が合うときは、並び順で当てはめる
  if (texts.every((t) => t === '') && rows.length === labels.length) texts = rows.map((r) => r.text);
  if (texts.every((t) => t === '')) throw new AiError('empty', '選択肢を読み取れませんでした。1つの設問だけを切り抜き直すか、文字を貼り付けてください。');
  return { question: typeof data.question === 'string' ? data.question.trim() : '', texts, model };
}

// ---------------- 理由の下書き ----------------

const REASON_SYSTEM = `You help a Japanese cram-school English teacher write answer explanations for a high-school entrance exam. The readers are third-year junior high school students (age 14-15).
You get one multiple-choice question, its choices, and which choices are correct (decided by the official answer key). For each requested choice, write the reason in Japanese.

Rules:
- The given correct / incorrect marks are final. Never change them. Explain a correct choice by its evidence, and an incorrect choice by the specific point that makes it wrong.
- 1 or 2 short sentences each (about 30-90 Japanese characters), polite です・ます style, easy words. Do not begin with the choice label or with 正解/不正解.
- Be concrete: name the grammar rule, the word meaning, or the part of the passage that decides it. If you quote the passage, quote at most 8 words of English. Never write only "本文と合わないため".
- Use only the question, the choices and the passage given. If the evidence is not included (for example a listening script or a picture you cannot see), do not invent it: write what can be said and add "(要確認)" at the end.
- "concern": normally an empty string. Only if the marked answer clearly seems to contradict the material, explain why in one Japanese sentence so the teacher can check it.
Return only JSON.`;

const REASON_SCHEMA = {
  type: 'OBJECT',
  properties: {
    reasons: {
      type: 'ARRAY',
      items: { type: 'OBJECT', properties: { no: { type: 'NUMBER' }, reason: { type: 'STRING' } }, required: ['no', 'reason'] },
    },
    concern: { type: 'STRING' },
  },
  required: ['reasons'],
};

const MAX_PASSAGE_CHARS = 12_000;

export function passagesForPrompt(passages: Passage[]): string {
  return passages
    .map((p) => [p.title ? `[${p.title}]` : '', ...[...p.sentences].sort(bySentenceOrder).map((s) => (s.speaker ? `${s.speaker}: ${s.en}` : s.en))].filter(Boolean).join('\n'))
    .filter((t) => t.trim() !== '')
    .join('\n\n')
    .slice(0, MAX_PASSAGE_CHARS);
}

/** 下書きを入れてよい選択肢か。手で書いた理由と、確認済みの理由は、redo のときだけ作り直す */
export const needsReason = (c: ChoiceExplanation, redo: boolean): boolean => redo || isRichEmpty(c.reason) || c.reasonDraft === true;

export interface ReasonParams {
  purpose: Extract<AiPurpose, 'choiceReason' | 'translate'>; // choiceReason = Lite / translate = Flash
  questionText: string;
  note: string; // 設問の要点・解説(あれば)
  choices: ChoiceExplanation[];
  targetIds: string[];
  passage: string;
  signal?: AbortSignal;
}

export async function draftReasons(p: ReasonParams): Promise<{ reasons: Map<string, string>; concern: string; model: string }> {
  const wanted = new Set(p.targetIds);
  const list = p.choices.map((c, i) => `${i + 1}. [${c.isCorrect ? 'CORRECT' : 'INCORRECT'}] ${c.label}: ${c.text?.trim() || '(no text)'}`).join('\n');
  const nos = p.choices.flatMap((c, i) => (wanted.has(c.id) ? [i + 1] : []));
  const prompt = [
    p.passage && `Passage:\n"""\n${p.passage}\n"""`,
    `Question:\n"""\n${p.questionText.trim() || '(not given)'}\n"""`,
    p.note.trim() && `Teacher's own notes on this question:\n"""\n${p.note.trim().slice(0, 2000)}\n"""`,
    `Choices:\n${list}`,
    `Write the reason for these numbers: ${nos.join(', ')}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  const { data, model } = await callGeminiJson<{ reasons?: Array<{ no?: unknown; reason?: unknown }>; concern?: unknown }>({
    purpose: p.purpose,
    parts: [{ text: prompt }],
    system: REASON_SYSTEM,
    schema: REASON_SCHEMA,
    temperature: 0.3,
    timeoutMs: 60_000,
    signal: p.signal,
  });
  const reasons = new Map<string, string>();
  for (const r of Array.isArray(data.reasons) ? data.reasons : []) {
    const c = p.choices[Number(r?.no) - 1];
    const text = typeof r?.reason === 'string' ? r.reason.trim() : '';
    if (c && wanted.has(c.id) && text) reasons.set(c.id, text);
  }
  if (reasons.size === 0) throw new AiError('empty', 'AIから理由が返りませんでした。もう一度試すか、手で入力してください。');
  return { reasons, concern: typeof data.concern === 'string' ? data.concern.trim() : '', model };
}

export const textToRich = (text: string): JSONContent => ({
  type: 'doc',
  content: text.split(/\n+/).map((t) => ({ type: 'paragraph', content: t ? [{ type: 'text', text: t }] : [] })),
});

export function richToText(doc: JSONContent | null | undefined): string {
  const parts: string[] = [];
  const walk = (n: JSONContent) => {
    if (typeof n.text === 'string') parts.push(n.text);
    n.content?.forEach(walk);
  };
  if (doc) walk(doc);
  return parts.join(' ').trim();
}
