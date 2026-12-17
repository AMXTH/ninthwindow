import { assertEquals } from 'jsr:@std/assert@1';
import { SAMPLE_IDEAS } from './testDraft.ts';

const QUESTION_IDS = ['purpose', 'users', 'frequency', 'main_screen', 'remembers', 'remembers_what', 'devices', 'data_sync_detail',
  'reminders', 'reminders_detail', 'look', 'must_haves', 'nice_to_haves', 'anything_else'];

Deno.test('SAMPLE_IDEAS: the three ids the Floor lists (TestIdeas.tsx SAMPLES), answers only to real questions', () => {
  assertEquals(Object.keys(SAMPLE_IDEAS), ['plants', 'chores', 'workout']);
  for (const a of Object.values(SAMPLE_IDEAS)) {
    for (const k of Object.keys(a)) assertEquals(QUESTION_IDS.includes(k), true, k);
  }
});
