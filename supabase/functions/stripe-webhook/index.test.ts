import { assert, assertEquals, assertMatch } from 'jsr:@std/assert@1';
import { createFakeDb } from '../_shared/db.ts';
import { hashToken } from '../_shared/tokens.ts';
import { signStripePayload, STRIPE_API_VERSION } from '../_shared/stripe.ts';
import { orderToken } from '../_shared/orderToken.ts';
import { makeHandler as webhook } from './index.ts';

const SECRET = 'whsec_test_secret';
const TOKEN_SECRET = 'order-token-secret-0123456789abcdef';
const T0 = new Date('2026-12-06T10:00:00Z');
const NOW_SEC = T0.getTime() / 1000;
const DRAFT = '11111111-1111-4111-8111-111111111111';

interface HoldReply { status: number; body: unknown }
interface Opts {
  hold?: (n: number) => HoldReply; emailFailFirst?: number; emailStatus?: number; feePm?: string | null; tokenSecret?: string;
  /** The hold PaymentIntent as GET /v1/payment_intents/<id>?expand[]=latest_charge answers it. */
  retrieveHold?: (id: string) => HoldReply;
  kickFails?: boolean;
}
/** Stripe's card authorization deadline for the hold (latest_charge.payment_method_details.card.capture_before). */
const CAPTURE_BEFORE = Date.parse('2026-12-12T22:00:00Z') / 1000;
const charge = (captureBefore: number | null = CAPTURE_BEFORE) =>
  ({ id: 'ch_1', object: 'charge', payment_method_details: { type: 'card', card: { brand: 'visa', capture_before: captureBefore } } });

/** Fake Stripe + Resend behind one fetch. The hold endpoint honours Idempotency-Key like Stripe does. */
function setup(opts: Opts = {}) {
  const db = createFakeDb(() => T0);
  const stripe: { method: string; url: string; body: URLSearchParams; headers: Record<string, string> }[] = [];
  const emails: { to: string; subject: string; text: string }[] = [];
  const kicks: { url: string; secret: string | null; body: unknown }[] = [];
  const byKey = new Map<string, HoldReply>();
  let holds = 0;
  let emailFails = opts.emailFailFirst ?? 0;
  const hold = opts.hold ?? ((n: number) => ({ status: 200, body: { id: `pi_hold_${n}`, status: 'requires_capture', latest_charge: charge() } }));
  const retrieveHold = opts.retrieveHold ?? ((id: string) => ({ status: 200, body: { id, status: 'requires_capture', latest_charge: charge() } }));
  const f = ((url: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    if (url.startsWith('https://api.stripe.com/')) {
      stripe.push({ method: init.method ?? 'GET', url, body: new URLSearchParams((init.body as string) ?? ''), headers });
      const fee = /\/v1\/payment_intents\/(pi_fee_\w+)$/.exec(url);
      if (fee) {
        return Promise.resolve(Response.json({ id: fee[1], status: 'succeeded', payment_method: opts.feePm === undefined ? 'pm_1' : opts.feePm, customer: 'cus_1' }));
      }
      const held = /\/v1\/payment_intents\/(pi_\w+)\?expand\[\]=latest_charge$/.exec(url);
      if (held && (init.method ?? 'GET') === 'GET') {
        const r = retrieveHold(held[1]);
        return Promise.resolve(Response.json(r.body, { status: r.status }));
      }
      const cancel = /\/v1\/payment_intents\/(pi_\w+)\/cancel$/.exec(url);
      if (cancel && init.method === 'POST') return Promise.resolve(Response.json({ id: cancel[1], status: 'canceled' }));
      if (url.endsWith('/v1/payment_intents') && init.method === 'POST') {
        const key = headers['idempotency-key'];
        const r = byKey.get(key) ?? hold(++holds);
        // a 5xx may stay cached under the key for up to 24 h in real Stripe; the fake lets the next try through
        if (r.status < 500) byKey.set(key, r);
        return Promise.resolve(Response.json(r.body, { status: r.status }));
      }
      return Promise.resolve(Response.json({ error: { type: 'invalid_request_error' } }, { status: 404 }));
    }
    if (url.endsWith('/functions/v1/brief-draft')) {
      kicks.push({ url, secret: (headers['x-cron-secret'] ?? null), body: JSON.parse(init.body as string) });
      return opts.kickFails ? Promise.reject(new Error('down')) : Promise.resolve(Response.json({ outcome: 'ready' }));
    }
    if (url.includes('resend')) {
      if (emailFails > 0) {
        emailFails--;
        return Promise.resolve(new Response('down', { status: opts.emailStatus ?? 503 }));
      }
      const b = JSON.parse(init.body as string);
      emails.push({ to: b.to, subject: b.subject, text: b.text });
      return Promise.resolve(Response.json({ id: 'em_1' }));
    }
    return Promise.reject(new Error(`unexpected ${url}`));
  }) as unknown as typeof fetch;
  const env = (k: string) => ({
    STRIPE_SECRET_KEY: 'sk_test_123', STRIPE_WEBHOOK_SECRET: SECRET, RESEND_API_KEY: 'rk', EMAIL_FROM: 'NinthWindow <hello@ninthwindow.app>',
    SUPABASE_URL: 'https://proj.supabase.co', DAILY_CRON_SECRET: 'cron-secret-'.padEnd(40, 'c'),
    ...(opts.tokenSecret === '' ? {} : { ORDER_TOKEN_SECRET: opts.tokenSecret ?? TOKEN_SECRET }),
  } as Record<string, string>)[k];
  const deps = { db, fetch: f, now: () => T0, env };
  return {
    db, stripe, emails, deps, kicks,
    holdPosts: () => stripe.filter((c) => c.method === 'POST' && c.url.endsWith('/v1/payment_intents')),
    cancels: () => stripe.filter((c) => c.method === 'POST' && c.url.endsWith('/cancel')),
  };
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

async function captureLogs(fn: () => Promise<void>): Promise<string> {
  const logs: string[] = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = (...a: unknown[]) => void logs.push(a.map(String).join(' '));
  try {
    await fn();
  } finally {
    Object.assign(console, orig);
  }
  return logs.join('\n');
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
  assertEquals(h.headers['stripe-version'], STRIPE_API_VERSION);
  for (const [k, v] of [['amount', '8400'], ['currency', 'usd'], ['payment_method_types[0]', 'card'], ['capture_method', 'manual'], ['off_session', 'true'], ['confirm', 'true'],
    ['customer', 'cus_1'], ['payment_method', 'pm_1'], ['metadata[orderId]', o.id], ['metadata[kind]', 'hold'], ['expand[0]', 'latest_charge']]) {
    assertEquals(h.body.get(k), v, k);
  }
  assertEquals(o.payment_state, 'held');
  assertEquals(o.hold_intent, 'pi_hold_1');
  assertEquals(o.hold_expires_at, '2026-12-12T22:00:00.000Z', "Stripe's capture_before, not a computed 7 days");
  // the funnel's last step: one paid visit with the draft's source
  assertEquals(s.db.visits, [{ kind: 'paid', source: 'eight-windows' }]);
  // email with an order link whose token hashes to the stored hash
  assertEquals(s.emails.length, 1);
  assertEquals(s.emails[0].to, 'ann@example.com');
  assertMatch(s.emails[0].subject, /We have your order #1001/);
  const token = tokenFromLink(s.emails[0].text)!;
  assertEquals(await hashToken(token), o.token_hash);
  const kinds = s.db.orderEvents.filter((e) => e.order_id === o.id).map((e) => e.kind).filter((k) => !k.startsWith('owner_alert'));
  assertEquals(kinds, ['order_created', 'email_order_received', 'hold_placed', 'uploads_moved', 'draft_queued']);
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

Deno.test('a failed order_received send still places the hold; the retry sends the email once: one order, one hold, same token', async () => {
  const s = setup({ emailFailFirst: 1 });
  await seedDraft(s.db);
  const ev = event('evt_1', 'checkout.session.completed', session());
  const logs = await captureLogs(async () => assertEquals((await deliver(s.deps, ev)).status, 500));
  assert(logs.includes('webhook_failed email_failed_503'), logs);
  assert(!logs.includes('ann@example.com'));
  const firstHash = s.db.orders[0].token_hash;
  assertEquals(firstHash, await hashToken(await orderToken(TOKEN_SECRET, 'cs_test_1')), 'token derived from the session');
  assertEquals(s.db.orders[0].payment_state, 'held', 'a failed email never blocks the hold');
  assertEquals(s.holdPosts().length, 1);
  assertEquals(s.db.orders[0].uploads, [{ path: `orders/${s.db.orders[0].id}/0.jpg` }, { path: `orders/${s.db.orders[0].id}/1.jpg` }]);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'email_order_received').length, 0, 'failed send released its claim');
  assertEquals(s.db.stripeEvents.get('evt_1')?.processed_at ?? null, null, 'not marked processed');
  assertEquals((await deliver(s.deps, ev)).status, 200);
  assertEquals(s.db.orders.length, 1);
  assertEquals(s.holdPosts().length, 1);
  assertEquals(s.db.settings.paid_orders_count, 1);
  assertEquals(s.emails.length, 1);
  const o = s.db.orders[0];
  assertEquals(o.token_hash, firstHash, 'retry recomputes the same token: no rotation');
  assertEquals(await hashToken(tokenFromLink(s.emails[0].text)!), o.token_hash);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'token_rotated').length, 0);
  assertEquals(o.uploads, [{ path: `orders/${o.id}/0.jpg` }, { path: `orders/${o.id}/1.jpg` }]);
  assertEquals(s.db.visits.filter((v) => v.kind === 'paid').length, 1, 'the retry records no second paid visit');
});

