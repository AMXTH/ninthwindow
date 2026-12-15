import { assert, assertEquals } from 'jsr:@std/assert@1';
import { post, seedOrder, setupOrder, T0, TOKEN } from '../_shared/orderTestKit.ts';
import { priceQuote } from '../_shared/quote.ts';
import { orderLink } from '../_shared/orders.ts';
import type { QuoteKind } from '../_shared/offer.ts';
import { makeHandler as full } from './index.ts';

// A quote frozen before the base price (Plan 4a's first formula; no baseCents or baseHours): $15 Claude, 6 hours at
// $40, 15% margin, less the $24 start -> $269 total, $135 first half. It is charged exactly as offered.
const { baseCents: _base, baseHours: _baseHours, ...OLD } = priceQuote({
  claudeCents: 1500, hostingCents: 0, hours: 6, baseCents: 0, baseHours: 0, rateCents: 4000, marginPct: 15, creditCents: 2400,
});
const quote = (kind: QuoteKind = 'full') => ({ ...OLD, kind, items: ['Sign-in, synced across devices'] });

async function offered(over: Parameters<typeof seedOrder>[1] = {}, opts: Parameters<typeof setupOrder>[0] = {}, kind: QuoteKind = 'full') {
  const s = setupOrder(opts);
  const o = await seedOrder(s.db, { plan: 'basic', hold_cents: 2400, ...over });
  await s.db.offerPath2(o.id, 1, quote(kind), '2026-12-19');
  return { s, o };
}
const cancels = (s: ReturnType<typeof setupOrder>) => s.calls.filter((c) => c.path.endsWith('/cancel'));
const call = async (s: ReturnType<typeof setupOrder>) => {
  const res = await full(s.deps)(post({ orderToken: TOKEN }));
  return [res.status, await res.json()] as const;
};

Deno.test('order-full on a held order: hold cancelled, released, one first-half session, awaiting_first, alert full_chosen', async () => {
  const { s, o } = await offered();
  const [status, body] = await call(s);
  assertEquals([status, body], [200, { state: 'awaiting_first', payUrl: 'https://checkout.stripe.com/c/pay/cs_p2_0' }]);
  assertEquals([o.stage, o.payment_state], ['full_build', 'released']);
  assertEquals(cancels(s).length, 1);
  assertEquals(cancels(s)[0]!.path, '/payment_intents/pi_hold_1/cancel');
  assertEquals(s.sessions.length, 1);
  const f = s.sessions[0]!;
  assertEquals(f.get('mode'), 'payment');
  assertEquals(f.get('customer'), 'cus_1');
  assertEquals(f.get('line_items[0][price_data][unit_amount]'), '13500');
  assertEquals(f.get('line_items[0][price_data][currency]'), 'usd');
  assertEquals(f.get('line_items[0][price_data][product_data][name]'), 'The full version: first half');
  assertEquals([f.get('metadata[kind]'), f.get('metadata[half]'), f.get('metadata[orderId]')], ['path2_half', 'first', o.id]);
  assertEquals([f.get('success_url'), f.get('cancel_url')], [orderLink(TOKEN), orderLink(TOKEN)]);
  const key = s.calls.find((c) => c.path === '/checkout/sessions')!.key;
  assert(key?.startsWith('path2-first-'), key);
  assertEquals((await s.db.path2Job(o.id))!.firstSession, 'cs_p2_0');
  const alerts = s.db.ownerAlerts.filter((a) => a.order_id === o.id);
  assertEquals(alerts.map((a) => [a.kind, a.priority]), [['full_chosen', 0]]);
  assert(alerts[0]!.title.startsWith('Full version chosen: #1001'), alerts[0]!.title);
});

Deno.test('order-full with every slot taken: queued with the eta, the hold released, no session', async () => {
  const { s, o } = await offered();
  for (const [i, state] of ['in_progress', 'awaiting_second'].entries()) {
    const other = await seedOrder(s.db, { number: 2000 + i, token_hash: `other-${i}` });
    await s.db.offerPath2(other.id, 9 + i, quote(), '2026-12-20');
    s.db.path2Jobs.at(-1)!.state = state;
  }
  assertEquals(await call(s), [200, { state: 'queued', eta: '2026-12-19' }]);
  assertEquals([o.stage, o.payment_state], ['full_build', 'released']);
  assertEquals([cancels(s).length, s.sessions.length], [1, 0]);
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'full_chosen').length, 1);
});

