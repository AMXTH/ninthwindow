import { visibleAnswers } from './questions.ts';
import { cardsFromAnswers } from './summary.ts';
import type { Answers } from './types.ts';
import type { EmailCard } from './email.ts';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * What the client asked for, for an email: the stored summary's cards (title and text) when there are any, otherwise
 * a card per answered question the answers show (as the summary's fallback does). Never notes, keys or anything else
 * stored beside them; empty cards are dropped.
 */
export function emailCards(summary: unknown, answers: unknown): EmailCard[] {
  const list = isObj(summary) && Array.isArray(summary.cards) ? summary.cards : [];
  const fromSummary = list.filter(isObj)
    .map((c) => ({ title: String(c.title ?? ''), text: String(c.text ?? '') }))
    .filter((c) => c.text.trim());
  if (fromSummary.length) return fromSummary;
  if (!isObj(answers)) return [];
  return cardsFromAnswers(visibleAnswers(answers as Answers)).map((c) => ({ title: c.title, text: c.text }));
}