Deno.test('a permanent Resend error (422) on order_received: hold placed, uploads moved, event left open for a retry', async () => {
  const s = setup({ emailFailFirst: 99, emailStatus: 422 });
  await seedDraft(s.db);
  const ev = event('evt_1', 'checkout.session.completed', session());
  const logs = await captureLogs(async () => assertEquals((await deliver(s.deps, ev)).status, 500));
  assert(logs.includes('webhook_failed email_failed_422'), logs);
  const o = s.db.orders[0];
  assertEquals([o.payment_state, o.hold_intent], ['held', 'pi_hold_1']);
  assertEquals(o.uploads, [{ path: `orders/${o.id}/0.jpg` }, { path: `orders/${o.id}/1.jpg` }]);
  assertEquals(s.db.stripeEvents.get('evt_1')?.processed_at ?? null, null);
  // every retry fails the same way and never places a second hold
  await captureLogs(async () => assertEquals((await deliver(s.deps, ev)).status, 500));
  assertEquals(s.holdPosts().length, 1);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'hold_placed').length, 1);
});

Deno.test('a hold created after the order left fee_paid is cancelled and recorded, never orphaned', async () => {
  const s = setup();
  await seedDraft(s.db);
  const real = s.db.setPaymentState.bind(s.db);
  // the order moves on (e.g. a decline) between loading it and recording the hold
  s.db.setPaymentState = (id, from, to, kind, detail, patch) => {
    if (kind === 'hold_placed') {
      Object.assign(s.db.orders[0], { stage: 'declined', payment_state: 'released' });
      return Promise.resolve(false);
    }
    return real(id, from, to, kind, detail, patch);
  };
  assertEquals((await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()))).status, 200);
  const o = s.db.orders[0];
  assertEquals([o.payment_state, o.hold_intent], ['released', null]);
  const [c] = s.cancels();
  assertEquals(s.cancels().length, 1);
  assert(c.url.endsWith('/v1/payment_intents/pi_hold_1/cancel'));
  assertEquals(c.headers['idempotency-key'], 'cancel-orphan-pi_hold_1');
  const orphan = s.db.orderEvents.find((e) => e.kind === 'hold_orphaned');
  assertEquals([orphan?.order_id, orphan?.detail.intent, orphan?.detail.state, orphan?.detail.cancelled], [o.id, 'pi_hold_1', 'released', true]);
});

Deno.test('hold_expires_at falls back to 7 days, with a log line, when Stripe sends no capture_before', async () => {
  const s = setup({ hold: (n) => ({ status: 200, body: { id: `pi_hold_${n}`, status: 'requires_capture', latest_charge: charge(null) } }) });
  await seedDraft(s.db);
  const logs = await captureLogs(async () =>
    assertEquals((await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()))).status, 200));
  assertEquals(s.db.orders[0].hold_expires_at, '2026-12-13T10:00:00.000Z');
  assert(logs.includes('hold_expiry_fallback'), logs);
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
  assertEquals(s.emails.map((e) => e.subject), ['We have your order #1001', 'Confirm your payment hold']);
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

Deno.test('a non-retryable hold error (400) is hold_failed with its code; the owner is told, no hold_confirm without an intent', async () => {
  const s = setup({ hold: () => ({ status: 400, body: { error: { type: 'invalid_request_error', code: 'resource_missing' } } }) });
  await seedDraft(s.db);
  assertEquals((await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()))).status, 200);
  const o = s.db.orders[0];
  assertEquals([o.payment_state, o.hold_intent], ['hold_failed', null]);
  assertEquals(s.emails.map((e) => e.subject), ['We have your order #1001']);
  const ev = s.db.orderEvents.find((e) => e.kind === 'hold_needs_owner');
  assertEquals([ev?.detail?.code, ev?.detail?.status], ['resource_missing', 400]);
  assert(s.db.stripeEvents.get('evt_1')?.processed_at);
});

Deno.test('a 402 without a PaymentIntent and a missing saved card both go to the owner, not hold_confirm', async () => {
  const s = setup({ hold: () => ({ status: 402, body: { error: { type: 'card_error', code: 'card_declined' } } }) });
  await seedDraft(s.db);
  await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()));
  assertEquals(s.db.orders[0].payment_state, 'hold_failed');
  assertEquals(s.emails.length, 1);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'hold_needs_owner').length, 1);

  const n = setup({ feePm: null });
  await seedDraft(n.db);
  await deliver(n.deps, event('evt_1', 'checkout.session.completed', session()));
  assertEquals([n.db.orders[0].payment_state, n.holdPosts().length, n.emails.length], ['hold_failed', 0, 1]);
  assertEquals(n.db.orderEvents.find((e) => e.kind === 'hold_needs_owner')?.detail?.reason, 'no_saved_card');
});

Deno.test('409 and 429 on the hold are retried (500), not treated as a failed hold', async () => {
  for (const status of [409, 429]) {
    const s = setup({ hold: () => ({ status, body: { error: { type: 'idempotency_error' } } }) });
    await seedDraft(s.db);
    assertEquals((await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()))).status, 500);
    assertEquals(s.db.orders[0].payment_state, 'fee_paid');
  }
});

