import type { JSONContent } from '@tiptap/react';
import type {
  ChoiceExplanation,
  ExamSection,
  Question,
  QuestionType,
  SectionKind,
} from '../types/explain';
import { normalizePassages, passagesToText } from './explainPassages';

export const SECTION_KIND_LABEL: Record<SectionKind, string> = {
  listening: 'リスニング',
  dialogue: '対話文',
  composition: '英作文',
  reading: '長文読解',
  other: 'その他',
};

export const QUESTION_TYPE_LABEL: Record<QuestionType, string> = {
  choice: '選択',
  reorder: '語順整序',
  inflection: '語形変化',
  fillBlank: '語句記述',
  composition: '英作文',
  slideOrder: '並べ替え(図・スライド)',
  free: 'その他',
};

export const SECTION_KINDS = Object.keys(SECTION_KIND_LABEL) as SectionKind[];
export const QUESTION_TYPES = Object.keys(QUESTION_TYPE_LABEL) as QuestionType[];

const nowIso = (): string => new Date().toISOString();
const newId = (): string => crypto.randomUUID();

const KANA_CHOICES = ['ア', 'イ', 'ウ', 'エ'];

export function createChoice(label: string): ChoiceExplanation {
  return { id: newId(), label, isCorrect: false, reason: null };
}

export function defaultChoices(): ChoiceExplanation[] {
  return KANA_CHOICES.map(createChoice);
}

export function createQuestion(order: number, label = '', type: QuestionType = 'choice'): Question {
  return {
    id: newId(),
    order,
    label,
    type,
    correctAnswer: '',
    explanation: null,
    choices: type === 'choice' ? defaultChoices() : undefined,
    updatedAt: nowIso(),
  };
}

export function createSection(order: number, number = '', kind: SectionKind = 'other', title?: string): ExamSection {
  return {
    id: newId(),
    order,
    number,
    title,
    kind,
    updatedAt: nowIso(),
    deletedItemIds: [],
    passages: [],
    questions: [],
  };
}

// ---------------- 読み込み時の整え(欠けた項目・壊れたデータに強くする) ----------------

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const rich = (v: unknown): JSONContent | null =>
  v && typeof v === 'object' && (v as { type?: unknown }).type === 'doc' ? (v as JSONContent) : null;

function normalizeChoice(raw: unknown): ChoiceExplanation | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Partial<ChoiceExplanation>;
  return {
    id: str(c.id) || newId(),
    label: str(c.label),
    isCorrect: Boolean(c.isCorrect),
    text: typeof c.text === 'string' ? c.text : undefined,
    reason: rich(c.reason),
    reasonDraft: c.reasonDraft === true ? true : undefined,
  };
}

function normalizeQuestion(raw: unknown, index: number): Question | null {
  if (!raw || typeof raw !== 'object') return null;
  const q = raw as Partial<Question>;
  const type = (QUESTION_TYPES as string[]).includes(q.type as string) ? (q.type as QuestionType) : 'free';
  const choices = Array.isArray(q.choices)
    ? q.choices.map(normalizeChoice).filter((c): c is ChoiceExplanation => c !== null)
    : undefined;
  return {
    id: str(q.id) || newId(),
    order: num(q.order, index),
    parentId: typeof q.parentId === 'string' && q.parentId !== '' ? q.parentId : undefined,
    label: str(q.label),
    type,
    prompt: typeof q.prompt === 'string' ? q.prompt : undefined,
    questionText: typeof q.questionText === 'string' ? q.questionText : undefined,
    correctAnswer: str(q.correctAnswer),
    points: typeof q.points === 'number' ? q.points : undefined,
    explanation: rich(q.explanation),
    choices,
    modelAnswers: Array.isArray(q.modelAnswers) ? q.modelAnswers.filter((m): m is string => typeof m === 'string') : undefined,
    scoringNotes: typeof q.scoringNotes === 'string' ? q.scoringNotes : undefined,
    wordLimit: q.wordLimit && typeof q.wordLimit === 'object' ? { min: q.wordLimit.min, max: q.wordLimit.max } : undefined,
    commonErrors: typeof q.commonErrors === 'string' ? q.commonErrors : undefined,
    teacherNote: typeof q.teacherNote === 'string' ? q.teacherNote : undefined,
    updatedAt: str(q.updatedAt) || nowIso(),
  };
}

