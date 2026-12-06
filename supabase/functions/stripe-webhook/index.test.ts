import { assert, assertEquals, assertMatch } from 'jsr:@std/assert@1';
import { createFakeDb } from '../_shared/db.ts';
import { hashToken } from '../_shared/tokens.ts';
import { signStripePayload } from '../_shared/stripe.ts';
import { makeHandler as webhook } from './index.ts';

const SECRET = 'whsec_test_secret';
const T0 = new Date('2026-12-06T10:00:00Z');
const NOW_SEC = T0.getTime() / 1000;
const DRAFT = '11111111-1111-4111-8111-111111111111';

interface HoldReply { status: number; body: unknown }
interface Opts { hold?: (n: number) => HoldReply; emailFailFirst?: number }

/** Fake Stripe + Resend behind one fetch. The hold endpoint honours Idempotency-Key like Stripe does. */
function setup(opts: Opts = {}) {
  const db = createFakeDb();
  const stripe: { method: string; url: string; body: URLSearchParams; headers: Record<string, string> }[] = [];
  const emails: { to: string; subject: string; text: string }[] = [];
  const byKey = new Map<string, HoldReply>();
  let holds = 0;
  let emailFails = opts.emailFailFirst ?? 0;
  const hold = opts.hold ?? ((n: number) => ({ status: 200, body: { id: `pi_hold_${n}`, status: 'requires_capture' } }));
  const f = ((url: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    if (url.startsWith('https://api.stripe.com/')) {
      stripe.push({ method: init.method ?? 'GET', url, body: new URLSearchParams((init.body as string) ?? ''), headers });
      if (url.endsWith('/v1/payment_intents/pi_fee_1')) {
        return Promise.resolve(Response.json({ id: 'pi_fee_1', status: 'succeeded', payment_method: 'pm_1', customer: 'cus_1' }));
      }
      if (url.endsWith('/v1/payment_intents') && init.method === 'POST') {
        const key = headers['idempotency-key'];
        const r = byKey.get(key) ?? hold(++holds);
        // a 5xx may stay cached under the key for up to 24 h in real Stripe; the fake lets the next try through
        if (r.status < 500) byKey.set(key, r);
        return Promise.resolve(Response.json(r.body, { status: r.status }));
      }
      return Promise.resolve(Response.json({ error: { type: 'invalid_request_error' } }, { status: 404 }));
    }
    if (url.includes('resend')) {
      if (emailFails > 0) {
        emailFails--;
        return Promise.resolve(new Response('down', { status: 503 }));
      }
      const b = JSON.parse(init.body as string);
      emails.push({ to: b.to, subject: b.subject, text: b.text });
      return Promise.resolve(Response.json({ id: 'em_1' }));
    }
    return Promise.reject(new Error(`unexpected ${url}`));
  }) as unknown as typeof fetch;
  const env = (k: string) => ({
    STRIPE_SECRET_KEY: 'sk_test_123', STRIPE_WEBHOOK_SECRET: SECRET, RESEND_API_KEY: 'rk', EMAIL_FROM: 'NinthWindow <hello@ninthwindow.app>',
  } as Record<string, string>)[k];
  const deps = { db, fetch: f, now: () => T0, env };
  return { db, stripe, emails, deps, holdPosts: () => stripe.filter((c) => c.method === 'POST' && c.url.endsWith('/v1/payment_intents')) };
}

async function seedDraft(db: ReturnType<typeof createFakeDb>) {
  await db.insertDraft({
    resume_hash: 'draft-hash', email: null, answers: { purpose: 'x' },
    uploads: [{ path: `drafts/${DRAFT}/0.jpg` }, { path: `drafts/${DRAFT}/1.jpg` }, { path: `drafts/${DRAFT}/2.jpg` }],
    summary: { cards: [{ key: 'purpose', title: 'P', text: 'T', flagged: false, note: '' }] },
    plan: 'two_weeks', source: 'eight-windows', expires_at: '2026-12-13T10:00:00.000Z',
  });
  db.drafts[0].id = DRAFT;
  // slot 2 was issued but never uploaded
  db.objects.add(`drafts/${DRAFT}/0.jpg`);
  db.objects.add(`drafts/${DRAFT}/1.jpg`);
}

function session(over: Record<string, unknown> = {}, meta: Record<string, string> = {}) {
  return {
    id: 'cs_test_1', object: 'checkout.session', mode: 'payment', payment_status: 'paid', currency: 'usd', amount_total: 1500,
    customer: 'cus_1', customer_email: 'ann@example.com', customer_details: { email: 'ann@example.com' }, payment_intent: 'pi_fee_1',
    metadata: { draftId: DRAFT, plan: 'two_weeks', tier: 'founding', fee: '1500', total: '9900', hold: '8400', firstName: 'Ann', ...meta },
    ...over,
  };
}
const event = (id: string, type: string, object: unknown) => ({ id, object: 'event', type, data: { object } });