Deno.test('a second paid session for the same draft creates no order, hold or email and records duplicate_payment', async () => {
  const s = setup();
  await seedDraft(s.db);
  await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()));
  const second = session({ id: 'cs_test_2', payment_intent: 'pi_fee_2' });
  assertEquals((await deliver(s.deps, event('evt_2', 'checkout.session.completed', second))).status, 200);
  assertEquals(s.db.orders.length, 1);
  assertEquals(s.holdPosts().length, 1);
  assertEquals(s.emails.length, 1);
  assertEquals(s.db.settings.paid_orders_count, 1);
  const dup = s.db.orderEvents.filter((e) => e.kind === 'duplicate_payment');
  assertEquals(dup.map((e) => [e.order_id, e.detail.session]), [[s.db.orders[0].id, 'cs_test_2']]);
  assert(s.db.stripeEvents.get('evt_2')?.processed_at);
});

Deno.test('a paid session whose draft is gone creates no order and records checkout_rejected', async () => {
  const s = setup();
  assertEquals((await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()))).status, 200);
  assertEquals(s.db.orders.length + s.holdPosts().length + s.emails.length, 0);
  assertEquals(s.db.settings.paid_orders_count, 0);
  assertEquals(s.db.orderEvents.map((e) => [e.order_id, e.kind, e.detail.reason]), [[null, 'checkout_rejected', 'draft_missing']]);
});

Deno.test('concurrent duplicate deliveries send one order_received whose link works', async () => {
  const s = setup();
  await seedDraft(s.db);
  const ev = event('evt_1', 'checkout.session.completed', session());
  const [a, b] = await Promise.all([deliver(s.deps, ev), deliver(s.deps, ev)]);
  // the claim loser answers 200 if the winner already marked the email sent, else 500 (not done; Stripe retries).
  // The deterministic in-flight case has its own test below.
  assert([a.status, b.status].includes(200) && [a.status, b.status].every((x) => x === 200 || x === 500));
  assertEquals(s.db.orders.length, 1);
  assertEquals((await deliver(s.deps, ev)).status, 200);
  assertEquals(s.emails.length, 1);
  assertEquals(await hashToken(tokenFromLink(s.emails[0].text)!), s.db.orders[0].token_hash);
  assertEquals(s.db.orders[0].hold_intent, 'pi_hold_1');
  assertEquals(s.cancels().length, 0, 'the run that lost the race finds its intent recorded and cancels nothing');
  assertEquals(s.holdPosts().every((p) => p.headers['idempotency-key'] === `hold-${s.db.orders[0].id}`), true);
});

Deno.test('hold_failed after order_received: hold_confirm carries the same link (deterministic token, no rotation)', async () => {
  const s = setup({ hold: (n) => ({ status: 200, body: { id: `pi_hold_${n}`, status: 'requires_action' } }), emailFailFirst: 0 });
  await seedDraft(s.db);
  // first run: order_received sent, then the hold_confirm send fails
  let sends = 0;
  const f = s.deps.fetch;
  s.deps.fetch = ((url: string, init?: RequestInit) =>
    url.includes('resend') && ++sends === 2 ? Promise.resolve(new Response('down', { status: 503 })) : f(url, init)) as typeof fetch;
  const ev = event('evt_1', 'checkout.session.completed', session());
  assertEquals((await deliver(s.deps, ev)).status, 500);
  assertEquals((await deliver(s.deps, ev)).status, 200);
  assertEquals(s.emails.map((e) => e.subject), ['We have your order #1001', 'Confirm your payment hold']);
  assertEquals(tokenFromLink(s.emails[0].text), tokenFromLink(s.emails[1].text));
  assertEquals(await hashToken(tokenFromLink(s.emails[1].text)!), s.db.orders[0].token_hash);
});

Deno.test('a claim held by another run and not yet sent keeps the event not done (500)', async () => {
  const s = setup();
  await seedDraft(s.db);
  const realClaim = s.db.claimOrderEmail.bind(s.db);
  // another run claimed order_received and has not sent it yet
  s.db.claimOrderEmail = (id, kind) => realClaim(id, kind).then(() => false);
  const ev = event('evt_1', 'checkout.session.completed', session());
  assertEquals((await deliver(s.deps, ev)).status, 500);
  assertEquals(s.db.stripeEvents.get('evt_1')?.processed_at ?? null, null);
  assertEquals(s.emails.length, 0);
});

Deno.test('missing or short ORDER_TOKEN_SECRET fails closed with 500 before any order', async () => {
  for (const tokenSecret of ['', 'short']) {
    const s = setup({ tokenSecret });
    await seedDraft(s.db);
    const logs = await captureLogs(async () => assertEquals((await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()))).status, 500));
    assert(logs.includes('webhook_failed no_token_secret'), logs);
    assertEquals(s.db.orders.length + s.emails.length + s.holdPosts().length, 0);
    assertEquals(s.db.drafts.length, 1);
  }
});

Deno.test('payment_intent.amount_capturable_updated: a confirmed hold_failed hold becomes held, idempotently', async () => {
  const s = setup({ hold: (n) => ({ status: 200, body: { id: `pi_hold_${n}`, status: 'requires_action' } }) });
  await seedDraft(s.db);
  await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()));
  const o = s.db.orders[0];
  assertEquals(o.payment_state, 'hold_failed');
  const pi = (status: string, id = 'pi_hold_1') => ({ id, object: 'payment_intent', status, amount_capturable: 8400 });
  assertEquals((await deliver(s.deps, event('evt_a0', 'payment_intent.amount_capturable_updated', pi('requires_action')))).status, 200);
  assertEquals(o.payment_state, 'hold_failed', 'only requires_capture counts');
  assertEquals((await deliver(s.deps, event('evt_a1', 'payment_intent.amount_capturable_updated', pi('requires_capture')))).status, 200);
  assertEquals([o.payment_state, o.hold_expires_at], ['held', '2026-12-12T22:00:00.000Z']);
  assert(s.stripe.some((c) => c.method === 'GET' && c.url.endsWith('/v1/payment_intents/pi_hold_1?expand[]=latest_charge')));
  assertEquals((await deliver(s.deps, event('evt_a2', 'payment_intent.amount_capturable_updated', pi('requires_capture')))).status, 200);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'hold_confirmed').length, 1);
  for (const [payment_state, stage] of [['released', 'submitted'], ['captured', 'approved'], ['hold_expired', 'submitted'], ['hold_failed', 'declined']]) {
    o.payment_state = payment_state;
    o.stage = stage;
    await deliver(s.deps, event(`evt_${payment_state}_${stage}`, 'payment_intent.amount_capturable_updated', pi('requires_capture')));
    assertEquals(o.payment_state, payment_state);
  }
  await deliver(s.deps, event('evt_other', 'payment_intent.amount_capturable_updated', pi('requires_capture', 'pi_unknown')));
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'hold_confirmed').length, 1);
});

Deno.test('payment_intent.amount_capturable_updated stores the card the client confirmed with (a changed payment method)', async () => {
  const s = setup({ hold: (n) => ({ status: 200, body: { id: `pi_hold_${n}`, status: 'requires_action' } }) });
  await seedDraft(s.db);
  await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()));
  const o = s.db.orders[0];
  const before = o.stripe_payment_method;
  assert(before && before !== 'pm_other_card');
  const pi = (pm: unknown) => ({ id: 'pi_hold_1', object: 'payment_intent', status: 'requires_capture', amount_capturable: 8400, payment_method: pm });
  await deliver(s.deps, event('evt_pm1', 'payment_intent.amount_capturable_updated', pi('pm_other_card')));
  assertEquals([o.payment_state, o.stripe_payment_method], ['held', 'pm_other_card']);
  // an expanded payment_method object counts too; a replay or a refused transition changes nothing
  o.payment_state = 'hold_failed';
  await deliver(s.deps, event('evt_pm2', 'payment_intent.amount_capturable_updated', pi({ id: 'pm_third' })));
  assertEquals(o.stripe_payment_method, 'pm_third');
  o.payment_state = 'released';
  await deliver(s.deps, event('evt_pm3', 'payment_intent.amount_capturable_updated', pi('pm_ignored')));
  assertEquals(o.stripe_payment_method, 'pm_third', 'a refused transition keeps the stored card');
});