Deno.test('order-full twice (one after the other, and at once) makes one session and answers the same', async () => {
  const { s } = await offered();
  const first = await call(s);
  const again = await call(s);
  assertEquals(again, first);
  assertEquals([s.sessions.length, cancels(s).length], [1, 1]);
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'full_chosen').length, 1);

  // at once: both send the same Idempotency-Key, and Stripe answers the second 409 idempotency_key_in_use while the
  // first is in flight. Both answer 200; the second without a page yet (the order page's refresh finds it).
  const b = await offered();
  const both = await Promise.all([call(b.s), call(b.s)]);
  assertEquals(both.map(([status, body]) => [status, body.state]), [[200, 'awaiting_first'], [200, 'awaiting_first']]);
  const urls = both.map(([, body]) => body.payUrl).sort();
  assertEquals(urls, ['https://checkout.stripe.com/c/pay/cs_p2_0', null].sort());
  assertEquals(b.s.calls.filter((c) => c.path === '/checkout/sessions').length, 2, 'the second call really met the in-flight key');
  assertEquals(b.s.sessions.length, 1);
  assertEquals((await b.s.db.path2Job(b.o.id))!.firstSession, 'cs_p2_0');
});

Deno.test('order-full: a Checkout session that cannot be made keeps the choice: 200 with payUrl null, never a 500', async () => {
  const { s, o } = await offered({}, { session: () => ({ status: 500, body: { error: { type: 'api_error' } } }) });
  assertEquals(await call(s), [200, { state: 'awaiting_first', payUrl: null }]);
  assertEquals([o.stage, o.payment_state], ['full_build', 'released']);
  assertEquals((await s.db.path2Job(o.id))!.firstSession, null);
  assertEquals(await call(s), [200, { state: 'awaiting_first', payUrl: null }], 'a repeat (the Pay button) too');
});

Deno.test('order-full: Stripe replays a failed key, so the Pay button tries again under a key of the minute', async () => {
  let down = true;
  let n = 0;
  const { s } = await offered({}, {
    session: () => (down ? { status: 500, body: { error: { type: 'api_error' } } }
      : { status: 200, body: { id: `cs_p2_ok${n}`, url: `https://checkout.stripe.com/c/pay/cs_p2_ok${n++}` } }),
  });
  let now = T0;
  s.deps.now = () => now;
  assertEquals(await call(s), [200, { state: 'awaiting_first', payUrl: null }], 'Stripe down: no page');
  const keys = () => s.calls.filter((c) => c.path === '/checkout/sessions').map((c) => c.key);
  const base = keys()[0]!;
  const minute = (t: Date) => `${base}-m${Math.floor(t.getTime() / 60_000)}`;
  assertEquals(keys(), [base, minute(T0)], 'the fixed key, then the key of this minute');
  // Stripe is back, but both keys replay their 500 within the minute
  down = false;
  assertEquals(await call(s), [200, { state: 'awaiting_first', payUrl: null }]);
  // a minute later the new key really asks again: one session made, saved, and shown
  now = new Date(T0.getTime() + 60_000);
  assertEquals(await call(s), [200, { state: 'awaiting_first', payUrl: 'https://checkout.stripe.com/c/pay/cs_p2_ok0' }]);
  assertEquals(keys().at(-1), minute(now));
  assertEquals((await s.db.path2Job(s.db.orders[0]!.id))!.firstSession, 'cs_p2_ok0');
  assertEquals(await call(s), [200, { state: 'awaiting_first', payUrl: 'https://checkout.stripe.com/c/pay/cs_p2_ok0' }], 'then the saved one');
  assertEquals(n, 1, 'one session made');
});

Deno.test('order-full: a failure that clears at once is retried under the minute key in the same call', async () => {
  let fails = 1;
  const { s } = await offered({}, {
    session: () => (fails-- > 0 ? { status: 500, body: { error: { type: 'api_error' } } }
      : { status: 200, body: { id: 'cs_p2_r', url: 'https://checkout.stripe.com/c/pay/cs_p2_r' } }),
  });
  assertEquals(await call(s), [200, { state: 'awaiting_first', payUrl: 'https://checkout.stripe.com/c/pay/cs_p2_r' }]);
});

Deno.test('order-full: a session with no https url answers 200 with payUrl null', async () => {
  const { s } = await offered({}, { session: () => ({ status: 200, body: { id: 'cs_p2_x', url: null } }) });
  assertEquals(await call(s), [200, { state: 'awaiting_first', payUrl: null }]);
});

