import { QUESTIONS, type Answers } from '@ninthwindow/shared';
import type { Route } from './router.ts';

const shown = (id: string, a: Answers) => {
  const q = QUESTIONS.find((x) => x.id === id);
  return !!q && (!q.showIf || q.showIf(a));
};

/** The question after `id` that these answers show (showIf branching), or null after the last: references come next. */
export function nextQuestionId(id: string, a: Answers): string | null {
  const i = QUESTIONS.findIndex((q) => q.id === id);
  return QUESTIONS.slice(i + 1).find((q) => shown(q.id, a))?.id ?? null;
}

/** The question before `id` that these answers show, or null before the first. */
export function prevQuestionId(id: string, a: Answers): string | null {
  const i = QUESTIONS.findIndex((q) => q.id === id);
  return QUESTIONS.slice(0, Math.max(0, i)).reverse().find((q) => shown(q.id, a))?.id ?? null;
}

/** The last shown question (Back from references). */
export function lastQuestionId(a: Answers): string {
  return [...QUESTIONS].reverse().find((q) => shown(q.id, a))!.id;
}

const answered = (v: Answers[string] | undefined) => Array.isArray(v) ? v.length > 0 : !!v?.trim();

/** Where to pick up: the first shown question without an answer, else references. */
export function pickUpRoute(a: Answers): Route {
  const q = QUESTIONS.find((x) => shown(x.id, a) && !answered(a[x.id]));
  return q ? { name: 'q', id: q.id } : { name: 'refs' };
}

/** Step number and total for the progress belt. References are the last step. */
export function stepOf(id: string | 'refs', a: Answers): { step: number; total: number } {
  const visible = QUESTIONS.filter((q) => shown(q.id, a));
  const total = visible.length + 1;
  if (id === 'refs') return { step: total, total };
  const i = QUESTIONS.findIndex((q) => q.id === id);
  return { step: visible.filter((q) => QUESTIONS.indexOf(q) < i).length + 1, total };
}
