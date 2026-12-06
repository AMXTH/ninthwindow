import { assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb, type OrderRow } from '../_shared/db.ts';
import { hashToken } from '../_shared/tokens.ts';
import { makeHandler as holdConfirm } from './index.ts';

const T0 = new Date('2026-12-06T10:00:00Z');

function setup(piStatus = 'requires_payment_method') {
  const db = createFakeDb();
  const calls: string[] = [];
  const f = ((url: string, init: RequestInit = {}) => {
    calls.push(`${init.method ?? 'GET'} ${url}`);
    if (url === 'https://api.stripe.com/v1/payment_intents/pi_hold_1') {
      return Promise.resolve(Response.json({ id: 'pi_hold_1', status: piStatus, client_secret: 'pi_hold_1_secret_abc' }));
    }
    return Promise.reject(new Error(`unexpected ${url}`));
  }) as unknown as typeof fetch;
  const env = (k: string) => ({ STRIPE_SECRET_KEY: 'sk_test_123' } as Record<string, string>)[k];
  return { db, calls, deps: { db, fetch: f, now: () => T0, env } };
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