Deno.test('order-full while the $39 approval is being captured (or captured, or a release is in flight): 409 busy, nothing touched', async () => {
  for (const payment_state of ['capturing', 'captured', 'releasing']) {
    const { s, o } = await offered({ payment_state });
    assertEquals(await call(s), [409, { error: 'busy' }], payment_state);
    assertEquals([s.calls, o.stage, o.payment_state, (await s.db.path2Job(o.id))!.state], [[], 'brief', payment_state, 'offered']);
    assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'full_chosen').length, 0);
  }
});

Deno.test('order-full after the hold expired (day 7+): 200, nothing to release, stage full_build', async () => {
  const { s, o } = await offered({ payment_state: 'hold_expired' });
  const [status, body] = await call(s);
  assertEquals([status, body.state], [200, 'awaiting_first']);
  assertEquals([o.stage, o.payment_state], ['full_build', 'hold_expired']);
  assertEquals(cancels(s), []);
});

Deno.test('order-full with no hold intent marks the order released without calling Stripe to cancel', async () => {
  const { s, o } = await offered({ hold_intent: null, payment_state: 'fee_paid' });
  assertEquals((await call(s))[0], 200);
  assertEquals([o.stage, o.payment_state, cancels(s)], ['full_build', 'released', []]);
});

Deno.test('order-full: a failed cancel keeps the choice (200), leaves releasing, and a repeat finishes the release', async () => {
  let fail = true;
  const { s, o } = await offered({}, {
    cancel: () => (fail ? { status: 500, body: { error: { type: 'api_error' } } } : { status: 200, body: { id: 'pi_hold_1', status: 'canceled' } }),
  });
  assertEquals((await call(s))[0], 200);
  assertEquals([o.stage, o.payment_state], ['full_build', 'releasing']);
  assert(s.db.orderEvents.some((e) => e.kind === 'release_failed'));
  fail = false;
  assertEquals((await call(s))[0], 200);
  assertEquals(o.payment_state, 'released');
  assertEquals(s.sessions.length, 1);
});

Deno.test('order-full: an expired first-half session is replaced by a new one on the next call', async () => {
  const { s, o } = await offered({}, { sessionGet: (id) => ({ status: 200, body: { id, status: 'expired', url: null } }) });
  await call(s);
  const [status, body] = await call(s);
  assertEquals([status, body], [200, { state: 'awaiting_first', payUrl: 'https://checkout.stripe.com/c/pay/cs_p2_1' }]);
  assertEquals(s.sessions.length, 2);
  assertEquals((await s.db.path2Job(o.id))!.firstSession, 'cs_p2_1');
});

Deno.test('order-full: a paid first-half session gives no payUrl (the webhook moves the job on)', async () => {
  const { s } = await offered({}, { sessionGet: (id) => ({ status: 200, body: { id, status: 'complete', url: null } }) });
  await call(s);
  assertEquals(await call(s), [200, { state: 'awaiting_first', payUrl: null }]);
  assertEquals(s.sessions.length, 1);
});

Deno.test('order-full works the same for a recommended quote', async () => {
  const { s, o } = await offered({}, {}, 'recommended');
  assertEquals((await call(s))[1].state, 'awaiting_first');
  assertEquals(s.sessions[0]!.get('line_items[0][price_data][product_data][name]'), 'The recommended version: first half');
  assertEquals(o.stage, 'full_build');
});

Deno.test('order-full: wrong stage or no offer -> 409, nothing touched', async () => {
  const a = await offered({ stage: 'approved', payment_state: 'captured' });
  assertEquals(await call(a.s), [409, { error: 'wrong_stage' }]);
  assertEquals([a.s.calls, a.o.stage, a.o.payment_state], [[], 'approved', 'captured']);
  const b = setupOrder();
  const o = await seedOrder(b.db, { plan: 'basic' });
  assertEquals(await call(b), [409, { error: 'no_offer' }]);
  assertEquals([b.calls, o.stage, o.payment_state], [[], 'brief', 'held']);
  await b.db.offerPath2(o.id, 1, quote(), '2026-12-19');
  await b.db.cancelPath2Offer(o.id);
  assertEquals(await call(b), [409, { error: 'no_offer' }]);
});

Deno.test('order-full on an old-plan order (even with an offered job) -> 409 no_offer: the hold kept, no job chosen', async () => {
  const { s, o } = await offered({ plan: 'two_weeks', hold_cents: 8400 });
  assertEquals(await call(s), [409, { error: 'no_offer' }]);
  assertEquals([s.calls, o.stage, o.payment_state], [[], 'brief', 'held']);
  assertEquals((await s.db.path2Job(o.id))!.state, 'offered');
  assertEquals(await s.db.chooseFull(o.id), 'no_offer', 'the fake choose_full refuses too (as 0036)');
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'full_chosen').length, 0);
});