export function normalizeSections(raw: unknown): ExamSection[] {
  if (!Array.isArray(raw)) return [];
  const out: ExamSection[] = [];
  raw.forEach((r, i) => {
    if (!r || typeof r !== 'object') return;
    const s = r as Partial<ExamSection>;
    const kind = (SECTION_KINDS as string[]).includes(s.kind as string) ? (s.kind as SectionKind) : 'other';
    out.push({
      id: str(s.id) || newId(),
      order: num(s.order, i),
      number: str(s.number),
      title: typeof s.title === 'string' ? s.title : undefined,
      kind,
      updatedAt: str(s.updatedAt) || nowIso(),
      deletedItemIds: Array.isArray(s.deletedItemIds) ? s.deletedItemIds.filter((d): d is string => typeof d === 'string') : [],
      passages: normalizePassages(s.passages),
      questions: (Array.isArray(s.questions) ? s.questions : [])
        .map(normalizeQuestion)
        .filter((q): q is Question => q !== null),
      note: typeof s.note === 'string' ? s.note : undefined,
    });
  });
  return out;
}

export const bySectionOrder = (a: { order: number }, b: { order: number }): number => a.order - b.order;

// ---------------- 中身のチェック ----------------

/** リッチテキストに、文字も画像も1つも入っていないか(切り抜き画像だけの解説・理由も「入力あり」とみなす) */
export function isRichEmpty(doc: JSONContent | null | undefined): boolean {
  if (!doc) return true;
  const walk = (n: JSONContent): boolean => {
    if (n.type === 'explainImage' && typeof n.attrs?.src === 'string' && n.attrs.src !== '') return true;
    if (typeof n.text === 'string' && n.text.trim() !== '') return true;
    return (n.content ?? []).some(walk);
  };
  return !walk(doc);
}

// ---------------- 小問(「(1)」の下の「①」など) ----------------

/** ①②③…⑳。それ以降は (21) のような括弧つき数字 */
export const circled = (n: number): string => (n >= 1 && n <= 20 ? String.fromCharCode(0x2460 + n - 1) : `(${n})`);

/**
 * 設問を、親 → 小問 の順に並べて、字下げの深さをつける。
 * 親が見つからない小問(親だけが削除された場合など)は、通常の設問として扱う。
 */
export function orderedWithDepth(questions: Question[]): Array<{ q: Question; depth: 0 | 1; parent?: Question }> {
  const sorted = [...questions].sort(bySectionOrder);
  const byId = new Map(sorted.map((q) => [q.id, q]));
  const isChild = (q: Question): boolean => Boolean(q.parentId && byId.has(q.parentId) && !byId.get(q.parentId)?.parentId);
  const out: Array<{ q: Question; depth: 0 | 1; parent?: Question }> = [];
  for (const q of sorted) {
    if (isChild(q)) continue;
    out.push({ q, depth: 0 });
    for (const c of sorted) if (c.parentId === q.id && isChild(c)) out.push({ q: c, depth: 1, parent: q });
  }
  return out;
}

/** 印刷・一覧に出す番号。小問は親の番号とつなげる(例: 「(1)」+「①」→「(1)①」) */
export function fullLabel(q: Question, all: Question[]): string {
  const parent = q.parentId ? all.find((x) => x.id === q.parentId) : undefined;
  return parent && !parent.parentId ? `${parent.label}${q.label}` : q.label;
}

export interface MissingReason {
  questionId: string;
  questionLabel: string;
  choiceId: string;
  choiceLabel: string;
}

/** 選択問題で、理由が未入力の選択肢の一覧(全選択肢に理由が必要) */
export function missingChoiceReasons(section: ExamSection): MissingReason[] {
  const out: MissingReason[] = [];
  for (const { q } of orderedWithDepth(section.questions)) {
    if (q.type !== 'choice') continue;
    for (const c of q.choices ?? []) {
      if (isRichEmpty(c.reason)) {
        out.push({
          questionId: q.id,
          questionLabel: fullLabel(q, section.questions) || '(番号なし)',
          choiceId: c.id,
          choiceLabel: c.label,
        });
      }
    }
  }
  return out;
}

