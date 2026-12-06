import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb } from '../_shared/db.ts';
import { hashToken } from '../_shared/tokens.ts';
import { orderToken } from '../_shared/orderToken.ts';
import { captureLogs, seedOrder } from '../_shared/orderTestKit.ts';
import { makeHandler as orderLink } from './index.ts';

const T0 = new Date('2026-12-06T10:00:00Z');
const SECRET = 'test-order-token-secret-0123456789abcdef';
const SID = 'cs_test_a1B2c3D4e5F6g7H8i9J0_kLmN';

function setup(opts: { secret?: string } = { secret: SECRET }) {
  const secret = opts.secret;
  const db = createFakeDb(() => T0);
  let clock = T0;
  const env = (k: string) => (k === 'ORDER_TOKEN_SECRET' ? secret : undefined);
  const f = (() => Promise.reject(new Error('no network'))) as unknown as typeof fetch;
  return { db, deps: { db, fetch: f, now: () => clock, env }, setClock: (d: Date) => (clock = d) };
}
const post = (body: unknown, ip = '1.1.1.1') => new Request('https://x/fn', {
  method: 'POST', headers: { 'cf-connecting-ip': ip, origin: 'https://ninthwindow.app' }, body: JSON.stringify(body),
});
async function seed(db: ReturnType<typeof createFakeDb>, createdAt = '2026-12-06T09:59:00.000Z') {
  return seedOrder(db, { stripe_session_id: SID, created_at: createdAt, token_hash: await hashToken(await orderToken(SECRET, SID)) });
}

Deno.test('order-link: the order token once the order exists, the same one the webhook emailed', async () => {
  const s = setup();
  const o = await seed(s.db);
  const res = await orderLink(s.deps)(post({ sessionId: SID }));
  assertEquals(res.status, 200);
  assertEquals(res.headers.get('access-control-allow-origin'), 'https://ninthwindow.app');
  assertEquals(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assertEquals(Object.keys(body), ['orderToken']);
  assertEquals(await hashToken(body.orderToken), o.token_hash);
});

Deno.test('order-link: 404 not_yet until the webhook has made the order', async () => {
  const s = setup();
  await seedOrder(s.db, { stripe_session_id: 'cs_test_someone_else', created_at: T0.toISOString() });
  const res = await orderLink(s.deps)(post({ sessionId: SID }));
  assertEquals(res.status, 404);
  assertEquals(await res.json(), { error: 'not_yet' });
});

Deno.test('order-link: only within 24 h of the order being created, else 410', async () => {
  const s = setup();
  await seed(s.db, '2026-12-05T10:00:01.000Z');
  assertEquals((await orderLink(s.deps)(post({ sessionId: SID }))).status, 200);
  s.setClock(new Date('2026-12-06T10:00:02Z'));
  const res = await orderLink(s.deps)(post({ sessionId: SID }));
  assertEquals(res.status, 410);
  assertEquals(await res.json(), { error: 'expired' });
});

Deno.test('order-link: refuses anything that is not a Checkout Session id (400)', async () => {
  const s = setup();
  await seed(s.db);
  for (const sessionId of [undefined, '', 'pi_123', 'cs_', 'cs_a-b', 'cs_a b', `cs_${'a'.repeat(253)}`, 7, '{CHECKOUT_SESSION_ID}']) {
    assertEquals((await orderLink(s.deps)(post({ sessionId }))).status, 400, String(sessionId));
  }
  assertEquals((await orderLink(s.deps)(post({ sessionId: `cs_${'a'.repeat(252)}` }))).status, 404, '255 characters is allowed');
});

Deno.test('order-link: fails closed without ORDER_TOKEN_SECRET (or a short one)', async () => {
  for (const secret of [undefined, 'too-short']) {
    const s = setup({ secret });
    await seed(s.db);
    let res!: Response;
    const logs = await captureLogs(async () => void (res = await orderLink(s.deps)(post({ sessionId: SID }))));
    assertEquals(res.status, 500);
    assert(!('orderToken' in await res.json()));
    assert(!logs.includes(SID));
  }
});

Deno.test('order-link: rate limit 30/min per IP, checked first', async () => {
  const s = setup();
  for (let i = 0; i < 30; i++) assertEquals((await orderLink(s.deps)(post({}))).status, 400);
  assertEquals((await orderLink(s.deps)(post({ sessionId: SID }))).status, 429);
  assert((await orderLink(s.deps)(post({ sessionId: SID }, '2.2.2.2'))).status !== 429);
});

Deno.test('order-link: never logs the session id or the token, even when the database fails', async () => {
  const s = setup();
  await seed(s.db);
  let token = '';
  const ok = await captureLogs(async () => void (token = (await (await orderLink(s.deps)(post({ sessionId: SID }))).json()).orderToken));
  s.db.findOrderBySessionId = () => Promise.reject(new Error(`db down for ${SID}`));
  let res!: Response;
  const bad = await captureLogs(async () => void (res = await orderLink(s.deps)(post({ sessionId: SID }))));
  assertEquals(res.status, 500);
  for (const logs of [ok, bad]) {
    assert(!logs.includes(SID), 'session id logged');
    assert(!logs.includes(token), 'token logged');
  }
});
