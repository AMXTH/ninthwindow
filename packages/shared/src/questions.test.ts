import { expect, test } from 'vitest';
import { QUESTIONS, visibleAnswers, visibleQuestions } from './questions.ts';

test('branching hides follow-ups until their trigger', () => {
  expect(visibleQuestions({}).map(q => q.id)).not.toContain('data_sync_detail');
  expect(visibleQuestions({ remembers: 'yes' }).map(q => q.id)).toContain('remembers_what');
  expect(visibleQuestions({}).map(q => q.id)).not.toContain('remembers_what');
});
test('ids are unique and choice kinds have options', () => {
  const ids = QUESTIONS.map(q => q.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const q of QUESTIONS) {
    if (q.kind === 'choice' || q.kind === 'multi') expect(q.options?.length).toBeGreaterThan(1);
  }
});
test('visibleAnswers drops answers to questions the other answers hide, and keeps non-question keys', () => {
  const a = { purpose: 'Plants', remembers: 'no', remembers_what: 'old', devices: 'More than one device',
    data_sync_detail: 'old too', ref_links: [{ url: 'https://example.com/', note: '' }] };
  expect(visibleAnswers(a)).toEqual({ purpose: 'Plants', remembers: 'no', ref_links: a.ref_links });
  const yes = { ...a, remembers: 'yes' };
  expect(visibleAnswers(yes)).toEqual(yes);
});
