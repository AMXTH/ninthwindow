import { assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { ALSO_BUILD_HEADING, fullBuildPlan, fullExtras, halfwayPrefill } from './headStart.ts';
import type { BriefDeck, Path2Job } from './db.ts';

const job = (kind: 'full' | 'recommended', items: string[]) => ({ quote: { kind, items } as unknown as Path2Job['quote'] });
const DECK = {
  headline: 'H', pitch: 'P', why: 'W', success: [], goals: [], notNow: [], failure: [], steps: [], screens: ['Today', 'Plants'],
  full: { kind: 'full', screens: ['Sign in', 'Shared'], adds: ['Each kid signs in', 'Lists stay in step'] },
} as BriefDeck;
const BRIEF = '# Plants\n\nText.\n\n## Later, if you want it\n\n- Sharing with friends\n- Each kid signs in\n';

Deno.test('fullExtras: a recommended version lists only its quote items', () => {
  assertEquals(fullExtras(job('recommended', ['Streaks', 'Photos']), BRIEF, DECK), ['Streaks', 'Photos']);
});

Deno.test('fullExtras: a full version lists the quote items, the deck adds and the brief\'s Later items, once each', () => {
  assertEquals(fullExtras(job('full', ['Sharing with friends', '  sharing   WITH friends ']), BRIEF, DECK),
    ['Sharing with friends', 'Each kid signs in', 'Lists stay in step']);
});

Deno.test('fullExtras: nothing known gives nothing; at most 20', () => {
  assertEquals(fullExtras(job('full', []), null, null), []);
  const many = Array.from({ length: 25 }, (_, i) => `Item ${i + 1}`);
  assertEquals(fullExtras(job('recommended', many), null, null).length, 20);
});

Deno.test('fullBuildPlan: the plan, then a headed "Full version: also build" list; unchanged with no extras', () => {
  const plan = fullBuildPlan('## Screens\n- Today\n\n', ['Sign-in', 'Sharing']);
  assertEquals(plan.startsWith('## Screens\n- Today\n\n## Full version: also build\n\n'), true);
  assertStringIncludes(plan, '- Sign-in\n- Sharing\n');
  assertStringIncludes(plan, 'The client paid for the full version.');
  assertEquals(ALSO_BUILD_HEADING, 'Full version: also build');
  assertEquals(fullBuildPlan('## Screens', []), '## Screens');
});

Deno.test('halfwayPrefill: the summary and the screens are built so far; the extras are still to build; 10 lines of 160 at most', () => {
  assertEquals(halfwayPrefill('Built the plant app', ['Today', 'Plants'], ['Sign-in']),
    { done: ['Built the plant app', 'Today screen', 'Plants screen'], left: ['Sign-in'] });
  assertEquals(halfwayPrefill(null, [], []), { done: [], left: [] });
  const long = 'x'.repeat(200);
  const r = halfwayPrefill(long, Array.from({ length: 12 }, (_, i) => `S${i}`), Array.from({ length: 12 }, (_, i) => `E${i}`));
  assertEquals([r.done.length, r.left.length, [...r.done[0]].length, r.done[0].endsWith('…')], [10, 10, 160, true]);
});

Deno.test('halfwayPrefill with the robot\'s report: the screens and what it built are built so far; what it left (and why) is still to build', () => {
  assertEquals(halfwayPrefill('Full version: 2 of 3 built', ['Studio'], ['Export', 'Fuller editing', 'Sign in'],
    { built: ['Export: WAV share', 'Fuller editing: trim and fade'], left: ['Sign in: needs a server'], note: 'n' }),
  { done: ['Studio screen', 'Export: WAV share', 'Fuller editing: trim and fade'], left: ['Sign in: needs a server'] });
});
