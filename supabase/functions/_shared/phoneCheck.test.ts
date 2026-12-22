import { assert, assertEquals } from 'jsr:@std/assert@1';
import type { BuildRow, Quality } from './db.ts';
import { buildToCheck, phoneChecked, phoneItems, readQuality, ticksOf } from './phoneCheck.ts';

const Q: Quality = {
  tested: true, rounds: 2, tried: ['Recorded a take'], phone: ['Hear your voice back'],
  faults: [{ severity: 'serious', where: 'Edit', what: 'Cut wipes it' }, { severity: 'minor', where: 'Edit', what: 'Crooked' }],
};
const build = (over: Partial<BuildRow>) => ({ id: 1, status: 'ok', kind: 'build', preview_url: null, quality: null, phone_check: [], ...over }) as BuildRow;

Deno.test('readQuality: a good report passes, anything else is null', () => {
  assertEquals(readQuality(Q), Q);
  for (const bad of [null, [], {}, { ...Q, tested: 'yes' }, { ...Q, rounds: 9 }, { ...Q, tried: [1] }, { ...Q, faults: [{ severity: 'x', where: 'a', what: 'b' }] },
    { ...Q, faults: [null] }, { ...Q, phone: Array(9).fill('x') }, { ...Q, tried: ['x'.repeat(400)] }]) assertEquals(readQuality(bad), null);
});

Deno.test('the checklist: the same three, the tester\'s, then each serious fault; done only when all are ticked', () => {
  const b = build({ quality: Q });
  assertEquals(phoneItems(b).map((i) => i.id), ['open', 'main', 'again', 'p0', 'f0']);
  assertEquals(phoneItems(b).filter((i) => i.serious).map((i) => i.text), ['Found and not fixed. Edit: Cut wipes it. Tick only if it is fine after all.']);
  assert(!phoneChecked(build({ quality: Q, phone_check: ['open', 'main', 'again', 'p0', 'nope', 'open'] })));
  assertEquals(ticksOf(build({ quality: Q, phone_check: ['open', 'nope', 'open'] })), ['open']);
  assert(phoneChecked(build({ quality: Q, phone_check: ['open', 'main', 'again', 'p0', 'f0'] })));
  // no report at all: the short list, and it says nobody tested it
  assertEquals(phoneItems(build({})).map((i) => i.id), ['open', 'main', 'again', 'senses', 'untested']);
});

Deno.test('buildToCheck: the build behind the link, else the newest ok one', () => {
  const all = [build({ id: 1, preview_url: 'https://b1.x.dev' }), build({ id: 2, preview_url: 'https://b2.x.dev' }), build({ id: 3, status: 'failed' })];
  assertEquals(buildToCheck(all, () => true, 'https://b1.x.dev/')?.id, 1);
  assertEquals(buildToCheck(all, () => true, 'https://elsewhere.dev')?.id, 2);
  assertEquals(buildToCheck(all, () => true)?.id, 2);
  assertEquals(buildToCheck([], () => true), null);
});