export function countMissingReasons(sections: ExamSection[]): number {
  return sections.reduce((n, s) => n + missingChoiceReasons(s).length, 0);
}

/** AIの下書きのままで、確認していない理由の数(選択問題だけ) */
export function countDraftReasons(sections: ExamSection[]): number {
  return sections.reduce(
    (n, s) => n + s.questions.reduce((m, q) => m + (q.type === 'choice' ? (q.choices ?? []).filter((c) => c.reasonDraft).length : 0), 0),
    0
  );
}

// ---------------- 並べ替え・削除 ----------------

/** order を 0,1,2… に振り直す(並べ替えの後に使う)。親 → 小問 のまとまりは保つ */
export function renumberQuestions(questions: Question[]): Question[] {
  const stamp = nowIso();
  return orderedWithDepth(questions).map(({ q }, i) => (q.order === i ? q : { ...q, order: i, updatedAt: stamp }));
}

/**
 * 設問(または小問)を、同じ階層の前後と入れ替える。
 * 親を動かすと小問も一緒に動き、小問は同じ親の下だけで動く。動かせなければ null。
 */
export function moveQuestionInGroup(questions: Question[], id: string, dir: -1 | 1): Question[] | null {
  const flat = orderedWithDepth(questions);
  const target = flat.find((x) => x.q.id === id);
  if (!target) return null;

  // 階層ごとに「かたまり」にする: 親は [親, 小問…]、小問は [小問] 1つ
  const groups: Question[][] = [];
  for (const { q, depth } of flat) {
    if (depth === 0) groups.push([q]);
    else groups[groups.length - 1].push(q);
  }

  let nextGroups: Question[][];
  if (target.depth === 0) {
    const i = groups.findIndex((g) => g[0].id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= groups.length) return null;
    nextGroups = [...groups];
    [nextGroups[i], nextGroups[j]] = [nextGroups[j], nextGroups[i]];
  } else {
    const gi = groups.findIndex((g) => g.some((x) => x.id === id));
    const g = groups[gi];
    const i = g.findIndex((x) => x.id === id);
    const j = i + dir;
    if (i < 1 || j < 1 || j >= g.length) return null; // 先頭は親。小問は親より上へは動かせない
    const swapped = [...g];
    [swapped[i], swapped[j]] = [swapped[j], swapped[i]];
    nextGroups = groups.map((x, k) => (k === gi ? swapped : x));
  }

  const stamp = nowIso();
  const orderOf = new Map<string, number>();
  nextGroups.flat().forEach((q, k) => orderOf.set(q.id, k));
  return questions.map((q) => {
    const k = orderOf.get(q.id);
    return k === undefined || q.order === k ? q : { ...q, order: k, updatedAt: stamp };
  });
}

/** 親の最後の小問の、すぐ後ろに入る order(間に入れるので、ほかの設問の order は動かさない) */
export function orderAfterGroup(questions: Question[], parentId: string): number {
  const flat = orderedWithDepth(questions);
  const idx = flat.findIndex((x) => x.q.id === parentId);
  if (idx < 0) return (flat[flat.length - 1]?.q.order ?? -1) + 1;
  let last = idx;
  while (last + 1 < flat.length && flat[last + 1].depth === 1 && flat[last + 1].parent?.id === parentId) last++;
  const prev = flat[last].q.order;
  const next = flat[last + 1]?.q.order;
  return next === undefined ? prev + 1 : (prev + next) / 2;
}

export function renumberSections(sections: ExamSection[]): ExamSection[] {
  const stamp = nowIso();
  return [...sections].sort(bySectionOrder).map((s, i) => (s.order === i ? s : { ...s, order: i, updatedAt: stamp }));
}

// ---------------- 大問の番号と並び順 ----------------

/** 番号が「1」「2」…のような数字なら、その値。それ以外(「A」「大問1」など)は null */
export const sectionNumberValue = (s: { number: string }): number | null => (/^\d+$/.test(s.number.trim()) ? Number(s.number.trim()) : null);

/** 使われていない、いちばん小さい番号(1,2,…)。途中の大問を消したあとに追加すると、その番号が出る */
export function nextFreeSectionNumber(sections: Array<{ number: string }>): string {
  const used = new Set(sections.map(sectionNumberValue).filter((n): n is number => n !== null));
  let n = 1;
  while (used.has(n)) n++;
  return String(n);
}

