import { assertEquals } from 'jsr:@std/assert@1';
import { rateLimit, verifyTurnstile } from './guard.ts';
import { createFakeDb } from './db.ts';

Deno.test('rateLimit allows 20 per minute and refuses the 21st', async () => {
  const db = createFakeDb();
  const now = () => new Date('2026-12-06T10:00:30Z');
  for (let i = 0; i < 20; i++) assertEquals(await rateLimit(db, 'save:1.1.1.1', 20, 60, now), true);
  assertEquals(await rateLimit(db, 'save:1.1.1.1', 20, 60, now), false);
  assertEquals(await rateLimit(db, 'save:2.2.2.2', 20, 60, now), true); // other key unaffected
  assertEquals(await rateLimit(db, 'save:1.1.1.1', 20, 60, () => new Date('2026-12-06T10:01:00Z')), true); // new window
});

Deno.test('verifyTurnstile posts secret/response/remoteip and reads success', async () => {
  let sent: URLSearchParams | undefined;
  const f = ((_u: string, init: RequestInit) => {
    sent = init.body as URLSearchParams;
    return Promise.resolve(Response.json({ success: true }));
  }) as unknown as typeof fetch;
  assertEquals(await verifyTurnstile('tok', '9.9.9.9', 'sec', f), true);
  assertEquals(sent?.get('secret'), 'sec');
  assertEquals(sent?.get('response'), 'tok');
  assertEquals(sent?.get('remoteip'), '9.9.9.9');
  const no = (() => Promise.resolve(Response.json({ success: false }))) as unknown as typeof fetch;
  assertEquals(await verifyTurnstile('tok', 'ip', 'sec', no), false);
  const boom = (() => Promise.reject(new Error('net'))) as unknown as typeof fetch;
  assertEquals(await verifyTurnstile('tok', 'ip', 'sec', boom), false);
  assertEquals(await verifyTurnstile('', 'ip', 'sec', f), false);
});
