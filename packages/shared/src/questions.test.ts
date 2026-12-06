import { expect, test } from 'vitest';
import { QUESTIONS, visibleQuestions } from './questions.ts';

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