Deno.test('a Stripe outage on the hold returns 500 so Stripe retries; the retry places the hold', async () => {
  let fail = true;
  const s = setup({ hold: (n) => fail ? { status: 500, body: { error: { type: 'api_error' } } } : { status: 200, body: { id: `pi_hold_${n}`, status: 'requires_capture' } } });
  await seedDraft(s.db);
  const ev = event('evt_1', 'checkout.session.completed', session());
  assertEquals((await deliver(s.deps, ev)).status, 500);
  assertEquals(s.db.orders[0].payment_state, 'fee_paid');
  assertEquals(s.emails.length, 1, 'the client already has the order link');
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
    [{ amount_total: 1500 }, { preview: '2000' }], // preview paid for but not charged
    [{ amount_total: 3500 }, { preview: '1500' }], // charged amount != fee + preview
    [{}, { preview: '20.5' }],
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

Deno.test('webhooks around order-approve / order-decline: capturing is never re-held, a cancelled capturing hold expires, releasing ends released', async () => {
  const s = setup();
  await seedDraft(s.db);
  await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()));
  const o = s.db.orders[0];
  const canceled = { id: 'pi_hold_1', object: 'payment_intent', status: 'canceled', cancellation_reason: 'requested_by_customer' };
  const capturable = { id: 'pi_hold_1', object: 'payment_intent', status: 'requires_capture' };

  // approval in flight: amount_capturable_updated never re-holds it
  Object.assign(o, { stage: 'brief', payment_state: 'capturing' });
  await deliver(s.deps, event('evt_k2', 'payment_intent.amount_capturable_updated', capturable));
  assertEquals([o.stage, o.payment_state], ['brief', 'capturing']);
  // a cancelled hold was definitely not captured: capturing (e.g. left by an unknown outcome) -> hold_expired, stage kept
  await deliver(s.deps, event('evt_k1', 'payment_intent.canceled', canceled));
  assertEquals([o.stage, o.payment_state], ['brief', 'hold_expired']);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'hold_expired').map((e) => e.detail.from), ['capturing']);

  // decline in flight (or its cancel failed): our own cancel's webhook finishes the release
  Object.assign(o, { stage: 'declined', payment_state: 'releasing' });
  await deliver(s.deps, event('evt_k3', 'payment_intent.amount_capturable_updated', capturable));
  assertEquals(o.payment_state, 'releasing');
  await deliver(s.deps, event('evt_k4', 'payment_intent.canceled', canceled));
  assertEquals([o.stage, o.payment_state], ['declined', 'released']);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'hold_expired').length, 1, 'only the capturing one above');
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'hold_released').map((e) => e.detail.via), ['webhook']);

  // the client chose the full version (order-full) and its cancel failed: the cancel webhook finishes that release too
  Object.assign(o, { stage: 'full_build', payment_state: 'releasing' });
  await deliver(s.deps, event('evt_k5', 'payment_intent.canceled', canceled));
  assertEquals([o.stage, o.payment_state], ['full_build', 'released']);
  // a full_build order whose hold is still held (the release had not started) ends released, never hold_expired
  Object.assign(o, { stage: 'full_build', payment_state: 'held' });
  await deliver(s.deps, event('evt_k6', 'payment_intent.canceled', canceled));
  assertEquals([o.stage, o.payment_state], ['full_build', 'released']);
});

Deno.test('payment_intent.succeeded settles a hold capture whose answer was lost: capturing or held at brief -> approved, once', async () => {
  const s = setup();
  await seedDraft(s.db);
  await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()));
  const o = s.db.orders[0];
  const succeeded = (id: string) => ({ id, object: 'payment_intent', status: 'succeeded' });
  const approvedEvents = () => s.db.orderEvents.filter((e) => e.kind === 'approved');

  // the brief-fee PaymentIntent is not a hold: ignored
  Object.assign(o, { stage: 'brief', payment_state: 'capturing' });
  assertEquals((await deliver(s.deps, event('evt_s0', 'payment_intent.succeeded', succeeded('pi_fee_1')))).status, 200);
  assertEquals([o.stage, o.payment_state], ['brief', 'capturing']);

  assertEquals((await deliver(s.deps, event('evt_s1', 'payment_intent.succeeded', succeeded('pi_hold_1')))).status, 200);
  assertEquals([o.stage, o.payment_state, o.approved_at], ['approved', 'captured', T0.toISOString()]);
  assertEquals(approvedEvents().map((e) => e.detail.via), ['webhook']);
  // redelivered (same id) and a second event: no change, no second approval
  await deliver(s.deps, event('evt_s1', 'payment_intent.succeeded', succeeded('pi_hold_1')));
  await deliver(s.deps, event('evt_s2', 'payment_intent.succeeded', succeeded('pi_hold_1')));
  assertEquals(approvedEvents().length, 1);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'capture_unexpected').length, 0);

  // held at stage brief with no approval started by the client (e.g. captured in the Stripe dashboard):
  // not an approval; the owner is alerted and the stage stays brief
  const fresh = s.db.orderEvents.filter((e) => e.order_id === o.id && e.kind !== 'approved');
  s.db.orderEvents.splice(0, s.db.orderEvents.length, ...fresh.filter((e) => e.kind !== 'capture_started'));
  Object.assign(o, { stage: 'brief', payment_state: 'held', approved_at: null });
  await deliver(s.deps, event('evt_s3', 'payment_intent.succeeded', succeeded('pi_hold_1')));
  assertEquals([o.stage, o.payment_state, o.approved_at], ['brief', 'held', null]);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'capture_unexpected').length, 1);

  // held at stage brief after the client started an approval (capture answer lost, order reverted): approved
  s.db.orderEvents.push({ order_id: o.id, kind: 'capture_started', detail: { from: 'held', to: 'capturing' } });
  await deliver(s.deps, event('evt_s3b', 'payment_intent.succeeded', succeeded('pi_hold_1')));
  assertEquals([o.stage, o.payment_state], ['approved', 'captured']);

  // a capture of a declined order is an owner alert, not an approval
  Object.assign(o, { stage: 'declined', payment_state: 'releasing' });
  await deliver(s.deps, event('evt_s4', 'payment_intent.succeeded', succeeded('pi_hold_1')));
  assertEquals([o.stage, o.payment_state], ['declined', 'releasing']);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'release_failed_captured').length, 1);
});

