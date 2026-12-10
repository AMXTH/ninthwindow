import { assert, assertEquals } from 'jsr:@std/assert@1';
import { type CancelOutcome, createDb, createFakeDb } from './db.ts';
import { seedOrder } from './orderTestKit.ts';

// 0025: test orders, Cancel and refund, Delete test order, clean-ups (fake mirrors the SQL; pgTAP is the source of truth)
async function setup(over = {}) {
  let t = new Date('2026-12-10T10:00:00Z');
  const db = createFakeDb(() => t);
  const o = await seedOrder(db, {
    stage: 'approved', payment_state: 'captured', approved_at: '2026-12-09T00:00:00.000Z', build_plan: 'Make it.', ...over,
  });
  return { db, o, setNow: (iso: string) => (t = new Date(iso)) };
}

Deno.test('markTestOrder: once, with an event', async () => {
  const { db, o } = await setup();
  assertEquals(o.test ?? false, false);
  assertEquals(await db.markTestOrder(o.id), true);
  assertEquals(o.test, true);
  assertEquals(await db.markTestOrder(o.id), false);
  assertEquals(await db.markTestOrder(crypto.randomUUID()), false);
  assertEquals(db.orderEvents.filter((e) => e.kind === 'test_order').length, 1);
});

Deno.test('claimCancelRefund: wrong_stage, busy (any open build), not_paid, claimed and a retry', async () => {
  const { db, o } = await setup();
  const no = (outcome: CancelOutcome) => ({ outcome, holdIntent: null, feeIntent: null, attempt: 0 });
  assertEquals(await db.claimCancelRefund(crypto.randomUUID()), no('wrong_stage'));
  o.stage = 'brief';
  assertEquals(await db.claimCancelRefund(o.id), no('wrong_stage'));
  o.stage = 'testing';
  o.delivered_at = '2026-12-09T12:00:00.000Z';
  assertEquals(await db.claimCancelRefund(o.id), no('wrong_stage'));
  o.delivered_at = null;
  o.stage = 'approved';
  const b = await db.startBuild(o.id, 'build', 'owner', null);
  assertEquals(await db.claimCancelRefund(o.id), no('busy'));
  await db.stopBuild(o.id);
  o.payment_state = 'held';
  assertEquals(await db.claimCancelRefund(o.id), no('not_paid'));
  assertEquals(o.payment_state, 'held');
  o.payment_state = 'captured';
  assertEquals(await db.claimCancelRefund(o.id), { outcome: 'claimed', holdIntent: 'pi_hold_1', feeIntent: 'pi_fee_1', attempt: 1 });
  assertEquals([o.stage, o.payment_state], ['approved', 'refunding']);
  assertEquals(await db.claimCancelRefund(o.id), { outcome: 'claimed', holdIntent: 'pi_hold_1', feeIntent: 'pi_fee_1', attempt: 2 }, 'a retry: the next attempt');
  assert(db.orderEvents.some((e) => e.kind === 'refund_started' && e.detail.from === 'captured'));
  assert(db.orderEvents.some((e) => e.kind === 'refund_retry'));
  assert(b.buildId);
});

Deno.test('dismissAlertByKey: only the open alert with that key, with an owner_alerts_dismissed event', async () => {
  const { db, o } = await setup();
  await db.addOwnerAlert({ orderId: o.id, kind: 'refund_needed', dedupeKey: `refund_needed:${o.id}`, priority: 2, title: 't' });
  await db.addOwnerAlert({ orderId: o.id, kind: 'refund_needed', dedupeKey: 'event:5', priority: 2, title: 't' });
  assertEquals(await db.dismissAlertByKey(`refund_needed:${o.id}`), true);
  assertEquals(db.ownerAlerts.map((a) => [a.dedupe_key, !!a.dismissed_at]), [[`refund_needed:${o.id}`, true], ['event:5', false]]);
  assertEquals(db.orderEvents.filter((e) => e.kind === 'owner_alerts_dismissed').map((e) => e.detail), [{ count: 1, alert: 1 }]);
  assertEquals(await db.dismissAlertByKey(`refund_needed:${o.id}`), false, 'already dismissed');
  assertEquals(await db.dismissAlertByKey('nope'), false);
});

