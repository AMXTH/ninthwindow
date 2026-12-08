import { assert, assertEquals } from 'jsr:@std/assert@1';
import { post, seedOrder, setupOrder, TOKEN } from '../_shared/orderTestKit.ts';
import { makeHandler as decline } from './index.ts';

const cancels = (s: ReturnType<typeof setupOrder>) => s.calls.filter((c) => c.path.endsWith('/cancel'));
const kinds = (s: ReturnType<typeof setupOrder>) => s.db.orderEvents.map((e) => e.kind).filter((k) => !k.startsWith('owner_alert'));

Deno.test('decline claims declined/releasing BEFORE cancelling the hold (Idempotency-Key cancel-<intent>-<attempt>), then released', async () => {
  let atCancel: unknown[] = [];
  const s = setupOrder({
    cancel: () => {
      atCancel = [o.stage, o.payment_state];
      return { status: 200, body: { id: 'pi_hold_1', status: 'canceled' } };
    },
  });
  const o = await seedOrder(s.db);
  const res = await decline(s.deps)(post({ orderToken: TOKEN }));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { stage: 'declined', paymentState: 'released' });
  assertEquals(atCancel, ['declined', 'releasing'], 'the cancel webhook can no longer mark hold_expired');
  assertEquals(cancels(s), [{ method: 'POST', path: '/payment_intents/pi_hold_1/cancel', key: 'cancel-pi_hold_1-1' }]);
  assertEquals([o.stage, o.payment_state], ['declined', 'released']);
  assertEquals(kinds(s), ['order_declined', 'hold_released']);
});

Deno.test('decline is only allowed from stage brief (409 otherwise, no Stripe call)', async () => {
  for (const over of [{ stage: 'submitted' }, { stage: 'approved', payment_state: 'captured' }, { stage: 'declined', payment_state: 'released' }]) {
    const s = setupOrder();
    const o = await seedOrder(s.db, over);
    const res = await decline(s.deps)(post({ orderToken: TOKEN }));
    assertEquals([res.status, await res.json()], [409, { error: 'wrong_stage' }], JSON.stringify(over));
    assertEquals([s.calls, o.stage], [[], over.stage]);
  }
});

Deno.test('decline while an approval is capturing gives 409 and changes nothing', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db, { payment_state: 'capturing' });
  assertEquals((await decline(s.deps)(post({ orderToken: TOKEN }))).status, 409);
  assertEquals([s.calls, o.stage, o.payment_state], [[], 'brief', 'capturing']);
});

Deno.test('a cancel that fails because the hold is already cancelled (expired) still counts as released', async () => {
  const s = setupOrder({
    cancel: () => ({ status: 400, body: { error: { type: 'invalid_request_error', code: 'payment_intent_unexpected_state',
      payment_intent: { id: 'pi_hold_1', status: 'canceled' } } } }),
  });
  const o = await seedOrder(s.db);
  assertEquals((await decline(s.deps)(post({ orderToken: TOKEN }))).status, 200);
  assertEquals([o.stage, o.payment_state], ['declined', 'released']);
});

Deno.test('any other cancel failure keeps the decline (200), leaves releasing and tells the owner (release_failed)', async () => {
  for (const reply of [{ status: 500, body: { error: { type: 'api_error' } } }, { status: 400, body: { error: { code: 'weird' } } }]) {
    const s = setupOrder({ cancel: () => reply, retrieve: () => ({ status: 200, body: { id: 'pi_hold_1', status: 'requires_capture' } }) });
    const o = await seedOrder(s.db);
    const res = await decline(s.deps)(post({ orderToken: TOKEN }));
    assertEquals([res.status, await res.json()], [200, { stage: 'declined', paymentState: 'releasing' }]);
    assertEquals([o.stage, o.payment_state], ['declined', 'releasing']);
    assertEquals(kinds(s), ['order_declined', 'release_failed']);
  }
});