/** order を 0,1,2… に振り直して返す(順序が変わったものだけ、更新日時も更新する) */
function reindex(arr: ExamSection[]): ExamSection[] {
  const stamp = nowIso();
  return arr.map((s, k) => (s.order === k ? s : { ...s, order: k, updatedAt: stamp }));
}

/** 番号が数字の大問を、番号の位置に入れる(自分より大きい番号の、すぐ前)。数字でなければ、いちばん後ろ */
export function insertSectionByNumber(sections: ExamSection[], added: ExamSection): ExamSection[] {
  const sorted = [...sections].sort(bySectionOrder);
  const v = sectionNumberValue(added);
  let idx = sorted.length;
  if (v !== null) {
    const i = sorted.findIndex((s) => {
      const sv = sectionNumberValue(s);
      return sv !== null && sv > v;
    });
    if (i >= 0) idx = i;
  }
  return reindex([...sorted.slice(0, idx), added, ...sorted.slice(idx)]);
}

/** 番号が数字の大問を、番号順に並べる。数字でない大問は、いまの順のまま後ろに置く */
export function sortSectionsByNumber(sections: ExamSection[]): ExamSection[] {
  const sorted = [...sections].sort(bySectionOrder);
  const nums = sorted.filter((s) => sectionNumberValue(s) !== null);
  const others = sorted.filter((s) => sectionNumberValue(s) === null);
  nums.sort((a, b) => (sectionNumberValue(a) as number) - (sectionNumberValue(b) as number)); // 同じ番号は、いまの順を保つ(安定ソート)
  return reindex([...nums, ...others]);
}

/** すでに番号順か(数字の大問が、番号の小さい順に並び、数字でない大問が後ろにある) */
export function isSortedByNumber(sections: ExamSection[]): boolean {
  const sorted = [...sections].sort(bySectionOrder);
  const target = sortSectionsByNumber(sorted);
  return sorted.every((s, i) => s.id === target[i].id);
}

// ---------------- 初期テンプレート(SPEC §11 令和7年度 千葉県 本検査 の構成) ----------------

export function chibaTemplate(): ExamSection[] {
  const spec: Array<[string, SectionKind, string]> = [
    ['1', 'listening', 'リスニング'],
    ['2', 'listening', 'リスニング'],
    ['3', 'listening', 'リスニング'],
    ['4', 'listening', 'リスニング'],
    ['5', 'dialogue', '対話文(語形変化・語順整序)'],
    ['6', 'composition', '英作文'],
    ['7', 'reading', '長文(資料つき)'],
    ['8', 'reading', '長文(スピーチ)'],
    ['9', 'dialogue', '対話文(空所補充)'],
  ];
  return spec.map(([n, kind, title], i) => createSection(i, n, kind, title));
}

/** 大問・設問の文字だけを取り出す(ライブラリの全文検索用) */
export function sectionsToText(sections: ExamSection[]): string {
  const richText = (d: JSONContent | null | undefined): string => {
    if (!d) return '';
    const parts: string[] = [];
    const walk = (n: JSONContent) => {
      if (typeof n.text === 'string') parts.push(n.text);
      n.content?.forEach(walk);
    };
    walk(d);
    return parts.join(' ');
  };
  const out: string[] = [];
  for (const s of sections) {
    out.push(`大問${s.number}`, s.title ?? '', s.note ?? '', passagesToText(s.passages));
    for (const q of s.questions) {
      out.push(q.label, q.prompt ?? '', q.questionText ?? '', q.correctAnswer, richText(q.explanation), q.scoringNotes ?? '', q.commonErrors ?? '', q.teacherNote ?? '');
      out.push(...(q.modelAnswers ?? []));
      for (const c of q.choices ?? []) out.push(c.label, c.text ?? '', richText(c.reason));
    }
  }
  return out.join('\n');
}

/** 何も入っていない大問か(テンプレートを入れ直す前の確認用) */
export function hasAnyQuestionContent(sections: ExamSection[]): boolean {
  return sections.some((s) => s.questions.length > 0);
}
