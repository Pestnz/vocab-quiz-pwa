import { AiError, callGeminiJson } from './aiRouter';
import type { AiPart } from './aiRouter';
import type { PageImage } from './pdfImages';
import type { ExamSection, Question, QuestionType, SectionKind } from '../types/explain';
import { normalizeLabel, normalizeSectionNo } from './answerKey';
import {
  QUESTION_TYPES,
  SECTION_KINDS,
  circled,
  createChoice,
  createQuestion,
  createSection,
  insertSectionByNumber,
  orderAfterGroup,
  orderedWithDepth,
  renumberQuestions,
} from './explainSections';

/**
 * 問題PDFから、大問・設問・小問の枠組みを取り込む。
 * AIの読み取り(1画像1回) → 一覧(OutlineRow)で先生が確認・修正 → 反映、の順。
 * 反映では、足りない設問だけを足す。すでにある設問は、空の「問題文」「選択肢の文」だけを補い、入力済みの内容は変えない。
 */

export interface OutlineRow {
  id: string;
  section: string; // 大問番号
  label: string; // 設問番号 '(1)'
  sub: string; // 小問 '①'(なければ空)
  type: QuestionType;
  text: string; // 問題文(短く)
  choices: Array<{ label: string; text: string }>;
  apply: boolean;
}

export interface OutlineSection {
  number: string;
  kind: SectionKind;
  title: string;
}

export interface Outline {
  sections: OutlineSection[];
  rows: OutlineRow[];
}

export const emptyOutline = (): Outline => ({ sections: [], rows: [] });

// ---------------- 読み取り(AI) ----------------

const OUTLINE_SYSTEM = `You analyse the STRUCTURE of a Japanese high-school entrance exam paper (English). The image is one page. List its big questions (大問) and every question that a student must answer, in reading order (for vertical two-column pages, left column first).

"sections": each 大問 whose heading appears on this page: "number" (e.g. "7"), "kind", and "title" (a short Japanese description you write, e.g. "長文(スピーチ)", under 15 characters).
- kind: "listening", "dialogue" (対話文), "composition" (英作文), "reading" (長文・資料読解) or "other".

"questions": one item per answer the student gives:
- "section": the 大問 number it belongs to. If the page starts in the middle of a 大問, use the number given as the continuing one.
- "label": the question number as printed, e.g. "(1)" or "No.1". Empty string if the 大問 has only one question without a number.
- "sub": only when a numbered question is divided into smaller answers (e.g. ①② under (1), or blanks ( A )( B ) that are answered separately under (1)): the smaller mark, e.g. "①". Otherwise an empty string. Give one item per sub, and do not add an extra item for the parent.
- "type": "choice" (choose one symbol), "reorder" (put words or symbols in order to complete a sentence), "inflection" (change the form of one word), "fillBlank" (write a word or short phrase), "composition" (write sentences freely, with a word limit), "slideOrder" (put pictures, slides or events in order) or "free" (anything else, e.g. an answer in Japanese).
- "text": the instruction or question sentence only, at most about 150 characters. NEVER transcribe the reading passage or dialogue.
- "choices": the answer choices with "label" (e.g. "ア", "A") and "text". For pictures or graphs, a short Japanese description. Empty array if there are none.

Underlined parts, blanks and numbers inside a passage are not questions by themselves. Do not solve anything. Do not invent questions. A cover page or answer sheet has no questions: return empty arrays. Return only JSON.`;

const NO_TEXT = '\nIMPORTANT: For this page return "text" as an empty string and every choice "text" as an empty string. Return only numbers, types and labels.';

const OUTLINE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    sections: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { number: { type: 'STRING' }, kind: { type: 'STRING', enum: SECTION_KINDS }, title: { type: 'STRING' } },
        required: ['number', 'kind'],
      },
    },
    questions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          section: { type: 'STRING' },
          label: { type: 'STRING' },
          sub: { type: 'STRING' },
          type: { type: 'STRING', enum: QUESTION_TYPES },
          text: { type: 'STRING' },
          choices: {
            type: 'ARRAY',
            items: { type: 'OBJECT', properties: { label: { type: 'STRING' }, text: { type: 'STRING' } }, required: ['label'] },
          },
        },
        required: ['section', 'label', 'type'],
      },
    },
  },
  required: ['sections', 'questions'],
};

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** 小問の記号をそろえる: 「1」「(1)」→「①」。「A」「( A )」などは、括弧と空白だけ外す */
export function normalizeSub(raw: string): string {
  const s = normalizeLabel(raw);
  const n = /^\((\d+)\)$/.exec(s);
  return n ? circled(Number(n[1])) : s.replace(/[()]/g, '');
}

