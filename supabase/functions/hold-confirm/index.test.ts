import { assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb, type OrderRow } from '../_shared/db.ts';
import { hashToken } from '../_shared/tokens.ts';
import { makeHandler as holdConfirm } from './index.ts';

const T0 = new Date('2026-12-06T10:00:00Z');

function setup(piStatus = 'requires_payment_method') {
  const db = createFakeDb(() => T0);
  const calls: string[] = [];
  const posts: { url: string; key: string; body: URLSearchParams }[] = [];
  const f = ((url: string, init: RequestInit = {}) => {
    calls.push(`${init.method ?? 'GET'} ${url}`);
    if (url === 'https://api.stripe.com/v1/payment_intents/pi_hold_1') {
      return Promise.resolve(Response.json({ id: 'pi_hold_1', status: piStatus, client_secret: 'pi_hold_1_secret_abc' }));
    }
    if (url === 'https://api.stripe.com/v1/payment_intents/pi_rehold_1') {
      return Promise.resolve(Response.json({ id: 'pi_rehold_1', status: 'requires_confirmation', client_secret: 'pi_rehold_1_secret_xyz' }));
    }
    if (init.method === 'POST' && url.startsWith('https://api.stripe.com/v1/payment_intents')) {
      posts.push({ url, key: (init.headers as Record<string, string>)['idempotency-key'], body: new URLSearchParams(init.body as string) });
      if (url.endsWith('/cancel')) return Promise.resolve(Response.json({ id: 'pi_rehold_1', status: 'canceled' }));
      return Promise.resolve(Response.json({ id: 'pi_rehold_1', status: 'requires_confirmation', client_secret: 'pi_rehold_1_secret_xyz' }));
    }
    return Promise.reject(new Error(`unexpected ${url}`));
  }) as unknown as typeof fetch;
  const env = (k: string) => ({ STRIPE_SECRET_KEY: 'sk_test_123' } as Record<string, string>)[k];
  return { db, calls, posts, deps: { db, fetch: f, now: () => T0, env } };
}
const post = (body: unknown, ip = '1.1.1.1') =>
  new Request('https://x/fn', { method: 'POST', headers: { 'cf-connecting-ip': ip, origin: 'https://ninthwindow.app' }, body: JSON.stringify(body) });

async function seedOrder(db: ReturnType<typeof createFakeDb>, over: Partial<OrderRow> = {}) {
  db.orders.push({
    id: crypto.randomUUID(), number: 1, token_hash: await hashToken('order-tok'), client_email: 'a@b.co', first_name: 'A',
    plan: 'starter', tier: 'founding', fee_cents: 1500, total_cents: 4900, hold_cents: 3400, stage: 'submitted',
    payment_state: 'hold_failed', stripe_customer: 'cus_1', stripe_payment_method: 'pm_1', fee_intent: 'pi_fee_1',
    hold_intent: 'pi_hold_1', hold_expires_at: null, stripe_session_id: 'cs_1', draft_id: null, source: null, summary: null, uploads: [], ...over,
  });
}

Deno.test('hold_failed: returns the hold PaymentIntent client secret and the saved card', async () => {
  const s = setup();
  await seedOrder(s.db);
  const res = await holdConfirm(s.deps)(post({ orderToken: 'order-tok' }));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { clientSecret: 'pi_hold_1_secret_abc', paymentMethod: 'pm_1' });
  assertEquals(s.calls, ['GET https://api.stripe.com/v1/payment_intents/pi_hold_1']);
});

Deno.test('any other payment_state (or a hold Stripe no longer needs confirmed) is 409; unknown token 404; bad body 400', async () => {
  for (const payment_state of ['held', 'fee_paid', 'captured', 'released', 'hold_expired']) {
    const s = setup();
    await seedOrder(s.db, { payment_state });
    assertEquals((await holdConfirm(s.deps)(post({ orderToken: 'order-tok' }))).status, 409);
    assertEquals(s.calls, []);
  }
  const noPi = setup();
  await seedOrder(noPi.db, { hold_intent: null });
  assertEquals((await holdConfirm(noPi.deps)(post({ orderToken: 'order-tok' }))).status, 409);
  for (const st of ['requires_capture', 'canceled', 'succeeded']) {
    const s = setup(st);
    await seedOrder(s.db);
    assertEquals((await holdConfirm(s.deps)(post({ orderToken: 'order-tok' }))).status, 409, st);
  }
  const s = setup();
  await seedOrder(s.db);
  assertEquals((await holdConfirm(s.deps)(post({ orderToken: 'other' }))).status, 404);
  assertEquals((await holdConfirm(s.deps)(post({ orderToken: '' }))).status, 400);
  assertEquals((await holdConfirm(s.deps)(post({}))).status, 400);
});