Deno.test('amount_capturable_updated: a Stripe outage reading capture_before is retried (500); a hold without one falls back to 7 days', async () => {
  let reply: HoldReply = { status: 500, body: { error: { type: 'api_error' } } };
  const s = setup({ hold: (n) => ({ status: 200, body: { id: `pi_hold_${n}`, status: 'requires_action' } }), retrieveHold: () => reply });
  await seedDraft(s.db);
  await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()));
  const o = s.db.orders[0];
  const pi = { id: 'pi_hold_1', object: 'payment_intent', status: 'requires_capture' };
  await captureLogs(async () => assertEquals((await deliver(s.deps, event('evt_a1', 'payment_intent.amount_capturable_updated', pi))).status, 500));
  assertEquals(o.payment_state, 'hold_failed');
  reply = { status: 200, body: { id: 'pi_hold_1', status: 'requires_capture', latest_charge: charge(null) } };
  const logs = await captureLogs(async () =>
    assertEquals((await deliver(s.deps, event('evt_a1', 'payment_intent.amount_capturable_updated', pi))).status, 200));
  assertEquals([o.payment_state, o.hold_expires_at], ['held', '2026-12-13T10:00:00.000Z']);
  assert(logs.includes('hold_expiry_fallback'), logs);
});

Deno.test('the order_received email shows what the client asked for (the summary cards)', async () => {
  const s = setup();
  await seedDraft(s.db);
  s.db.drafts[0].summary = { cards: [{ key: 'purpose', title: 'What it is for', text: 'A plant tracker', flagged: false, note: '' }] };
  await captureLogs(async () => void await deliver(s.deps, event('evt_c1', 'checkout.session.completed', session())));
  assertEquals(s.emails.length, 1);
  assert(s.emails[0].text.includes('What it is for'), s.emails[0].text);
  assert(s.emails[0].text.includes('A plant tracker'));
});

Deno.test('with no summary, the order_received email lists the answers instead', async () => {
  const s = setup();
  await seedDraft(s.db);
  s.db.drafts[0].summary = null;
  s.db.drafts[0].answers = { purpose: 'Track my plants', ref_links: [{ url: 'https://x.co/', note: '' }] };
  await captureLogs(async () => void await deliver(s.deps, event('evt_c2', 'checkout.session.completed', session())));
  assertEquals(s.emails.length, 1);
  assert(s.emails[0].text.includes('Track my plants'), s.emails[0].text);
});

/** The same deps with Pushover wired in: `down` makes it answer 500, and OWNER_EMAIL is left out so the fallback fails too. */
function withPushover(s: ReturnType<typeof setup>, down = false) {
  const pushes: URLSearchParams[] = [];
  const inner = s.deps.fetch;
  const fetch = ((url: string, init: RequestInit = {}) => {
    if (url !== 'https://api.pushover.net/1/messages.json') return inner(url as never, init);
    if (down) return Promise.resolve(new Response('{}', { status: 500 }));
    pushes.push(new URLSearchParams(String(init.body)));
    return Promise.resolve(Response.json({ status: 1 }));
  }) as typeof globalThis.fetch;
  const env = (k: string) => ({ PUSHOVER_APP_TOKEN: 'tok', PUSHOVER_USER_KEY: 'usr' } as Record<string, string>)[k] ?? s.deps.env(k);
  return { deps: { ...s.deps, fetch, env }, pushes };
}

Deno.test('a created order raises one new_order alert (kind, number and plan only); a replayed event raises none', async () => {
  const s = setup();
  await seedDraft(s.db);
  const p = withPushover(s);
  const ev = event('evt_1', 'checkout.session.completed', session());
  assertEquals((await deliver(p.deps, ev)).status, 200);
  const o = s.db.orders[0];
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.title, a.order_id]), [['new_order', `new_order:${o.id}`, 'New order #1001 · two_weeks', o.id]]);
  assertEquals(p.pushes.length, 1);
  assertEquals(p.pushes[0].get('message'), 'New order #1001 · two_weeks');
  assert(!p.pushes[0].toString().includes('Ann') && !p.pushes[0].toString().includes('example.com'));
  assertEquals((await deliver(p.deps, ev)).status, 200);
  assertEquals((await deliver(p.deps, event('evt_2', 'checkout.session.completed', session()))).status, 200);
  assertEquals(s.db.ownerAlerts.length, 1);
  assertEquals(p.pushes.length, 1);
});

Deno.test('no alert for a duplicate payment or a rejected session', async () => {
  const s = setup();
  const p = withPushover(s);
  await deliver(p.deps, event('evt_1', 'checkout.session.completed', session()));
  await seedDraft(s.db);
  await deliver(p.deps, event('evt_2', 'checkout.session.completed', session()));
  await deliver(p.deps, event('evt_3', 'checkout.session.completed', session({ id: 'cs_test_2', payment_intent: 'pi_fee_2' })));
  assertEquals(s.db.ownerAlerts.length, 1, 'only the real order; the duplicate waits for the hourly job');
});

Deno.test('a failing Pushover (and no email address) still answers 200 and the order is complete', async () => {
  const s = setup();
  await seedDraft(s.db);
  const p = withPushover(s, true);
  const res = await deliver(p.deps, event('evt_1', 'checkout.session.completed', session()));
  assertEquals(res.status, 200);
  assertEquals(s.db.orders[0].payment_state, 'held');
  assertEquals(s.emails.length, 1, 'the client still got the order email');
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.sent_at, a.send_attempts]), [['new_order', null, 1]]);
  assert(s.db.stripeEvents.get('evt_1')?.processed_at);
});

Deno.test('an alert that throws is logged as alert_failed and the event is still processed', async () => {
  const s = setup();
  await seedDraft(s.db);
  s.db.addOwnerAlert = () => Promise.reject(new Error('db_error'));
  const logs: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => void logs.push(a.map(String).join(' '));
  let res: Response;
  try {
    res = await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()));
  } finally {
    console.warn = orig;
  }
  assertEquals(res.status, 200);
  assert(logs.includes('alert_failed new_order'), logs.join('|'));
  assert(s.db.stripeEvents.get('evt_1')?.processed_at);
});

Deno.test('payment_intent.succeeded raises one approved alert and dismisses the open ones; a redelivery raises none', async () => {
  const s = setup();
  await seedDraft(s.db);
  const p = withPushover(s);
  await deliver(p.deps, event('evt_1', 'checkout.session.completed', session()));
  const o = s.db.orders[0];
  Object.assign(o, { stage: 'brief', payment_state: 'capturing' });
  const succeeded = { id: 'pi_hold_1', object: 'payment_intent', status: 'succeeded' };
  await deliver(p.deps, event('evt_s1', 'payment_intent.succeeded', succeeded));
  await deliver(p.deps, event('evt_s2', 'payment_intent.succeeded', succeeded));
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.title, !!a.dismissed_at]), [['new_order', 'New order #1001 · two_weeks', true], ['approved', 'Approved · #1001 · two_weeks', false]]);
  assertEquals(p.pushes.length, 2);
});

// ---------- spec §13: the second chance ----------

/** The same deps, with texts switched on (Twilio answers 201) and every Twilio call recorded. */
function withTexts(s: ReturnType<typeof setup>) {
  const texts: string[] = [];
  s.db.ownerSettings.smsEnabled = true;
  const inner = s.deps.fetch;
  const f = ((url: string, init: RequestInit = {}) => {
    if (url.startsWith('https://api.twilio.com/')) {
      texts.push(new URLSearchParams(init.body as string).get('Body') ?? '');
      return Promise.resolve(Response.json({ sid: 'SM1' }, { status: 201 }));
    }
    return inner(url, init);
  }) as typeof fetch;
  const env = (k: string) => ({ TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 'tw', TWILIO_FROM: '+18005550100' } as Record<string, string>)[k]
    ?? s.deps.env(k);
  return { texts, deps: { ...s.deps, fetch: f, env } };
}