async function deliver(deps: ReturnType<typeof setup>['deps'], ev: unknown, opts: { secret?: string; t?: number; header?: string } = {}) {
  const raw = JSON.stringify(ev);
  const sig = opts.header ?? await signStripePayload(raw, opts.secret ?? SECRET, opts.t ?? NOW_SEC);
  return webhook(deps)(new Request('https://x/stripe-webhook', { method: 'POST', headers: { 'stripe-signature': sig }, body: raw }));
}

const tokenFromLink = (text: string) => /https:\/\/ninthwindow\.app\/#order-([A-Za-z0-9_-]{43})/.exec(text)?.[1];

Deno.test('bad signature (wrong secret, stale, missing) gives 400 and nothing is written', async () => {
  const s = setup();
  await seedDraft(s.db);
  const ev = event('evt_1', 'checkout.session.completed', session());
  assertEquals((await deliver(s.deps, ev, { secret: 'whsec_wrong' })).status, 400);
  assertEquals((await deliver(s.deps, ev, { t: NOW_SEC - 301 })).status, 400);
  assertEquals((await deliver(s.deps, ev, { header: '' })).status, 400);
  assertEquals(s.db.orders.length, 0);
  assertEquals(s.db.stripeEvents.size, 0);
  assertEquals(s.db.orderEvents.length, 0);
  assertEquals(s.stripe.length + s.emails.length, 0);
  assertEquals(s.db.drafts.length, 1);
});

Deno.test('checkout.session.completed: order from draft, uploads moved, manual-capture hold, held, order_received email', async () => {
  const s = setup();
  await seedDraft(s.db);
  const logs: string[] = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = (...a: unknown[]) => void logs.push(a.map(String).join(' '));
  let res: Response;
  try {
    res = await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()));
  } finally {
    Object.assign(console, orig);
  }
  assertEquals(res.status, 200);
  assertEquals(s.db.orders.length, 1);
  const o = s.db.orders[0];
  assertEquals([o.plan, o.tier, o.fee_cents, o.total_cents, o.hold_cents], ['two_weeks', 'founding', 1500, 9900, 8400]);
  assertEquals([o.client_email, o.first_name, o.source, o.stripe_customer, o.fee_intent], ['ann@example.com', 'Ann', 'eight-windows', 'cus_1', 'pi_fee_1']);
  assertEquals((o.summary as { cards: unknown[] }).cards.length, 1);
  assertEquals(s.db.drafts.length, 0, 'draft deleted');
  assertEquals(s.db.settings.paid_orders_count, 1);
  // uploads moved to orders/<id>/, the never-uploaded slot dropped
  assertEquals(o.uploads, [{ path: `orders/${o.id}/0.jpg` }, { path: `orders/${o.id}/1.jpg` }]);
  assert(s.db.objects.has(`orders/${o.id}/0.jpg`) && !s.db.objects.has(`drafts/${DRAFT}/0.jpg`));
  // hold
  const [h] = s.holdPosts();
  assertEquals(s.holdPosts().length, 1);
  assertEquals(h.headers['idempotency-key'], `hold-${o.id}`);
  assertEquals(h.headers.authorization, 'Bearer sk_test_123');
  for (const [k, v] of [['amount', '8400'], ['currency', 'usd'], ['capture_method', 'manual'], ['off_session', 'true'], ['confirm', 'true'],
    ['customer', 'cus_1'], ['payment_method', 'pm_1'], ['metadata[orderId]', o.id], ['metadata[kind]', 'hold']]) {
    assertEquals(h.body.get(k), v, k);
  }
  assertEquals(o.payment_state, 'held');
  assertEquals(o.hold_intent, 'pi_hold_1');
  assertEquals(o.hold_expires_at, '2026-12-13T10:00:00.000Z');
  // email with an order link whose token hashes to the stored hash
  assertEquals(s.emails.length, 1);
  assertEquals(s.emails[0].to, 'ann@example.com');
  assertMatch(s.emails[0].subject, /We have your order #1/);
  const token = tokenFromLink(s.emails[0].text)!;
  assertEquals(await hashToken(token), o.token_hash);
  const kinds = s.db.orderEvents.filter((e) => e.order_id === o.id).map((e) => e.kind);
  assertEquals(kinds, ['order_created', 'hold_placed', 'email_order_received', 'uploads_moved']);
  assert(s.db.stripeEvents.get('evt_1')?.processed_at, 'event marked processed at the end');
  // never logs secrets, email, token or body
  const all = logs.join('\n');
  for (const secret of ['sk_test_123', SECRET, 'ann@example.com', token, 'pm_1']) assert(!all.includes(secret), `logged ${secret}`);
});

