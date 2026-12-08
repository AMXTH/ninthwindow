import { assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb } from '../_shared/db.ts';
import { makeHandler } from './index.ts';

const T0 = new Date('2026-12-08T10:00:00Z');
const setup = (ping?: () => Promise<void>) => {
  const db = createFakeDb(() => T0);
  if (ping) db.ping = ping;
  return { db, fetch, now: () => T0, env: () => undefined };
};
const req = (ip = '1.1.1.1', method = 'GET') => new Request('https://x/fn', { method, headers: { 'cf-connecting-ip': ip } });

Deno.test('health: 200 {ok:true} when the database answers', async () => {
  const res = await makeHandler(setup())(req());
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { ok: true });
});

Deno.test('health: 503 {ok:false} when the ping throws, with no detail', async () => {
  const res = await makeHandler(setup(() => Promise.reject(new Error('secret detail'))))(req());
  assertEquals(res.status, 503);
  assertEquals(await res.json(), { ok: false });
});

Deno.test('health: 429 over 120 requests a minute from one address, others unaffected', async () => {
  const h = makeHandler(setup());
  for (let i = 0; i < 120; i++) assertEquals((await h(req('2.2.2.2'))).status, 200);
  assertEquals((await h(req('2.2.2.2'))).status, 429);
  assertEquals((await h(req('3.3.3.3'))).status, 200);
});

Deno.test('health: HEAD answers like GET (200, or 503 when the ping throws) with no body', async () => {
  const ok = await makeHandler(setup())(req('4.4.4.4', 'HEAD'));
  assertEquals(ok.status, 200);
  assertEquals(await ok.text(), '');
  const down = await makeHandler(setup(() => Promise.reject(new Error('x'))))(req('4.4.4.4', 'HEAD'));
  assertEquals(down.status, 503);
  assertEquals(await down.text(), '');
});
