import { assertEquals } from 'jsr:@std/assert@1';
import { ownerReq, seedOrder, setupOwner } from '../_shared/orderTestKit.ts';
import { makeHandler } from './index.ts';

const STRIPE = (status: number, body: unknown) => (url: string) => url.startsWith('https://api.stripe.com/v1/') ? Response.json(body, { status }) : undefined;
const kinds = (s: ReturnType<typeof setupOwner>) => s.db.orderEvents.map((e) => e.kind).filter((k) => !k.startsWith('owner_alert'));
const stripeCalls = (s: ReturnType<typeof setupOwner>) => s.calls.filter((c) => c.url.startsWith('https://api.stripe.com/'));

Deno.test('owner-close: 401 without a session, 403 for another account; nothing changes', async () => {
  for (const [user, status] of [[null, 401], ['someone-else', 403]] as const) {
    const s = setupOwner({ user });
    const o = await seedOrder(s.db);
    assertEquals((await makeHandler(s.deps)(ownerReq({ orderId: o.id }))).status, status);
    assertEquals([o.stage, o.payment_state, s.db.orderEvents.length, stripeCalls(s).length], ['brief', 'held', 0, 0]);
  }
});

Deno.test('owner-close: claims (order_closed_by_owner) before cancelling, releases like decline, dismisses the order\'s alerts', async () => {
  let atCancel: unknown[] = [];
  const s = setupOwner({ other: (url, init) => {
    if (url.endsWith('/payment_intents/pi_hold_1/cancel')) {
      atCancel = [o.stage, o.payment_state, (init!.headers as Record<string, string>)['idempotency-key']];
      return Response.json({ id: 'pi_hold_1', status: 'canceled' });
    }
  } });
  const o = await seedOrder(s.db);
  s.db.ownerAlerts.push({ id: 1, order_id: o.id, kind: 'hold_ending', dedupe_key: 'a', priority: 1, title: 't', created_at: '2026-12-06T00:00:00Z',
    sent_at: null, send_attempts: 0, dismissed_at: null });
  s.db.ownerAlerts.push({ id: 2, order_id: o.id, kind: 'stuck', dedupe_key: 'b', priority: 2, title: 't', created_at: '2026-12-06T00:00:00Z',
    sent_at: null, send_attempts: 0, dismissed_at: null });
  const res = await makeHandler(s.deps)(ownerReq({ orderId: o.id }));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { stage: 'declined', paymentState: 'released' });
  assertEquals(atCancel[0], 'declined');
  assertEquals(atCancel[1], 'releasing');
  assertEquals(atCancel[2], 'cancel-pi_hold_1-1');
  assertEquals([o.stage, o.payment_state], ['declined', 'released']);
  assertEquals(kinds(s), ['order_closed_by_owner', 'hold_released']);
  assertEquals(s.db.ownerAlerts.map((a) => !!a.dismissed_at), [true, false], 'closed alerts dismissed; a stuck alert stays');
});

Deno.test('owner-close: a submitted order is refused (409 wrong_stage), untouched, no Stripe call', async () => {
  const s = setupOwner({ other: STRIPE(200, { id: 'pi_hold_1', status: 'canceled' }) });
  const o = await seedOrder(s.db, { stage: 'submitted' });
  const res = await makeHandler(s.deps)(ownerReq({ orderId: o.id }));
  assertEquals([res.status, await res.json()], [409, { error: 'wrong_stage' }]);
  assertEquals([o.stage, o.payment_state, s.db.orderEvents.length, stripeCalls(s).length], ['submitted', 'held', 0, 0]);
});

Deno.test('owner-close: a failed cancel keeps the close (200, releasing) and tells the owner; a repeat retries', async () => {
  let fail = true;
  const s = setupOwner({ other: (url) => {
    if (!url.startsWith('https://api.stripe.com/v1/')) return undefined;
    if (url.endsWith('/cancel')) return fail ? Response.json({ error: { type: 'api_error' } }, { status: 500 }) : Response.json({ id: 'pi_hold_1', status: 'canceled' });
    return Response.json({ id: 'pi_hold_1', status: 'requires_capture' });
  } });
  const o = await seedOrder(s.db);
  const first = await makeHandler(s.deps)(ownerReq({ orderId: o.id }));
  assertEquals(await first.json(), { stage: 'declined', paymentState: 'releasing' });
  assertEquals(kinds(s), ['order_closed_by_owner', 'release_failed']);
  fail = false;
  assertEquals(await (await makeHandler(s.deps)(ownerReq({ orderId: o.id }))).json(), { stage: 'declined', paymentState: 'released' });
  assertEquals(kinds(s), ['order_closed_by_owner', 'release_failed', 'release_retry', 'hold_released']);
});

Deno.test('owner-close: nothing to cancel makes no Stripe call (expired hold)', async () => {
  const s = setupOwner();
  const o = await seedOrder(s.db, { payment_state: 'hold_expired' });
  assertEquals(await (await makeHandler(s.deps)(ownerReq({ orderId: o.id }))).json(), { stage: 'declined', paymentState: 'hold_expired' });
  assertEquals(stripeCalls(s).length, 0);
});

Deno.test('owner-close: approved, capturing and already released orders are 409 and untouched; unknown 404; bad body 400', async () => {
  const s = setupOwner();
  const cases = [
    await seedOrder(s.db, { stage: 'approved', payment_state: 'captured' }),
    await seedOrder(s.db, { payment_state: 'capturing' }),
    await seedOrder(s.db, { stage: 'declined', payment_state: 'released' }),
  ];
  const h = makeHandler(s.deps);
  assertEquals(await (await h(ownerReq({ orderId: cases[0].id }))).json(), { error: 'wrong_stage' });
  assertEquals(await (await h(ownerReq({ orderId: cases[1].id }))).json(), { error: 'in_progress' });
  assertEquals((await h(ownerReq({ orderId: cases[2].id }))).status, 409);
  assertEquals(s.db.orderEvents.length, 0);
  assertEquals(stripeCalls(s).length, 0);
  assertEquals((await h(ownerReq({ orderId: crypto.randomUUID() }))).status, 404);
  for (const body of [{}, { orderId: 5 }, { orderId: 'nope' }]) assertEquals((await h(ownerReq(body))).status, 400);
});