async function briefOrder(s: ReturnType<typeof setup>, over: Record<string, unknown> = {}) {
  await seedDraft(s.db);
  await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()));
  const o = s.db.orders[0];
  Object.assign(o, { stage: 'brief', phone: '+15551234567', sms_consent_at: T0.toISOString(), ...over });
  s.emails.length = 0;
  return o;
}
const canceledPi = (id = 'pi_hold_1') => ({ id, object: 'payment_intent', status: 'canceled', cancellation_reason: 'automatic' });

Deno.test('second chance: a lapsed hold at stage brief opens the 3-day window, emails, texts and alerts the owner once', async () => {
  const s = setup();
  const t = withTexts(s);
  const o = await briefOrder(s);
  assertEquals((await deliver(t.deps, event('evt_c1', 'payment_intent.canceled', canceledPi()))).status, 200);
  assertEquals(o.payment_state, 'hold_expired');
  assertEquals(o.second_chance_until, '2026-12-09T10:00:00.000Z');
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'hold_lapsed_notified').length, 1);
  assertEquals(s.emails.length, 1);
  assertEquals(s.emails[0].subject, 'Your card hold ran out');
  assert(s.emails[0].text.includes('Your card hold ran out — confirm your card to keep your order.'));
  assert(s.emails[0].text.includes('Do this by Wed 9 Dec, 5:00 am ET.'));
  const token = tokenFromLink(s.emails[0].text);
  assertEquals(token, await orderToken(TOKEN_SECRET, 'cs_test_1'));
  assert(s.emails[0].text.includes(`Confirm your card: https://ninthwindow.app/#order-${token}`));
  assertEquals(t.texts, [`NinthWindow: your card hold ran out. Confirm your card to keep your order: https://ninthwindow.app/#order-${token}`]);
  const lapsed = s.db.ownerAlerts.filter((a) => a.kind === 'hold_lapsed');
  assertEquals(lapsed.map((a) => [a.dedupe_key, a.title]), [[`hold_lapsed:${o.id}`, `Hold lapsed · #${o.number} · two_weeks`]]);

  // a replay of the event, and a second cancel event for the same intent, send nothing more
  assertEquals((await deliver(t.deps, event('evt_c1', 'payment_intent.canceled', canceledPi()))).status, 200);
  assertEquals((await deliver(t.deps, event('evt_c2', 'payment_intent.canceled', canceledPi()))).status, 200);
  assertEquals([s.emails.length, t.texts.length, s.db.ownerAlerts.filter((a) => a.kind === 'hold_lapsed').length], [1, 1, 1]);
  assertEquals(o.second_chance_until, '2026-12-09T10:00:00.000Z', 'the window is not moved');
});

Deno.test('second chance: a failed email is retried with the event (500), and the text and alert are not repeated', async () => {
  const s = setup();
  const t = withTexts(s);
  await briefOrder(s);
  let fail = 1; // the hold_lapsed email fails once
  const failing = ((url: string, init: RequestInit = {}) => {
    if (url.includes('resend') && fail > 0) {
      fail--;
      return Promise.resolve(new Response('down', { status: 503 }));
    }
    return t.deps.fetch(url, init);
  }) as typeof fetch;
  const deps = { ...t.deps, fetch: failing };
  assertEquals((await deliver(deps, event('evt_c1', 'payment_intent.canceled', canceledPi()))).status, 500);
  assertEquals([s.emails.length, t.texts.length], [0, 1]);
  assertEquals((await deliver(deps, event('evt_c1', 'payment_intent.canceled', canceledPi()))).status, 200);
  assertEquals([s.emails.length, t.texts.length], [1, 1]);
  assertEquals(s.emails[0].subject, 'Your card hold ran out');
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'hold_lapsed').length, 1);
});

Deno.test('second chance: a hold lapsing before the brief (stage submitted) opens nothing; the owner is alerted', async () => {
  const s = setup();
  const o = await briefOrder(s, { stage: 'submitted' });
  assertEquals((await deliver(s.deps, event('evt_c1', 'payment_intent.canceled', canceledPi()))).status, 200);
  assertEquals([o.stage, o.payment_state, o.second_chance_until ?? null], ['submitted', 'hold_expired', null]);
  assertEquals(s.emails.length, 0);
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'hold_lapsed').map((a) => a.dedupe_key), [`hold_lapsed:${o.id}`]);
});

Deno.test('second chance: a second hold that also runs out (R16) opens no new chance and tells nobody', async () => {
  const s = setup();
  const t = withTexts(s);
  const o = await briefOrder(s, {
    payment_state: 'hold_failed', hold_intent: 'pi_rehold_1', second_chance_until: '2026-12-07T10:00:00.000Z', second_chance_used: true,
  });
  assertEquals((await deliver(t.deps, event('evt_c1', 'payment_intent.canceled', canceledPi('pi_rehold_1')))).status, 200);
  assertEquals([o.stage, o.payment_state, o.second_chance_until], ['brief', 'hold_expired', '2026-12-07T10:00:00.000Z']);
  assertEquals([s.emails.length, t.texts.length, s.db.ownerAlerts.filter((a) => a.kind === 'hold_lapsed').length], [0, 0, 0]);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'hold_lapsed_notified').length, 0);
});

Deno.test('second chance: the confirmed new hold becomes held with its own end, and the hold alerts are dismissed', async () => {
  const s = setup();
  const o = await briefOrder(s, {
    payment_state: 'hold_failed', hold_intent: 'pi_rehold_1', second_chance_until: '2026-12-08T10:00:00.000Z', second_chance_used: true,
  });
  s.db.ownerAlerts.length = 0;
  for (const [id, kind] of [[1, 'hold_lapsed'], [2, 'hold_ending'], [3, 'stuck']] as const) {
    s.db.ownerAlerts.push({ id, order_id: o.id, kind, dedupe_key: `k${id}`, priority: 1, title: 't', created_at: T0.toISOString(),
      sent_at: null, send_attempts: 0, dismissed_at: null });
  }
  const pi = { id: 'pi_rehold_1', object: 'payment_intent', status: 'requires_capture' };
  assertEquals((await deliver(s.deps, event('evt_a1', 'payment_intent.amount_capturable_updated', pi))).status, 200);
  assertEquals([o.stage, o.payment_state, o.hold_expires_at], ['brief', 'held', new Date(CAPTURE_BEFORE * 1000).toISOString()]);
  assertEquals(s.db.ownerAlerts.map((a) => !!a.dismissed_at), [true, true, false]);
});

Deno.test('checkout.session.completed: livemode false marks a test order; livemode true or missing stays live', async () => {
  for (const [livemode, test] of [[false, true], [true, false], [undefined, false]] as const) {
    const s = setup();
    await seedDraft(s.db);
    const ev = { ...event('evt_lm', 'checkout.session.completed', session()), ...(livemode === undefined ? {} : { livemode }) };
    assertEquals((await captureLogs(async () => void assertEquals((await deliver(s.deps, ev)).status, 200))), '');
    assertEquals(s.db.orders.length, 1);
    assertEquals(s.db.orders[0].test ?? false, test, `livemode ${livemode}`);
    assertEquals(s.db.orderEvents.filter((e) => e.kind === 'test_order').length, test ? 1 : 0);
  }
});

Deno.test('checkout.session.completed: a retried test-mode event after a crash still marks the order', async () => {
  const s = setup();
  await seedDraft(s.db);
  // the first delivery created the order but died before marking it (outcome 'existing' on the retry)
  const mark = s.db.markTestOrder;
  s.db.markTestOrder = () => Promise.reject(new Error('db_error'));
  const ev = { ...event('evt_lm2', 'checkout.session.completed', session()), livemode: false };
  await captureLogs(async () => assertEquals((await deliver(s.deps, ev)).status, 500));
  assertEquals(s.db.orders[0].test ?? false, false);
  s.db.markTestOrder = mark;
  await captureLogs(async () => assertEquals((await deliver(s.deps, ev)).status, 200));
  assertEquals(s.db.orders[0].test, true);
});