Deno.test('completeCancelRefund: declined + refunded, fee_too, clean-up queued, a late build stopped and dropped', async () => {
  const { db, o } = await setup();
  assertEquals(await db.completeCancelRefund(o.id, true), false);
  await db.claimCancelRefund(o.id);
  for (const k of ['build', 'round', 'deliver', 'handover'] as const) assertEquals((await db.startBuild(o.id, k, 'auto', null)).outcome, 'busy');
  // start_build refuses a refunding order, so open a build behind its back to check the safety net
  o.payment_state = 'captured';
  const b = await db.startBuild(o.id, 'build', 'auto', null);
  assertEquals(b.outcome, 'started');
  o.payment_state = 'refunding';
  o.stage = 'approved';
  assertEquals(await db.completeCancelRefund(o.id, true), true);
  assertEquals([o.stage, o.payment_state], ['declined', 'refunded']);
  assertEquals((await db.getBuild(b.buildId!))!.status, 'stopped');
  assertEquals(await db.finishBuild(b.buildId!, { ok: true, previewUrl: 'https://p.pages.dev', commit: 'c', summary: 's' }), 'already');
  assertEquals([o.stage, o.preview_url ?? null], ['declined', null]);
  assert(db.orderEvents.some((e) => e.kind === 'cancel_refund' && e.detail.fee_too === true));
  assertEquals(db.cleanups.map((c) => [c.slug, c.reason, c.status, c.attempts]), [[o.app_slug, 'refunded', 'pending', 0]]);
  assertEquals(await db.completeCancelRefund(o.id, true), false);
  // a refunding order that was delivered, or is at another stage, is refused and recorded
  const { db: db3, o: o3 } = await setup();
  await db3.claimCancelRefund(o3.id);
  o3.delivered_at = '2026-12-09T10:00:00Z';
  assertEquals(await db3.completeCancelRefund(o3.id, false), false);
  o3.delivered_at = null;
  o3.stage = 'delivered';
  assertEquals(await db3.completeCancelRefund(o3.id, false), false);
  assertEquals([o3.stage, o3.payment_state], ['delivered', 'refunding']);
  assertEquals(db3.orderEvents.filter((e) => e.kind === 'cancel_refund_refused').length, 2);
  // no slug, no clean-up
  const { db: db2, o: o2 } = await setup();
  await db2.claimCancelRefund(o2.id);
  assertEquals(await db2.completeCancelRefund(o2.id, false), true);
  assert(db2.orderEvents.some((e) => e.kind === 'cancel_refund' && e.detail.fee_too === false));
  assertEquals(db2.cleanups.length, 0);
});

Deno.test('deleteTestOrder: not_test kept, deleted with its rows, count lowered once, never below 0', async () => {
  const { db, o } = await setup({ app_slug: 'nw-tttttttttt', test: true });
  const live = await seedOrder(db, { id: crypto.randomUUID(), number: 1002, hold_intent: 'pi_hold_2', test: false });
  db.settings.paid_orders_count = 5;
  assertEquals(await db.deleteTestOrder(crypto.randomUUID()), { outcome: 'not_found', slug: null });
  assertEquals(await db.deleteTestOrder(live.id), { outcome: 'not_test', slug: null });
  assert(db.orders.includes(live));
  const open = await db.startBuild(o.id, 'build', 'owner', null);
  assertEquals(await db.deleteTestOrder(o.id), { outcome: 'busy', slug: null }); // Stop the build first
  assert(db.orders.includes(o) && db.cleanups.length === 0);
  (await db.getBuild(open.buildId!))!.status = 'stopped';
  db.orderEvents.push({ order_id: o.id, kind: 'x', detail: {} });
  assertEquals(await db.deleteTestOrder(o.id), { outcome: 'deleted', slug: 'nw-tttttttttt' });
  assert(!db.orders.includes(o));
  assertEquals(db.builds.filter((b) => b.order_id === o.id).length, 0);
  assertEquals(db.orderEvents.filter((e) => e.order_id === o.id).length, 0);
  assert(db.orderEvents.some((e) => e.order_id === null && e.kind === 'test_order_deleted' && e.detail.slug === 'nw-tttttttttt' && e.detail.counted === true));
  assertEquals(db.settings.paid_orders_count, 4);
  assertEquals(db.cleanups.map((c) => [c.slug, c.reason, c.status]), [['nw-tttttttttt', 'deleted', 'pending']]);
  const unpaid = await seedOrder(db, { id: crypto.randomUUID(), number: 1003, payment_state: null, hold_intent: null, test: true });
  assertEquals(await db.deleteTestOrder(unpaid.id), { outcome: 'deleted', slug: null });
  assertEquals(db.settings.paid_orders_count, 4);
  db.settings.paid_orders_count = 0;
  const counted = await seedOrder(db, { id: crypto.randomUUID(), number: 1004, payment_state: 'fee_paid', hold_intent: null, test: true });
  assertEquals((await db.deleteTestOrder(counted.id)).outcome, 'deleted');
  assertEquals(db.settings.paid_orders_count, 0);
  assertEquals(db.cleanups.length, 1);
});