Deno.test('order-full: a bad token is 404, a bad body 400', async () => {
  const s = setupOrder();
  assertEquals((await full(s.deps)(post({ orderToken: 'nope' }))).status, 404);
  assertEquals((await full(s.deps)(post({}))).status, 400);
});

Deno.test('order-full at awaiting_second: the second half\'s page (an expired one replaced), never the first', async () => {
  let status: 'open' | 'expired' = 'expired';
  const { s, o } = await offered({ stage: 'full_build', payment_state: 'released' },
    { sessionGet: (id) => ({ status: 200, body: { id, status, url: status === 'open' ? `https://checkout.stripe.com/c/pay/${id}` : null } }) });
  Object.assign(s.db.path2Jobs[0]!, { state: 'awaiting_second', first_session: 'cs_paid', second_session: 'cs_old' });
  const [st, body] = await call(s);
  assertEquals([st, body], [200, { state: 'awaiting_second', payUrl: 'https://checkout.stripe.com/c/pay/cs_p2_0' }]);
  assertEquals(s.sessions.length, 1);
  assertEquals(s.sessions[0]!.get('line_items[0][price_data][unit_amount]'), '13400');
  assertEquals(s.sessions[0]!.get('metadata[half]'), 'second');
  assertEquals(s.calls.find((c) => c.path === '/checkout/sessions')!.key, `path2-second-${s.db.path2Jobs[0]!.id}-cs_old`);
  assertEquals((await s.db.path2Job(o.id))!.secondSession, 'cs_p2_0');
  status = 'open';
  assertEquals((await call(s))[1].payUrl, 'https://checkout.stripe.com/c/pay/cs_p2_0');
  assertEquals(s.sessions.length, 1);
});

// ---------- The client's stop (0038): at any point after the start, they get the work as it is; nothing is refunded ----------

/** The client's stop, sent with the state their page showed (`from`; by default the job's state now). */
const stop = async (s: ReturnType<typeof setupOrder>, action: unknown = 'stop', from: unknown = s.db.path2Jobs[0]?.state) => {
  const res = await full(s.deps)(post({ orderToken: TOKEN, action, from }));
  return [res.status, await res.json()] as const;
};
const expires = (s: ReturnType<typeof setupOrder>) => s.calls.filter((c) => c.path.endsWith('/expire')).map((c) => c.path);

Deno.test('order-full stop at awaiting_second: stopped, stage complete, the open second-half page expired, the owner alerted', async () => {
  const { s, o } = await offered({ stage: 'full_build', payment_state: 'released' });
  Object.assign(s.db.path2Jobs[0]!, { state: 'awaiting_second', first_session: 'cs_paid', second_session: 'cs_second' });
  const [status, body] = await stop(s);
  assertEquals([status, body], [200, { state: 'stopped' }]);
  assertEquals([s.db.path2Jobs[0]!.state, o.stage], ['stopped', 'complete']);
  assertEquals(s.calls.filter((c) => c.path.endsWith('/expire')).map((c) => c.path), ['/checkout/sessions/cs_second/expire']);
  assertEquals(s.sessions.length, 0, 'no new page');
  const alerts = s.db.ownerAlerts.filter((a) => a.kind === 'path2_stopped');
  assertEquals(alerts.map((a) => a.title),
    [`Client stopped the build: #${o.number} — send them what's built so far (stopped at the halfway check)`]);
  // a repeat (a double tap from the same page): 200 stopped, nothing more
  assertEquals(await stop(s, 'stop', 'awaiting_second'), [200, { state: 'stopped' }]);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'path2_stopped').length, 1);
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'path2_stopped').length, 1);
  // and paying after stopping: order-full makes no page any more (the order is complete)
  assertEquals((await call(s))[0], 409);
  assertEquals(s.sessions.length, 0);
});