/** 1ページ分の応答を整える。大問が書かれていない設問は、直前の大問(前のページからの続き)に入れる */
export function sanitizeOutline(raw: unknown, continuing: string): Outline {
  const data = obj(raw);
  const sections: OutlineSection[] = [];
  for (const r of list(data.sections).map(obj)) {
    const number = normalizeSectionNo(str(r.number));
    if (!number || sections.some((s) => s.number === number)) continue;
    const kind = (SECTION_KINDS as string[]).includes(str(r.kind)) ? (r.kind as SectionKind) : 'other';
    sections.push({ number, kind, title: str(r.title).slice(0, 30) });
  }
  const rows: OutlineRow[] = [];
  let last = continuing || sections[0]?.number || '';
  for (const q of list(data.questions).map(obj)) {
    const section = normalizeSectionNo(str(q.section)) || last;
    if (!section) continue;
    last = section;
    let label = normalizeLabel(str(q.label));
    let sub = normalizeSub(str(q.sub));
    // 「(1)①」のように、番号の中に小問が入って返ってきたら分ける
    const joined = /^(\(\d+\))([①-⑳])$/.exec(label);
    if (joined) {
      label = joined[1];
      sub = sub || joined[2];
    }
    const choices = list(q.choices)
      .map(obj)
      .map((c) => ({ label: str(c.label).normalize('NFKC').replace(/[()\s.、:]/g, ''), text: str(c.text) }))
      .filter((c) => c.label !== '');
    let type = (QUESTION_TYPES as string[]).includes(str(q.type)) ? (q.type as QuestionType) : 'free';
    if (choices.length >= 2 && (type === 'free' || type === 'fillBlank')) type = 'choice';
    rows.push({ id: crypto.randomUUID(), section, label: label || '(1)', sub, type, text: str(q.text).slice(0, 400), choices, apply: true });
  }
  return { sections, rows };
}

const keyOf = (r: { section: string; label: string; sub: string }): string =>
  `${normalizeSectionNo(r.section)}|${normalizeLabel(r.label)}|${normalizeSub(r.sub)}`;

/** 読み取った分を、いまの一覧に足す。同じ設問(ページをまたいだものなど)は1つにまとめ、足りない内容だけを補う */
export function mergeOutline(base: Outline, more: Outline): Outline {
  const sections = [...base.sections];
  for (const s of more.sections) if (!sections.some((x) => x.number === s.number)) sections.push(s);
  const rows = base.rows.map((r) => ({ ...r }));
  for (const r of more.rows) {
    const same = rows.find((x) => keyOf(x) === keyOf(r));
    if (!same) {
      rows.push(r);
      continue;
    }
    if (!same.text) same.text = r.text;
    if (same.choices.length === 0 && r.choices.length > 0) {
      same.choices = r.choices;
      same.type = r.type;
    } else {
      same.choices = same.choices.map((c) => ({ ...c, text: c.text || r.choices.find((x) => x.label === c.label)?.text || '' }));
    }
  }
  return { sections, rows };
}

export interface OutlineReadResult {
  outline: Outline;
  model: string;
  withoutText: boolean; // 文を読むと止められたので、番号と形式だけを読んだ
}

/** 1枚の画像を読む(1回)。「既存の文章の再現」とみなされて止められたら、文を省いて、もう1回だけ読む */
export async function readOutlinePage(image: PageImage, continuing: string, signal?: AbortSignal): Promise<OutlineReadResult> {
  const parts: AiPart[] = [
    { text: continuing ? `The previous page ended in 大問${continuing}.` : 'This is the first page.' },
    { inlineData: { mimeType: 'image/jpeg', data: image.base64 } },
  ];
  const call = (system: string) =>
    callGeminiJson<unknown>({ purpose: 'ocr', parts, system, schema: OUTLINE_SCHEMA, temperature: 0, maxOutputTokens: 8000, timeoutMs: 90_000, signal });
  try {
    const { data, model } = await call(OUTLINE_SYSTEM);
    return { outline: sanitizeOutline(data, continuing), model, withoutText: false };
  } catch (e) {
    if (!(e instanceof AiError) || e.code !== 'recitation') throw e;
    const { data, model } = await call(OUTLINE_SYSTEM + NO_TEXT);
    return { outline: sanitizeOutline(data, continuing), model, withoutText: true };
  }
}

// ---------------- 照合と反映 ----------------

const findSection = (sections: ExamSection[], number: string): ExamSection | undefined =>
  sections.find((s) => normalizeSectionNo(s.number) === normalizeSectionNo(number));
const findTop = (s: ExamSection | undefined, label: string): Question | undefined =>
  s && orderedWithDepth(s.questions).find(({ q, depth }) => depth === 0 && normalizeLabel(q.label) === normalizeLabel(label))?.q;
const findSub = (s: ExamSection | undefined, parent: Question | undefined, sub: string): Question | undefined =>
  parent && s?.questions.find((q) => q.parentId === parent.id && normalizeSub(q.label) === normalizeSub(sub));

export type OutlineStatus = 'new' | 'newSection' | 'exists';

