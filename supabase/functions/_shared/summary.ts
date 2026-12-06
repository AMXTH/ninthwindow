import { visibleQuestions } from './questions.ts';
import type { Answers } from './types.ts';

export type SummaryCard = { key: string; title: string; text: string; flagged: boolean; note: string };

/** Fallback used when Claude fails: one unflagged card per answered question the answers show, in question order. */
export function cardsFromAnswers(a: Answers): SummaryCard[] {
  const cards: SummaryCard[] = [];
  for (const q of visibleQuestions(a)) {
    const raw = a[q.id];
    const text = (Array.isArray(raw) ? raw.join(', ') : (raw ?? '')).trim();
    if (!text) continue;
    cards.push({ key: q.id, title: q.prompt, text, flagged: false, note: '' });
  }
  return cards;
}