Deno.test('a preview order: amount_total = fee + preview creates an order with add_preview; the hold stays total - fee', async () => {
  const s = setup();
  await seedDraft(s.db);
  assertEquals((await deliver(s.deps, event('evt_1', 'checkout.session.completed', session({ amount_total: 3500 }, { preview: '2000' })))).status, 200);
  assertEquals(s.db.orders.length, 1);
  const o = s.db.orders[0];
  assertEquals([o.add_preview, o.fee_cents, o.hold_cents, o.total_cents], [true, 1500, 8400, 9900]);
  assertEquals(s.holdPosts()[0].body.get('amount'), '8400');
  assert(s.emails.some((e) => e.text.includes('Clickable preview')));
});

Deno.test('no preview in metadata (older sessions) or preview 0: amount_total = fee, add_preview false', async () => {
  for (const meta of [{}, { preview: '0' }] as Record<string, string>[]) {
    const s = setup();
    await seedDraft(s.db);
    await deliver(s.deps, event('evt_1', 'checkout.session.completed', session({}, meta)));
    assertEquals(s.db.orders[0].add_preview, false);
  }
});

Deno.test('the same Checkout event delivered twice queues one draft and kicks it once', async () => {
  const s = setup();
  await seedDraft(s.db);
  assertEquals((await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()))).status, 200);
  assertEquals((await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()))).status, 200);
  assertEquals((await deliver(s.deps, event('evt_2', 'checkout.session.completed', session()))).status, 200);
  assertEquals(s.db.briefDrafts.length, 1);
  assertEquals(s.kicks.length, 1);
  assertEquals(s.kicks[0].url, 'https://proj.supabase.co/functions/v1/brief-draft');
  assertEquals(s.kicks[0].secret, 'cron-secret-'.padEnd(40, 'c'));
  assertEquals(s.kicks[0].body, { draftId: s.db.briefDrafts[0].id });
  assertEquals(s.db.briefDrafts[0].owner_note, null);
});

Deno.test('a kick that fails still answers 200 and marks the event done; logs carry a reason code only', async () => {
  const s = setup({ kickFails: true });
  await seedDraft(s.db);
  let status = 0;
  const logs = await captureLogs(async () => void (status = (await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()))).status));
  assertEquals(status, 200);
  assert(s.db.stripeEvents.get('evt_1')?.processed_at);
  assertEquals(s.db.briefDrafts.length, 1);
  assert(logs.includes('draft_kick_failed'));
  assert(!logs.includes('cron-secret-') && !logs.includes('down'), 'no secret or error text in logs');
});

Deno.test('a kick is made after the uploads are moved', async () => {
  const s = setup();
  await seedDraft(s.db);
  await deliver(s.deps, event('evt_1', 'checkout.session.completed', session()));
  assert(s.db.orderEvents.findIndex((e) => e.kind === 'uploads_moved') < s.db.orderEvents.findIndex((e) => e.kind === 'draft_queued'));
});

// ---------- Plan 4a Task 8: the Path 2 halves (metadata.kind path2_half) ----------

// the worked example: $269 total, $135 first half, $134 second half
const P2_QUOTE = {
  claudeCents: 1500, hostingCents: 0, hours: 6, rateCents: 4000, marginPct: 15, creditCents: 2400, laborCents: 24000,
  subtotalCents: 25500, marginCents: 3825, totalCents: 26900, halfCents: 13500, pastLine: false, kind: 'full' as const, items: ['Sign-in'],
};
async function path2Order(s: ReturnType<typeof setup>, state: string) {
  const o = await briefOrder(s, { plan: 'basic', stage: 'full_build', payment_state: 'released' });
  await s.db.offerPath2(o.id, 1, P2_QUOTE, '2026-12-19');
  s.db.path2Jobs.find((j) => j.order_id === o.id)!.state = state;
  return o;
}
const half = (orderId: string, which: 'first' | 'second', amount: number, id = `cs_${which}_1`) => ({
  id, object: 'checkout.session', mode: 'payment', payment_status: 'paid', currency: 'usd', amount_total: amount,
  customer: 'cus_1', payment_intent: `pi_${which}_1`, metadata: { kind: 'path2_half', half: which, orderId },
});

Deno.test('path2 first half paid: first_paid_at, in_progress, alert "First half paid: #n"; a replay changes nothing', async () => {
  const s = setup();
  const o = await path2Order(s, 'awaiting_first');
  const res = await deliver(s.deps, event('evt_p1', 'checkout.session.completed', half(o.id, 'first', 13500)));
  assertEquals(res.status, 200);
  const j = s.db.path2Jobs.find((x) => x.order_id === o.id)!;
  assertEquals(j.state, 'in_progress');
  assert(j.first_paid_at, 'first_paid_at set');
  assertEquals(j.second_paid_at, null);
  assertEquals(o.stage, 'full_build');
  const alerts = s.db.ownerAlerts.filter((a) => a.kind === 'path2_paid');
  assertEquals(alerts.map((a) => a.title), [`First half paid: #${o.number}`]);
  assertEquals(s.db.orders.length, 1, 'no order created from a half payment');
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'checkout_rejected').length, 0);
  // the same session again (a retried event): nothing more
  assertEquals((await deliver(s.deps, event('evt_p1b', 'checkout.session.completed', half(o.id, 'first', 13500)))).status, 200);
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'path2_paid').length, 1);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'path2_first_paid').length, 1);
});

Deno.test('path2 second half paid: second_paid_at, finishing (stage stays full_build), alert "Second half paid: #n — finish the build"', async () => {
  const s = setup();
  const o = await path2Order(s, 'awaiting_second');
  s.db.path2Jobs.find((j) => j.order_id === o.id)!.first_paid_at = '2026-12-01T10:00:00.000Z';
  assertEquals((await deliver(s.deps, event('evt_p2', 'checkout.session.completed', half(o.id, 'second', 13400)))).status, 200);
  const j = s.db.path2Jobs.find((x) => x.order_id === o.id)!;
  assertEquals(j.state, 'finishing');
  assert(j.second_paid_at);
  assertEquals(o.stage, 'full_build');
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'path2_paid').map((a) => a.title),
    [`Second half paid: #${o.number} — finish the build`]);
});

Deno.test('path2 second half paid after the client stopped at halfway: nothing changes, refund_needed for the owner', async () => {
  const s = setup();
  const o = await path2Order(s, 'stopped');
  o.stage = 'complete';
  assertEquals((await deliver(s.deps, event('evt_p2s', 'checkout.session.completed', half(o.id, 'second', 13400, 'cs_late')))).status, 200);
  const j = s.db.path2Jobs.find((x) => x.order_id === o.id)!;
  assertEquals([j.state, j.second_paid_at, o.stage], ['stopped', null, 'complete']);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'path2_paid_unexpected').length, 1);
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'refund_needed').length, 1);
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'path2_paid').length, 0);
});

