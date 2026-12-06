import { assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb } from '../_shared/db.ts';
import { makeHandler as track } from './index.ts';

const T0 = new Date('2026-12-06T10:00:00Z');
function setup() {
  const db = createFakeDb(() => T0);
  const f = (() => Promise.reject(new Error('no network expected'))) as unknown as typeof fetch;
  return { db, deps: { db, fetch: f, now: () => T0, env: () => undefined } };
}
const post = (body: unknown) =>
  new Request('https://x/fn', { method: 'POST', headers: { 'cf-connecting-ip': '1.1.1.1', origin: 'https://ninthwindow.app' }, body: JSON.stringify(body) });

Deno.test('a client kind is counted with its source (cut to 64 chars): 204', async () => {
  const s = setup();
  const res = await track(s.deps)(post({ kind: 'start', source: 'x'.repeat(80) }));
  assertEquals(res.status, 204);
  assertEquals(s.db.visits, [{ kind: 'start', source: 'x'.repeat(64) }]);
  assertEquals((await track(s.deps)(post({ kind: 'open' }))).status, 204);
  assertEquals(s.db.visits[1], { kind: 'open', source: null });
});

Deno.test("an unknown kind, or 'paid' (the webhook's alone), is 400 and not counted", async () => {
  const s = setup();
  for (const body of [{ kind: 'paid' }, { kind: 'nope' }, {}, null]) {
    assertEquals((await track(s.deps)(post(body))).status, 400, JSON.stringify(body));
  }
  assertEquals(s.db.visits.length, 0);
});

Deno.test('over 60 a minute from one address is 429', async () => {
  const s = setup();
  for (let i = 0; i < 60; i++) await track(s.deps)(post({ kind: 'open' }));
  assertEquals((await track(s.deps)(post({ kind: 'open' }))).status, 429);
  assertEquals(s.db.visits.length, 60);
});