Deno.test('order-full stop mid-build (in_progress): stopped, stage complete, no page to expire, the owner alerted with the state', async () => {
  const { s, o } = await offered({ stage: 'full_build', payment_state: 'released' });
  Object.assign(s.db.path2Jobs[0]!, { state: 'in_progress', first_session: 'cs_paid', first_paid_at: '2026-12-10T10:00:00Z' });
  assertEquals(await stop(s), [200, { state: 'stopped' }]);
  assertEquals([s.db.path2Jobs[0]!.state, s.db.path2Jobs[0]!.stopped_from, o.stage], ['stopped', 'in_progress', 'complete']);
  assertEquals(s.calls.filter((c) => c.path.endsWith('/expire')).length, 0, 'the paid first-half page is not touched');
  assertEquals(s.calls.filter((c) => c.path.includes('/refunds')).length, 0, 'nothing refunded');
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'path2_stopped').map((a) => a.title),
    [`Client stopped the build: #${o.number} — send them what's built so far (stopped mid-build)`]);
});

Deno.test('order-full stop while finishing: stopped; the paid second-half page is not expired; nothing refunded', async () => {
  const { s, o } = await offered({ stage: 'full_build', payment_state: 'released' });
  Object.assign(s.db.path2Jobs[0]!, { state: 'finishing', first_session: 'cs_paid', second_session: 'cs_second_paid',
    first_paid_at: '2026-12-10T10:00:00Z', second_paid_at: '2026-12-12T10:00:00Z' });
  assertEquals(await stop(s), [200, { state: 'stopped' }]);
  assertEquals([s.db.path2Jobs[0]!.state, s.db.path2Jobs[0]!.stopped_from, o.stage], ['stopped', 'finishing', 'complete']);
  assertEquals(s.calls.filter((c) => c.path.endsWith('/expire')).length, 0);
  assertEquals(s.calls.filter((c) => c.path.includes('/refunds')).length, 0);
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'path2_stopped').map((a) => a.title),
    [`Client stopped the build: #${o.number} — send them what's built so far (stopped while finishing)`]);
});

Deno.test('order-full stop before the start or once ended: 409 wrong_state, nothing touched', async () => {
  for (const state of ['awaiting_first', 'queued', 'complete']) {
    const { s, o } = await offered({ stage: 'full_build', payment_state: 'released' });
    s.db.path2Jobs[0]!.state = state;
    assertEquals(await stop(s), [409, { error: 'wrong_state' }], state);
    assertEquals(expires(s), [], state);
    assertEquals([s.db.path2Jobs[0]!.state, o.stage], [state, 'full_build']);
    assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'path2_stopped').length, 0);
  }
  const s = setupOrder();
  await seedOrder(s.db, { plan: 'basic' });
  assertEquals(await stop(s, 'stop', 'in_progress'), [409, { error: 'no_job' }]);
});

Deno.test('order-full stop: an unknown action is 400, a bad token 404', async () => {
  const { s } = await offered({ stage: 'full_build', payment_state: 'released' });
  s.db.path2Jobs[0]!.state = 'awaiting_second';
  assertEquals(await stop(s, 'finish'), [400, { error: 'bad_request' }]);
  assertEquals(s.db.path2Jobs[0]!.state, 'awaiting_second');
  assertEquals((await full(s.deps)(post({ orderToken: 'nope', action: 'stop', from: 'awaiting_second' }))).status, 404);
});

Deno.test('order-full stop without the state the page showed: 400 bad_request, nothing touched', async () => {
  const { s } = await offered({ stage: 'full_build', payment_state: 'released' });
  s.db.path2Jobs[0]!.state = 'in_progress';
  for (const from of [undefined, null, 7, '']) {
    const res = await full(s.deps)(post({ orderToken: TOKEN, action: 'stop', from }));
    assertEquals([res.status, await res.json()], [400, { error: 'bad_request' }], String(from));
  }
  assertEquals(s.db.path2Jobs[0]!.state, 'in_progress');
});

Deno.test('order-full stop: the pay-vs-stop race; the second half paid just before a stop sent from the halfway check is 409 changed', async () => {
  const { s, o } = await offered({ stage: 'full_build', payment_state: 'released' });
  Object.assign(s.db.path2Jobs[0]!, { state: 'finishing', first_session: 'cs_paid', second_session: 'cs_second',
    second_paid_at: '2026-12-12T10:00:00Z' });
  assertEquals(await stop(s, 'stop', 'awaiting_second'), [409, { error: 'changed' }]);
  assertEquals([s.db.path2Jobs[0]!.state, o.stage], ['finishing', 'full_build']);
  assertEquals(expires(s), []);
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'path2_stopped').length, 0);
  // and the other way: the page showed in progress, the halfway check was sent meanwhile
  s.db.path2Jobs[0]!.state = 'awaiting_second';
  s.db.path2Jobs[0]!.second_paid_at = null;
  assertEquals(await stop(s, 'stop', 'in_progress'), [409, { error: 'changed' }]);
  assertEquals(s.db.path2Jobs[0]!.state, 'awaiting_second');
});