Deno.test('path2 half with the wrong amount: path2_amount_mismatch, no state change, the owner is told', async () => {
  const s = setup();
  const o = await path2Order(s, 'awaiting_first');
  assertEquals((await deliver(s.deps, event('evt_p3', 'checkout.session.completed', half(o.id, 'first', 13400)))).status, 200);
  const j = s.db.path2Jobs.find((x) => x.order_id === o.id)!;
  assertEquals([j.state, j.first_paid_at], ['awaiting_first', null]);
  const ev = s.db.orderEvents.filter((e) => e.kind === 'path2_amount_mismatch');
  assertEquals(ev.length, 1);
  assertEquals(ev[0]!.detail.amount, 13400);
  assertEquals(ev[0]!.detail.due, 13500);
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'path2_paid').length, 0);
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'refund_needed').length, 1);
});

Deno.test('path2 half paid for a cancelled job: no state change, path2_paid_unexpected, refund_needed', async () => {
  const s = setup();
  const o = await path2Order(s, 'cancelled');
  assertEquals((await deliver(s.deps, event('evt_p4', 'checkout.session.completed', half(o.id, 'first', 13500)))).status, 200);
  assertEquals(s.db.path2Jobs.find((x) => x.order_id === o.id)!.state, 'cancelled');
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'path2_paid_unexpected').length, 1);
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'refund_needed').length, 1);
});

Deno.test('path2 half paid on an order with no job: checkout_rejected and refund_needed for the owner', async () => {
  const s = setup();
  const o = await briefOrder(s, { plan: 'basic', stage: 'brief', payment_state: 'held' });
  assertEquals((await deliver(s.deps, event('evt_p7', 'checkout.session.completed', half(o.id, 'first', 13500, 'cs_nojob')))).status, 200);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'checkout_rejected').map((e) => e.detail.reason), ['path2_no_job']);
  const alerts = s.db.ownerAlerts.filter((a) => a.kind === 'refund_needed');
  assertEquals(alerts.map((a) => [a.order_id, a.dedupe_key]), [[o.id, 'path2_check:cs_nojob']]);
  assert(alerts[0]!.title.includes(`#${o.number}`), alerts[0]!.title);
  // a retried event rings once
  await deliver(s.deps, event('evt_p7b', 'checkout.session.completed', half(o.id, 'first', 13500, 'cs_nojob')));
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'refund_needed').length, 1);
});

Deno.test('path2 half paid naming an order that does not exist: refund_needed with no order', async () => {
  const s = setup();
  const missing = crypto.randomUUID();
  await deliver(s.deps, event('evt_p8', 'checkout.session.completed', half(missing, 'second', 13400, 'cs_noorder')));
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'refund_needed').map((a) => [a.order_id, a.dedupe_key]),
    [[null, 'path2_check:cs_noorder']]);
});

Deno.test('path2 half not paid: checkout_rejected only, no refund_needed', async () => {
  const s = setup();
  const o = await path2Order(s, 'awaiting_first');
  await deliver(s.deps, event('evt_p9', 'checkout.session.completed', { ...half(o.id, 'first', 13500), payment_status: 'unpaid' }));
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'refund_needed').length, 0);
});

Deno.test('path2 half: a malformed session (not paid, no order id) is rejected for the owner, nothing changes', async () => {
  const s = setup();
  const o = await path2Order(s, 'awaiting_first');
  await deliver(s.deps, event('evt_p5', 'checkout.session.completed', { ...half(o.id, 'first', 13500), payment_status: 'unpaid' }));
  await deliver(s.deps, event('evt_p6', 'checkout.session.completed', { ...half('nope', 'first', 13500) }));
  assertEquals(s.db.path2Jobs.find((x) => x.order_id === o.id)!.state, 'awaiting_first');
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'checkout_rejected').map((e) => e.detail.reason), ['path2_not_paid', 'path2_order']);
  assertEquals(s.db.orders.length, 1);
});

// ---------- 0043: the robot's head start once the first half is paid ----------

/** setup's deps with the studio configured; GitHub answers `gh` (204: dispatched). */
function withStudio(s: ReturnType<typeof setup>, gh = 204) {
  const dispatches: string[] = [];
  const f = ((url: string, init?: RequestInit) => {
    if (url.startsWith('https://api.github.com/')) {
      dispatches.push(url);
      return Promise.resolve(new Response(null, { status: gh }));
    }
    return s.deps.fetch(url, init);
  }) as typeof fetch;
  const env = (k: string) => ({ STUDIO_REPO: 'acme/studio', STUDIO_GITHUB_TOKEN: 'ghp_x' } as Record<string, string>)[k] ?? s.deps.env(k);
  return { deps: { ...s.deps, fetch: f, env }, dispatches };
}

Deno.test('path2 first half paid starts the robot\'s head start (by auto, stage stays full_build); a replay starts no second', async () => {
  const s = setup();
  const o = await path2Order(s, 'awaiting_first');
  o.build_plan = '## Screens';
  const w = withStudio(s);
  assertEquals((await deliver(w.deps, event('evt_h1', 'checkout.session.completed', half(o.id, 'first', 13500)))).status, 200);
  const builds = s.db.builds.filter((b) => b.order_id === o.id);
  assertEquals(builds.map((b) => [b.kind, b.from_stage, b.started_by, b.status]), [['build', 'full_build', 'auto', 'starting']]);
  assertEquals(w.dispatches, ['https://api.github.com/repos/acme/studio/actions/workflows/build.yml/dispatches']);
  assertEquals(o.stage, 'full_build');
  // the same event again, and a new event for the same half: no second head start
  await deliver(w.deps, event('evt_h1b', 'checkout.session.completed', half(o.id, 'first', 13500)));
  assertEquals(s.db.builds.filter((b) => b.order_id === o.id).length, 1);
  assertEquals(w.dispatches.length, 1);
});

Deno.test('path2 head start refused (no build plan) or not dispatched: the payment still lands, 200; a refused dispatch rings build_failed', async () => {
  const s = setup();
  const o = await path2Order(s, 'awaiting_first');
  o.build_plan = null;
  const w = withStudio(s);
  const logs = await captureLogs(async () => {
    assertEquals((await deliver(w.deps, event('evt_h2', 'checkout.session.completed', half(o.id, 'first', 13500)))).status, 200);
  });
  assert(logs.includes('head_start_skipped no_plan'), logs);
  assertEquals(s.db.path2Jobs.find((j) => j.order_id === o.id)!.state, 'in_progress');
  assertEquals(s.db.builds.length, 0);

  const s2 = setup();
  const o2 = await path2Order(s2, 'awaiting_first');
  o2.build_plan = '## Screens';
  const w2 = withStudio(s2, 500);
  assertEquals((await deliver(w2.deps, event('evt_h3', 'checkout.session.completed', half(o2.id, 'first', 13500)))).status, 200);
  assertEquals(s2.db.path2Jobs.find((j) => j.order_id === o2.id)!.state, 'in_progress');
  assertEquals(s2.db.builds.map((b) => [b.status, b.summary]), [['failed', 'dispatch_failed']]);
  assertEquals(o2.stage, 'full_build');
  assertEquals(s2.db.ownerAlerts.filter((a) => a.kind === 'build_failed').map((a) => a.title), [`Full build head start failed: #${o2.number}`]);
});

Deno.test('path2 second half paid starts no head start', async () => {
  const s = setup();
  const o = await path2Order(s, 'awaiting_second');
  o.build_plan = '## Screens';
  s.db.path2Jobs.find((j) => j.order_id === o.id)!.first_paid_at = '2026-12-01T10:00:00.000Z';
  const w = withStudio(s);
  await deliver(w.deps, event('evt_h4', 'checkout.session.completed', half(o.id, 'second', 13400)));
  assertEquals([s.db.builds.length, w.dispatches.length], [0, 0]);
});