Deno.test('clean-ups: due, claim, finish, retried after an hour, five tries, re-queued once done', async () => {
  const { db, o, setNow } = await setup({ app_slug: 'nw-bbbbbbbbbb', test: true });
  await db.claimCancelRefund(o.id);
  await db.completeCancelRefund(o.id, false);
  const id = db.cleanups[0]!.id;
  assertEquals((await db.cleanupsDue()).map((c) => [c.id, c.slug, c.reason, c.status, c.attempts]), [[id, 'nw-bbbbbbbbbb', 'refunded', 'pending', 0]]);
  assertEquals(await db.claimCleanup(id), true);
  assertEquals([db.cleanups[0]!.status, db.cleanups[0]!.attempts, db.cleanups[0]!.tried_at], ['running', 1, '2026-12-10T10:00:00.000Z']);
  assertEquals(await db.claimCleanup(id), false);
  assertEquals(await db.cleanupsDue(), []);
  assertEquals(await db.finishCleanup(id, false), true);
  assertEquals(await db.finishCleanup(id, false), false);
  setNow('2026-12-10T10:30:00Z');
  assertEquals(await db.cleanupsDue(), []);
  setNow('2026-12-10T11:00:01Z');
  assertEquals((await db.cleanupsDue()).length, 1);
  db.cleanups[0]!.attempts = 5;
  assertEquals(await db.cleanupsDue(), []);
  assertEquals(await db.claimCleanup(id), false);
  db.cleanups[0]!.attempts = 1;
  assertEquals(await db.claimCleanup(id), true);
  assertEquals(await db.finishCleanup(id, true), true);
  assertEquals(db.cleanups[0]!.status, 'done');
  assertEquals(await db.claimCleanup(999), false);
  // the refunded test order deleted later: queued again
  assertEquals((await db.deleteTestOrder(o.id)).outcome, 'deleted');
  assertEquals(db.cleanups.map((c) => [c.id, c.reason, c.status, c.attempts, c.tried_at]), [[id, 'deleted', 'pending', 0, null]]);
  // a clean-up stuck in running: left alone for an hour, then offered and claimable like a failed one
  assertEquals(await db.claimCleanup(id), true);
  assertEquals(await db.claimCleanup(id), false);
  setNow('2026-12-10T11:30:00Z');
  assertEquals(await db.cleanupsDue(), []);
  assertEquals(await db.claimCleanup(id), false);
  setNow('2026-12-10T12:00:02Z');
  assertEquals((await db.cleanupsDue()).map((c) => c.id), [id]);
  assertEquals(await db.claimCleanup(id), true);
  assertEquals(db.cleanups[0]!.attempts, 2);
  db.cleanups[0]!.attempts = 5;
  setNow('2026-12-10T14:00:00Z');
  assertEquals(await db.cleanupsDue(), []);
  assertEquals(await db.claimCleanup(id), false);
});

Deno.test('createDb: money and clean-up rpc names, arguments and row mapping', async () => {
  const calls: { path: string; body: unknown }[] = [];
  const replies: Record<string, unknown> = {
    mark_test_order: true,
    claim_cancel_refund: [{ outcome: 'claimed', hold_intent: 'pi_h', fee_intent: 'pi_f', attempt: 3 }],
    dismiss_alert_by_key: true,
    complete_cancel_refund: true,
    delete_test_order: [{ outcome: 'deleted', slug: 'nw-aaaaaaaaaa' }],
    cleanups_due: [{ id: 3, slug: 'nw-aaaaaaaaaa', reason: 'deleted', status: 'pending', attempts: 0, created_at: '2026-12-10T10:00:00+00:00' }],
    claim_cleanup: true,
    finish_cleanup: false,
  };
  const f = (async (input: Request | string, init?: RequestInit) => {
    const r = new Request(input, init);
    const path = new URL(r.url).pathname;
    calls.push({ path, body: r.method === 'POST' ? await r.json() : null });
    return Response.json(replies[path.split('/').at(-1)!] ?? null);
  }) as unknown as typeof fetch;
  const db = createDb('https://proj.supabase.co', 'service-key', f);
  assertEquals(await db.markTestOrder('o1'), true);
  assertEquals(await db.claimCancelRefund('o1'), { outcome: 'claimed', holdIntent: 'pi_h', feeIntent: 'pi_f', attempt: 3 });
  assertEquals(await db.dismissAlertByKey('refund_needed:o1'), true);
  assertEquals(await db.completeCancelRefund('o1', true), true);
  assertEquals(await db.deleteTestOrder('o1'), { outcome: 'deleted', slug: 'nw-aaaaaaaaaa' });
  assertEquals(await db.cleanupsDue(), [{ id: 3, slug: 'nw-aaaaaaaaaa', reason: 'deleted', status: 'pending', attempts: 0, created_at: '2026-12-10T10:00:00+00:00' }]);
  assertEquals(await db.claimCleanup(3), true);
  assertEquals(await db.finishCleanup(3, true), false);
  const body = (name: string) => calls.find((c) => c.path === `/rest/v1/rpc/${name}`)?.body;
  assertEquals(body('mark_test_order'), { p_order: 'o1' });
  assertEquals(body('claim_cancel_refund'), { p_order: 'o1' });
  assertEquals(body('dismiss_alert_by_key'), { p_key: 'refund_needed:o1' });
  assertEquals(body('complete_cancel_refund'), { p_order: 'o1', p_fee_too: true });
  assertEquals(body('delete_test_order'), { p_order: 'o1' });
  assertEquals(body('cleanups_due'), {});
  assertEquals(body('claim_cleanup'), { p_id: 3 });
  assertEquals(body('finish_cleanup'), { p_id: 3, p_ok: true });
});