Deno.test('a hold already captured when the cancel runs keeps the decline and alerts the owner (release_failed_captured)', async () => {
  const s = setupOrder({
    cancel: () => ({ status: 400, body: { error: { type: 'invalid_request_error', code: 'payment_intent_unexpected_state',
      payment_intent: { id: 'pi_hold_1', status: 'succeeded' } } } }),
  });
  const o = await seedOrder(s.db);
  const res = await decline(s.deps)(post({ orderToken: TOKEN }));
  assertEquals([res.status, await res.json()], [200, { stage: 'declined', paymentState: 'releasing' }]);
  assertEquals([o.stage, o.payment_state], ['declined', 'releasing']);
  assertEquals(kinds(s), ['order_declined', 'release_failed_captured']);
  assertEquals(s.db.orderEvents.find((e) => e.kind === 'release_failed_captured')!.detail.pi_status, 'succeeded');
});

Deno.test('a repeated decline while still releasing retries the cancel and finishes the release', async () => {
  let fail = true;
  const s = setupOrder({
    cancel: () => (fail ? { status: 503, body: { error: { type: 'api_error' } } } : { status: 200, body: { id: 'pi_hold_1', status: 'canceled' } }),
  });
  const o = await seedOrder(s.db);
  assertEquals((await decline(s.deps)(post({ orderToken: TOKEN }))).status, 200);
  assertEquals(o.payment_state, 'releasing');
  fail = false;
  const res = await decline(s.deps)(post({ orderToken: TOKEN }));
  assertEquals([res.status, await res.json()], [200, { stage: 'declined', paymentState: 'released' }]);
  const keys = cancels(s).map((c) => c.key);
  assertEquals(keys.length, 2);
  assert(keys[0] !== keys[1], 'a retry gets a new Idempotency-Key, so the cached 503 is not replayed');
  assertEquals(kinds(s), ['order_declined', 'release_failed', 'release_retry', 'hold_released']);
});

Deno.test('decline with no hold to cancel: no Stripe call; an expired hold stays hold_expired', async () => {
  const a = setupOrder();
  const o = await seedOrder(a.db, { payment_state: 'hold_failed', hold_intent: null });
  assertEquals((await decline(a.deps)(post({ orderToken: TOKEN }))).status, 200);
  assertEquals([a.calls, o.stage, o.payment_state], [[], 'declined', 'released']);

  const b = setupOrder();
  const p = await seedOrder(b.db, { payment_state: 'hold_expired' });
  assertEquals((await decline(b.deps)(post({ orderToken: TOKEN }))).status, 200);
  assertEquals([b.calls, p.stage, p.payment_state], [[], 'declined', 'hold_expired']);
});

Deno.test('decline: unknown token 404, bad body 400', async () => {
  const s = setupOrder();
  await seedOrder(s.db);
  assertEquals((await decline(s.deps)(post({ orderToken: 'unknown-token-unknown' }))).status, 404);
  assertEquals((await decline(s.deps)(post([]))).status, 400);
});

Deno.test('decline raises one declined alert and dismisses the order\'s open alerts; a failing alert changes nothing', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db);
  await s.db.addOwnerAlert({ orderId: o.id, kind: 'brief_due', dedupeKey: `brief_due:${o.id}`, priority: 1, title: 'Brief due' });
  await s.db.addOwnerAlert({ orderId: o.id, kind: 'stuck', dedupeKey: 'event:9', priority: 2, title: 'Stuck' });
  const res = await decline(s.deps)(post({ orderToken: TOKEN }));
  assertEquals([res.status, await res.json()], [200, { stage: 'declined', paymentState: 'released' }]);
  const row = s.db.ownerAlerts.find((r) => r.dedupe_key === `declined:${o.id}`)!;
  assertEquals([row.kind, row.title], ['declined', 'Declined · #1001 · two_weeks']);
  assertEquals(s.db.ownerAlerts.filter((r) => r.dismissed_at).map((r) => r.kind), ['brief_due']);
  // a repeat decline (409) raises nothing more
  assertEquals((await decline(s.deps)(post({ orderToken: TOKEN }))).status, 409);
  assertEquals(s.db.ownerAlerts.filter((r) => r.kind === 'declined').length, 1);

  const f = setupOrder();
  await seedOrder(f.db);
  f.db.addOwnerAlert = () => Promise.reject(new Error('db_error'));
  assertEquals((await decline(f.deps)(post({ orderToken: TOKEN }))).status, 200);
});