Deno.test('the same event delivered twice creates 1 order, 1 hold and 1 email', async () => {
  const s = setup();
  await seedDraft(s.db);
  const ev = event('evt_1', 'checkout.session.completed', session());
  assertEquals((await deliver(s.deps, ev)).status, 200);
  assertEquals((await deliver(s.deps, ev)).status, 200);
  // a different event for the same session is also absorbed
  assertEquals((await deliver(s.deps, event('evt_2', 'checkout.session.completed', session()))).status, 200);
  assertEquals(s.db.orders.length, 1);
  assertEquals(s.holdPosts().length, 1);
  assertEquals(s.emails.length, 1);
  assertEquals(s.db.settings.paid_orders_count, 1);
});

Deno.test('a crash after the order commit is finished by the retry: one order, one hold, new token, email sent once', async () => {
  const s = setup({ emailFailFirst: 1 });
  await seedDraft(s.db);
  const ev = event('evt_1', 'checkout.session.completed', session());
  assertEquals((await deliver(s.deps, ev)).status, 500);
  const firstHash = s.db.orders[0].token_hash;
  assertEquals(s.db.orders[0].payment_state, 'held');
  assertEquals(s.db.stripeEvents.get('evt_1')?.processed_at ?? null, null, 'not marked processed');
  assertEquals((await deliver(s.deps, ev)).status, 200);
  assertEquals(s.db.orders.length, 1);
  assertEquals(s.holdPosts().length, 1);
  assertEquals(s.db.settings.paid_orders_count, 1);
  assertEquals(s.emails.length, 1);
  const o = s.db.orders[0];
  assert(o.token_hash !== firstHash, 'raw token was unknown on retry, so it was rotated');
  assertEquals(await hashToken(tokenFromLink(s.emails[0].text)!), o.token_hash);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'token_rotated').length, 1);
  assertEquals(o.uploads, [{ path: `orders/${o.id}/0.jpg` }, { path: `orders/${o.id}/1.jpg` }]);
});

Deno.test('retry after a crash mid-move tolerates already-moved uploads', async () => {
  const s = setup();
  await seedDraft(s.db);
  const realMove = s.db.moveUpload.bind(s.db);
  let moves = 0;
  s.db.moveUpload = (from, to) => (++moves === 2 ? Promise.reject(new Error('storage down')) : realMove(from, to));
  const ev = event('evt_1', 'checkout.session.completed', session());
  assertEquals((await deliver(s.deps, ev)).status, 500);
  s.db.moveUpload = realMove;
  assertEquals((await deliver(s.deps, ev)).status, 200);
  const o = s.db.orders[0];
  assertEquals(o.uploads, [{ path: `orders/${o.id}/0.jpg` }, { path: `orders/${o.id}/1.jpg` }]);
  assertEquals(s.emails.length, 1);
});

Deno.test('a hold that comes back requires_action leaves the order with hold_failed and sends hold_confirm', async () => {
  const s = setup({ hold: (n) => ({ status: 200, body: { id: `pi_hold_${n}`, status: 'requires_action' } }) });
  await seedDraft(s.db);
  assertEquals((await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()))).status, 200);
  const o = s.db.orders[0];
  assertEquals(o.payment_state, 'hold_failed');
  assertEquals(o.hold_intent, 'pi_hold_1');
  assertEquals(o.hold_expires_at, null);
  assertEquals(s.emails.map((e) => e.subject), ['We have your order #1', 'Confirm your payment hold']);
  assertMatch(s.emails[1].text, /\$84\.00/);
  assertEquals(tokenFromLink(s.emails[0].text), tokenFromLink(s.emails[1].text));
  const kinds = s.db.orderEvents.map((e) => e.kind);
  assert(kinds.includes('hold_failed') && kinds.includes('email_hold_confirm'));
});

Deno.test('a declined hold (402 card_error) is hold_failed and keeps the PaymentIntent id', async () => {
  const s = setup({
    hold: (n) => ({ status: 402, body: { error: { type: 'card_error', code: 'authentication_required', payment_intent: { id: `pi_hold_${n}`, status: 'requires_payment_method' } } } }),
  });
  await seedDraft(s.db);
  assertEquals((await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()))).status, 200);
  assertEquals([s.db.orders[0].payment_state, s.db.orders[0].hold_intent], ['hold_failed', 'pi_hold_1']);
  assertEquals(s.emails.length, 2);
  assertEquals(s.db.orderEvents.find((e) => e.kind === 'hold_failed')?.detail?.code, 'authentication_required');
});