Deno.test('rate limit 10/min per IP, checked first', async () => {
  const s = setup();
  await seedOrder(s.db);
  for (let i = 0; i < 10; i++) assertEquals((await holdConfirm(s.deps)(post({ orderToken: 'other' }))).status, 404);
  assertEquals((await holdConfirm(s.deps)(post({ orderToken: 'order-tok' }))).status, 429);
});

// ---------- spec §13: the second chance ----------

const OPEN = { stage: 'brief', payment_state: 'hold_expired', hold_intent: 'pi_hold_old', second_chance_until: '2026-12-08T10:00:00.000Z', second_chance_used: false };

Deno.test('second chance: an expired hold inside the window gets a new unconfirmed hold PaymentIntent, recorded once', async () => {
  const s = setup();
  await seedOrder(s.db, OPEN);
  const o = s.db.orders[0];
  const res = await holdConfirm(s.deps)(post({ orderToken: 'order-tok' }));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { clientSecret: 'pi_rehold_1_secret_xyz', paymentMethod: 'pm_1' });
  assertEquals(s.posts.length, 1);
  assertEquals(s.posts[0].url, 'https://api.stripe.com/v1/payment_intents');
  assertEquals(s.posts[0].key, `rehold-${o.id}`);
  assertEquals(Object.fromEntries(s.posts[0].body), {
    amount: '3400', currency: 'usd', customer: 'cus_1', payment_method: 'pm_1', capture_method: 'manual',
    'payment_method_types[0]': 'card', 'metadata[orderId]': o.id, 'metadata[kind]': 'hold',
  });
  assertEquals([o.payment_state, o.hold_intent, o.second_chance_used], ['hold_failed', 'pi_rehold_1', true]);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'second_chance_hold').length, 1);

  // tapped again before confirming: the same intent's secret (the hold_failed path), no new PaymentIntent
  const again = await holdConfirm(s.deps)(post({ orderToken: 'order-tok' }, '2.2.2.2'));
  assertEquals([again.status, await again.json()], [200, { clientSecret: 'pi_rehold_1_secret_xyz', paymentMethod: 'pm_1' }]);
  assertEquals(s.posts.length, 1);
});

Deno.test('second chance: a used, passed, unopened or closed chance is refused (409) with no PaymentIntent', async () => {
  const cases: Partial<OrderRow>[] = [
    { ...OPEN, second_chance_used: true },
    { ...OPEN, second_chance_until: '2026-12-06T09:59:59.000Z' },
    { ...OPEN, second_chance_until: null },
    { ...OPEN, stage: 'declined' },
    { ...OPEN, stage: 'submitted', second_chance_until: null },
    { ...OPEN, stripe_payment_method: null },
  ];
  for (const over of cases) {
    const s = setup();
    await seedOrder(s.db, over);
    const res = await holdConfirm(s.deps)(post({ orderToken: 'order-tok' }));
    assertEquals([res.status, await res.json()], [409, { error: 'not_confirmable' }], JSON.stringify(over));
    assertEquals(s.calls, []);
  }
  // the second hold, once the window has passed: refused before Stripe is asked
  const s = setup();
  await seedOrder(s.db, { ...OPEN, payment_state: 'hold_failed', hold_intent: 'pi_hold_1', second_chance_used: true,
    second_chance_until: '2026-12-06T09:00:00.000Z' });
  assertEquals((await holdConfirm(s.deps)(post({ orderToken: 'order-tok' }))).status, 409);
  assertEquals(s.calls, []);
});

Deno.test('second chance: an intent the order did not take (a concurrent close) is cancelled and refused', async () => {
  const s = setup();
  await seedOrder(s.db, OPEN);
  const o = s.db.orders[0];
  s.db.startSecondChanceHold = (id) => {
    o.stage = 'declined'; // closed between the check and the claim
    return createFakeDb(() => T0).startSecondChanceHold(id, 'x');
  };
  const res = await holdConfirm(s.deps)(post({ orderToken: 'order-tok' }));
  assertEquals(res.status, 409);
  assertEquals(s.posts.map((p) => [p.url.replace('https://api.stripe.com/v1', ''), p.key]),
    [['/payment_intents', `rehold-${o.id}`], ['/payment_intents/pi_rehold_1/cancel', 'cancel-orphan-pi_rehold_1']]);
});
