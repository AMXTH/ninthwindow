import { QUESTIONS, visibleQuestions, type Answers } from '@ninthwindow/shared';
import type { Route } from './router.ts';

const shownIds = (a: Answers) => new Set(visibleQuestions(a).map((q) => q.id));

/** Whether these answers show question `id` (showIf branching). */
export function isShown(id: string, a: Answers): boolean {
  return shownIds(a).has(id);
}

/** The question after `id` that these answers show, or null after the last: references come next. */
export function nextQuestionId(id: string, a: Answers): string | null {
  const shown = shownIds(a);
  const i = QUESTIONS.findIndex((q) => q.id === id);
  return QUESTIONS.slice(i + 1).find((q) => shown.has(q.id))?.id ?? null;
}

/** The question before `id` that these answers show, or null before the first. */
export function prevQuestionId(id: string, a: Answers): string | null {
  const shown = shownIds(a);
  const i = QUESTIONS.findIndex((q) => q.id === id);
  return QUESTIONS.slice(0, Math.max(0, i)).reverse().find((q) => shown.has(q.id))?.id ?? null;
}

/** The last shown question (Back from references). */
export function lastQuestionId(a: Answers): string {
  return visibleQuestions(a).at(-1)!.id;
}

const answered = (v: Answers[string] | undefined) => Array.isArray(v) ? v.length > 0 : !!v?.trim();

/** True before the client has answered anything (a fresh questionnaire: Begin then counts a `start`). */
export function isFresh(a: Answers): boolean {
  return !Object.values(a).some(answered);
}

/** Where to pick up: the first shown question without an answer, else references. */
export function pickUpRoute(a: Answers): Route {
  const q = visibleQuestions(a).find((x) => !answered(a[x.id]));
  return q ? { name: 'q', id: q.id } : { name: 'refs' };
}

/**
 * Step number and total for the progress track: every shown question is a step, and references are one more step
 * (the last), so the label reads "Step n of m", never "Question n of m".
 */
export function stepOf(id: string | 'refs', a: Answers): { step: number; total: number } {
  const visible = visibleQuestions(a);
  const total = visible.length + 1;
  if (id === 'refs') return { step: total, total };
  const i = QUESTIONS.findIndex((q) => q.id === id);
  return { step: visible.filter((q) => QUESTIONS.indexOf(q) < i).length + 1, total };
}
