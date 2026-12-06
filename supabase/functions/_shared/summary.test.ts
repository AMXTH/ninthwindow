import { assertEquals } from 'jsr:@std/assert@1';
import * as copy from './summary.ts';
import * as copyQ from './questions.ts';
import * as shared from '../../../packages/shared/src/summary.ts';
import * as sharedQ from '../../../packages/shared/src/questions.ts';

// _shared/{questions,types,summary}.ts are verbatim copies of packages/shared/src (edge functions import only
// from supabase/functions). These tests fail if the copies drift from the originals.
Deno.test('copy matches packages/shared summary.ts', () => {
  assertEquals(copy.cardsFromAnswers.toString(), shared.cardsFromAnswers.toString());
  const a = { purpose: ' hi ', users: 'Just me', remembers: 'yes', devices: ['x', 'y'] };
  assertEquals(copy.cardsFromAnswers(a), shared.cardsFromAnswers(a));
});

Deno.test('copy matches packages/shared questions.ts', () => {
  assertEquals(
    copyQ.QUESTIONS.map((q) => ({ ...q, showIf: q.showIf?.toString() })),
    sharedQ.QUESTIONS.map((q) => ({ ...q, showIf: q.showIf?.toString() })),
  );
  assertEquals(copyQ.visibleQuestions.toString(), sharedQ.visibleQuestions.toString());
  assertEquals(copyQ.visibleAnswers.toString(), sharedQ.visibleAnswers.toString());
});