Deno.test('a Stripe outage on the hold returns 500 so Stripe retries; the retry places the hold', async () => {
  let fail = true;
  const s = setup({ hold: (n) => fail ? { status: 500, body: { error: { type: 'api_error' } } } : { status: 200, body: { id: `pi_hold_${n}`, status: 'requires_capture' } } });
  await seedDraft(s.db);
  const ev = event('evt_1', 'checkout.session.completed', session());
  assertEquals((await deliver(s.deps, ev)).status, 500);
  assertEquals(s.db.orders[0].payment_state, 'fee_paid');
  assertEquals(s.emails.length, 0);
  fail = false;
  assertEquals((await deliver(s.deps, ev)).status, 200);
  assertEquals([s.db.orders.length, s.db.orders[0].payment_state, s.emails.length], [1, 'held', 1]);
  assertEquals(new Set(s.holdPosts().map((p) => p.headers['idempotency-key'])).size, 1);
});

Deno.test('21st paid order with founding metadata keeps founding amounts and logs tier_mismatch', async () => {
  const s = setup();
  await seedDraft(s.db);
  s.db.settings.paid_orders_count = 20;
  assertEquals((await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()))).status, 200);
  const o = s.db.orders[0];
  assertEquals([o.tier, o.fee_cents, o.hold_cents, o.total_cents], ['founding', 1500, 8400, 9900]);
  assertEquals(s.holdPosts()[0].body.get('amount'), '8400');
  const m = s.db.orderEvents.find((e) => e.kind === 'tier_mismatch');
  assertEquals(m?.detail, { charged_tier: 'founding', count_tier: 'standard', paid_orders_count: 21, founding_limit: 20 });
});

Deno.test('a session that fails server-side checks creates no order and records checkout_rejected', async () => {
  const bad: [Record<string, unknown>, Record<string, string>][] = [
    [{ payment_status: 'unpaid' }, {}],
    [{ amount_total: 100 }, {}],
    [{ currency: 'eur' }, {}],
    [{}, { plan: 'gold' }],
    [{}, { tier: 'vip' }],
    [{}, { hold: '1' }], // total != fee + hold
    [{}, { draftId: 'not-a-uuid' }],
  ];
  for (const [i, [over, meta]] of bad.entries()) {
    const s = setup();
    await seedDraft(s.db);
    assertEquals((await deliver(s.deps, event(`evt_${i}`, 'checkout.session.completed', session(over, meta)))).status, 200);
    assertEquals(s.db.orders.length, 0, JSON.stringify([over, meta]));
    assertEquals(s.holdPosts().length + s.emails.length, 0);
    assertEquals(s.db.orderEvents.map((e) => [e.order_id, e.kind]), [[null, 'checkout_rejected']]);
    assertEquals(s.db.settings.paid_orders_count, 0);
    assert(s.db.stripeEvents.get(`evt_${i}`)?.processed_at);
  }
});

Deno.test('payment_intent.canceled: our hold not released by us becomes hold_expired; released/unknown are left alone', async () => {
  const s = setup();
  await seedDraft(s.db);
  await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()));
  const o = s.db.orders[0];
  const canceled = (id: string) => ({ id, object: 'payment_intent', status: 'canceled', cancellation_reason: 'automatic' });
  assertEquals((await deliver(s.deps, event('evt_c1', 'payment_intent.canceled', canceled('pi_hold_1')))).status, 200);
  assertEquals(o.payment_state, 'hold_expired');
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'hold_expired').length, 1);
  assertEquals((await deliver(s.deps, event('evt_c1', 'payment_intent.canceled', canceled('pi_hold_1')))).status, 200);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'hold_expired').length, 1);

  o.payment_state = 'released';
  assertEquals((await deliver(s.deps, event('evt_c2', 'payment_intent.canceled', canceled('pi_hold_1')))).status, 200);
  assertEquals(o.payment_state, 'released');
  o.payment_state = 'held';
  o.stage = 'declined';
  assertEquals((await deliver(s.deps, event('evt_c3', 'payment_intent.canceled', canceled('pi_hold_1')))).status, 200);
  assertEquals(o.payment_state, 'held');
  assertEquals((await deliver(s.deps, event('evt_c4', 'payment_intent.canceled', canceled('pi_other')))).status, 200);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'hold_expired').length, 1);
});

Deno.test('other event types are acknowledged and recorded', async () => {
  const s = setup();
  assertEquals((await deliver(s.deps, event('evt_x', 'customer.created', { id: 'cus_1' }))).status, 200);
  assert(s.db.stripeEvents.get('evt_x')?.processed_at);
  assertEquals(s.db.orders.length, 0);
});
