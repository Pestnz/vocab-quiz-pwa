import type { ExamSection, Question } from '../types/explain';
import { normalizeAnswer } from './answerKey';
import { bySectionOrder, fullLabel, isRichEmpty, orderedWithDepth } from './explainSections';

/** 印刷前チェック(AIなし)。error = 直した方がよい誤り・書き忘れ / warn = 念のための確認 */
export interface CheckIssue {
  level: 'error' | 'warn';
  where: string; // 例: '大問3 (2)'
  text: string;
}

export interface SectionPoints {
  number: string;
  points: number;
}

export interface CheckResult {
  issues: CheckIssue[]; // error が先。同じ中では、大問・設問の順
  total: number; // 配点の合計
  perSection: SectionPoints[];
  hasPoints: boolean;
}

const FULL_MARKS = 100;
const norm = (s: string): string => normalizeAnswer(s).replace(/[()\s]/g, '');

/** 「正解」欄の文字を、選択肢の記号の一覧にする(「ア」「ア、ウ」「アウ」など)。記号だけでできていなければ null */
export function answerLabels(answer: string, labels: string[]): string[] | null {
  const known = [...new Set(labels.map(norm).filter(Boolean))].sort((a, b) => b.length - a.length);
  let rest = norm(answer).replace(/[,、。・/→と]/g, ' ');
  const out: string[] = [];
  while ((rest = rest.trimStart()) !== '') {
    const hit = known.find((l) => rest.startsWith(l));
    if (!hit) return null;
    out.push(hit);
    rest = rest.slice(hit.length);
  }
  return out.length > 0 ? [...new Set(out)] : null;
}

function checkChoice(q: Question, add: (level: CheckIssue['level'], text: string) => void): void {
  const choices = q.choices ?? [];
  const answer = q.correctAnswer.trim();
  const marked = choices.filter((c) => c.isCorrect).map((c) => c.label);
  if (choices.length === 0) {
    add('error', '選択肢がありません');
    return;
  }
  if (new Set(choices.map((c) => norm(c.label))).size < choices.length) add('error', '選択肢の記号が重なっているか、空のものがあります');

  if (!answer) add('error', '「正解」が未入力です');
  if (marked.length === 0) add('error', '○の付いた選択肢がありません');
  if (answer && marked.length > 0) {
    const labels = answerLabels(answer, choices.map((c) => c.label));
    if (!labels) add('error', `「正解」の「${answer}」が、選択肢の記号と合いません`);
    else if (labels.length !== marked.length || !marked.every((m) => labels.includes(norm(m)))) {
      add('error', `「正解」は「${answer}」ですが、○は「${marked.join('・')}」に付いています`);
    }
  }
  const empty = choices.filter((c) => isRichEmpty(c.reason)).map((c) => c.label || '?');
  if (empty.length > 0) add('error', `理由が未入力です: ${empty.join('・')}`);
  const drafts = choices.filter((c) => c.reasonDraft).map((c) => c.label || '?');
  if (drafts.length > 0) add('warn', `理由がAIの下書きのままです: ${drafts.join('・')}`);
}

/** まだ何も入れていない設問か(小問をまとめるための親は、これに当たることが多い) */
const isBlank = (q: Question): boolean =>
  !q.correctAnswer.trim() &&
  isRichEmpty(q.explanation) &&
  !(q.modelAnswers ?? []).some((m) => m.trim()) &&
  !(q.choices ?? []).some((c) => c.isCorrect || !isRichEmpty(c.reason));

export function checkBeforePrint(sections: ExamSection[]): CheckResult {
  const issues: CheckIssue[] = [];
  const perSection: SectionPoints[] = [];
  const noPoints: string[] = [];
  let hasPoints = false;

  for (const s of [...sections].sort(bySectionOrder)) {
    const secName = `大問${s.number || '?'}`;
    let sum = 0;
    const seen = new Set<string>();
    for (const { q } of orderedWithDepth(s.questions)) {
      const label = fullLabel(q, s.questions);
      const where = `${secName} ${label || '(番号なし)'}`;
      const add = (level: CheckIssue['level'], text: string) => issues.push({ level, where, text });
      const children = s.questions.filter((x) => x.parentId === q.id);
      const isGroup = children.length > 0;

      if (label && seen.has(norm(label))) add('warn', '同じ番号の設問が、ほかにもあります');
      seen.add(norm(label));

      if (!(isGroup && isBlank(q))) {
        if (q.type === 'choice') checkChoice(q, add);
        else if (!q.correctAnswer.trim() && !(q.modelAnswers ?? []).some((m) => m.trim())) add('error', '「正解」も模範解答も未入力です');
        if (q.type !== 'choice' && isRichEmpty(q.explanation)) add('warn', '解説が未入力です');
      }

      // 配点: 親と小問の両方に入っていると二重に数えるので、小問の方だけを数えて知らせる
      const childPoints = children.some((c) => c.points !== undefined);
      if (q.points !== undefined) {
        hasPoints = true;
        if (childPoints) add('warn', '配点が、この設問と小問の両方に入っています(合計には、小問の分だけを数えています)');
        else sum += q.points;
      } else if (!isGroup && s.questions.find((p) => p.id === q.parentId)?.points === undefined) {
        noPoints.push(where);
      }
    }
    if (s.questions.length > 0) perSection.push({ number: s.number || '?', points: sum });
  }

  const total = perSection.reduce((n, s) => n + s.points, 0);
  if (hasPoints) {
    if (noPoints.length > 0) issues.push({ level: 'warn', where: '配点', text: `配点のない設問があります: ${noPoints.join('、')}` });
    if (total !== FULL_MARKS) issues.push({ level: 'warn', where: '配点', text: `合計が ${total}点です(${FULL_MARKS}点満点なら、${Math.abs(FULL_MARKS - total)}点${total < FULL_MARKS ? '足りません' : '多いです'})` });
  }
  return { issues: [...issues.filter((i) => i.level === 'error'), ...issues.filter((i) => i.level === 'warn')], total, perSection, hasPoints };
}