export function statusOf(sections: ExamSection[], r: OutlineRow): OutlineStatus {
  const sec = findSection(sections, r.section);
  if (!sec) return 'newSection';
  const top = findTop(sec, r.label);
  return (r.sub ? findSub(sec, top, r.sub) : top) ? 'exists' : 'new';
}

/** 同じ番号の行が2つ以上あるもの(あとの行は取り込めないので、直してもらう) */
export function duplicateRowIds(rows: OutlineRow[]): Set<string> {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const r of rows) {
    if (!r.apply) continue;
    const k = keyOf(r);
    if (seen.has(k)) dup.add(r.id);
    seen.add(k);
  }
  return dup;
}

const numberIn = (label: string): number | null => {
  const m = /^\((\d+)\)$/.exec(normalizeLabel(label));
  return m ? Number(m[1]) : null;
};

/** 番号の位置に入る order(自分より大きい番号の、すぐ前)。番号で決まらなければ、いちばん後ろ */
function orderForTop(questions: Question[], label: string): number {
  const flat = orderedWithDepth(questions);
  const n = numberIn(label);
  const i = n === null ? -1 : flat.findIndex(({ q, depth }) => depth === 0 && (numberIn(q.label) ?? -1) > n);
  if (i < 0) return flat.length > 0 ? Math.max(...flat.map(({ q }) => q.order)) + 1 : 0;
  return i === 0 ? flat[0].q.order - 1 : (flat[i - 1].q.order + flat[i].q.order) / 2;
}

function newQuestion(r: OutlineRow, order: number, label: string, parentId?: string): Question {
  const q = createQuestion(order, label, r.type);
  if (r.type === 'choice' && r.choices.length >= 2) {
    q.choices = r.choices.map((c) => ({ ...createChoice(c.label), text: c.text || undefined }));
  }
  return { ...q, parentId, questionText: r.text || undefined };
}

/** すでにある設問は、空の「問題文」と「選択肢の文」だけを補う。補うものがなければ、そのまま返す */
function fillBlanks(q: Question, r: OutlineRow, stamp: string): Question {
  const questionText = q.questionText?.trim() ? q.questionText : r.text || undefined;
  const choices = q.choices?.map((c) => {
    if (c.text?.trim()) return c;
    const text = r.choices.find((x) => x.label === c.label.normalize('NFKC').trim())?.text;
    return text ? { ...c, text } : c;
  });
  const changed = questionText !== q.questionText || choices?.some((c, i) => c !== q.choices?.[i]);
  return changed ? { ...q, questionText, choices, updatedAt: stamp } : q;
}

/** チェックの入った行を反映した、新しい大問の一覧を返す(元は変更しない) */
export function applyOutline(sections: ExamSection[], outline: Outline): ExamSection[] {
  const stamp = new Date().toISOString();
  const dup = duplicateRowIds(outline.rows);
  const rows = outline.rows.filter((r) => r.apply && !dup.has(r.id) && normalizeSectionNo(r.section) && r.label.trim());
  let result = sections;

  for (const r of rows) {
    let sec = findSection(result, r.section);
    if (!sec) {
      const info = outline.sections.find((s) => s.number === normalizeSectionNo(r.section));
      sec = createSection(result.length > 0 ? Math.max(...result.map((s) => s.order)) + 1 : 0, normalizeSectionNo(r.section), info?.kind ?? 'other', info?.title || undefined);
      result = insertSectionByNumber(result, sec);
    }
    const secId = sec.id;
    let questions = sec.questions;
    let top = findTop(sec, r.label);

    if (r.sub) {
      if (!top) {
        // 小問をまとめるだけの親。選択問題にすると「理由が未入力」になるので「その他」にする
        top = createQuestion(orderForTop(questions, r.label), r.label.trim(), 'free');
        questions = [...questions, top];
      }
      const parent = top;
      const sub = findSub({ ...sec, questions }, parent, r.sub);
      questions = sub
        ? questions.map((q) => (q.id === sub.id ? fillBlanks(q, r, stamp) : q))
        : [...questions, newQuestion(r, orderAfterGroup(questions, parent.id), r.sub.trim(), parent.id)];
    } else if (top) {
      const id = top.id;
      questions = questions.map((q) => (q.id === id ? fillBlanks(q, r, stamp) : q));
    } else {
      // 小問の親として読まれた行(同じ番号の小問がある)は、まとめ役なので「その他」にする
      const isParent = rows.some((x) => x.sub && x.section === r.section && normalizeLabel(x.label) === normalizeLabel(r.label));
      questions = [...questions, newQuestion(isParent ? { ...r, type: 'free' } : r, orderForTop(questions, r.label), r.label.trim())];
    }
    if (questions !== sec.questions) {
      const next = questions.length > sec.questions.length ? renumberQuestions(questions) : questions;
      result = result.map((s) => (s.id === secId ? { ...s, questions: next } : s));
    }
  }
  return result;
}