for (const [label, reply] of [
  ['complete', { status: 'complete', payment_status: 'paid' }],
  ['paid (async payment settled, not marked complete yet)', { status: 'open', payment_status: 'paid' }],
] as const) {
  Deno.test(`order-full stop at awaiting_second while the second-half page is ${label} (the webhook not in yet): 409 changed`, async () => {
    const s = setupOrder({ sessionGet: (id) => ({ status: 200, body: { id, url: null, ...reply } }) });
    const o = await seedOrder(s.db, { plan: 'basic', hold_cents: 2400, stage: 'full_build', payment_state: 'released' });
    await s.db.offerPath2(o.id, 1, quote(), '2026-12-19');
    Object.assign(s.db.path2Jobs[0]!, { state: 'awaiting_second', first_session: 'cs_paid', second_session: 'cs_second' });
    assertEquals(await stop(s, 'stop', 'awaiting_second'), [409, { error: 'changed' }]);
    assert(s.calls.some((c) => c.method === 'GET' && c.path === '/checkout/sessions/cs_second'));
    assertEquals([s.db.path2Jobs[0]!.state, o.stage], ['awaiting_second', 'full_build']);
    assertEquals(expires(s), []);
    assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'path2_stopped').length, 0);
  });
}

Deno.test('order-full stop at awaiting_second: the second-half page cannot be read just now: the stop goes ahead (a late payment rings refund_needed)', async () => {
  const s = setupOrder({ sessionGet: () => ({ status: 500, body: { error: { type: 'api_error' } } }) });
  const o = await seedOrder(s.db, { plan: 'basic', hold_cents: 2400, stage: 'full_build', payment_state: 'released' });
  await s.db.offerPath2(o.id, 1, quote(), '2026-12-19');
  Object.assign(s.db.path2Jobs[0]!, { state: 'awaiting_second', first_session: 'cs_paid', second_session: 'cs_second' });
  assertEquals(await stop(s, 'stop', 'awaiting_second'), [200, { state: 'stopped' }]);
  assertEquals(expires(s), ['/checkout/sessions/cs_second/expire']);
});

Deno.test('order-full stop: a failed expire is tried once more; still failing, the owner alert says the pay link may still be open', async () => {
  for (const [fails, title] of [
    [1, "send them what's built so far (stopped at the halfway check)"],
    [2, "send them what's built so far (stopped at the halfway check) — pay link may still be open"],
  ] as const) {
    let n = 0;
    const s = setupOrder({ expire: (id) => (n++ < fails ? { status: 500, body: { error: { type: 'api_error' } } } : { status: 200, body: { id, status: 'expired' } }) });
    const o = await seedOrder(s.db, { plan: 'basic', hold_cents: 2400, stage: 'full_build', payment_state: 'released' });
    await s.db.offerPath2(o.id, 1, quote(), '2026-12-19');
    Object.assign(s.db.path2Jobs[0]!, { state: 'awaiting_second', first_session: 'cs_paid', second_session: 'cs_second' });
    assertEquals(await stop(s, 'stop', 'awaiting_second'), [200, { state: 'stopped' }]);
    assertEquals(expires(s), ['/checkout/sessions/cs_second/expire', '/checkout/sessions/cs_second/expire'], String(fails));
    assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'path2_stopped').map((a) => a.title), [`Client stopped the build: #${o.number} — ${title}`]);
  }
});

Deno.test('order-full stop: a second-half page made while the stop ran is the one expired, and none is saved after it', async () => {
  const { s } = await offered({ stage: 'full_build', payment_state: 'released' });
  Object.assign(s.db.path2Jobs[0]!, { state: 'awaiting_second', second_session: 'cs_old' });
  const racing = Object.create(s.deps.db);
  racing.path2Stop = (id: string, from: string) => {
    s.db.path2Jobs[0]!.second_session = 'cs_new';
    return s.deps.db.path2Stop(id, from);
  };
  const res = await full({ ...s.deps, db: racing })(post({ orderToken: TOKEN, action: 'stop', from: 'awaiting_second' }));
  assertEquals(res.status, 200);
  assertEquals(s.calls.filter((c) => c.path.endsWith('/expire')).map((c) => c.path), ['/checkout/sessions/cs_new/expire']);
  assertEquals(await s.db.setPath2Session(s.db.path2Jobs[0]!.order_id, 'second', 'cs_after', 'cs_new'), false);
});
