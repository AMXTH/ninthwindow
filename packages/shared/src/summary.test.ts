import { expect, test } from 'vitest';
import { cardsFromAnswers } from './summary.ts';

test('fallback cards cover every answered question and none flagged', () => {
  const cards = cardsFromAnswers({ purpose: 'Water my plants', look: 'Calm greens' });
  expect(cards.map(c => c.key)).toEqual(['purpose', 'look']);
  expect(cards.every(c => !c.flagged && c.note === '')).toBe(true);
});
test('skips blank answers, joins multi answers, follows question order', () => {
  const cards = cardsFromAnswers({ look: 'Calm', purpose: '  ', must_haves: ['a', 'b'] });
  expect(cards.map(c => c.key)).toEqual(['look', 'must_haves']);
  expect(cards[1]!.text).toBe('a, b');
});
