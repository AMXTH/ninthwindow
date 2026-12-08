import { assert, assertEquals } from 'jsr:@std/assert@1';
import { captureLogs, post, seedOrder, setupOrder, TOKEN } from '../_shared/orderTestKit.ts';
import { makeHandler as approve } from './index.ts';
import { makeHandler as decline } from '../order-decline/index.ts';

const captures = (s: ReturnType<typeof setupOrder>) => s.calls.filter((c) => c.path.endsWith('/capture'));
const kinds = (s: ReturnType<typeof setupOrder>) => s.db.orderEvents.map((e) => e.kind).filter((k) => !k.startsWith('owner_alert'));

Deno.test('approve captures the hold (Idempotency-Key capture-<intent>-<attempt>) then sets approved / captured / approved_at', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db);
  const res = await approve(s.deps)(post({ orderToken: TOKEN }));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { stage: 'approved', paymentState: 'captured' });
  assertEquals(captures(s), [{ method: 'POST', path: '/payment_intents/pi_hold_1/capture', key: 'capture-pi_hold_1-1' }]);
  assertEquals([o.stage, o.payment_state, o.approved_at], ['approved', 'captured', '2026-12-06T10:00:00.000Z']);
  assertEquals(kinds(s), ['capture_started', 'approved']);
});

Deno.test('approve when the stage is submitted gives 409 and calls no Stripe', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db, { stage: 'submitted' });
  const res = await approve(s.deps)(post({ orderToken: TOKEN }));
  assertEquals(res.status, 409);
  assertEquals(await res.json(), { error: 'wrong_stage' });
  assertEquals(s.calls, []);
  assertEquals([o.stage, o.payment_state], ['submitted', 'held']);
});

Deno.test('approve without an active hold gives 409 hold_not_active (incl. a hold past hold_expires_at)', async () => {
  for (const over of [{ payment_state: 'hold_failed' }, { payment_state: 'hold_expired' }, { payment_state: 'released' },
    { payment_state: 'fee_paid' }, { hold_expires_at: '2026-12-06T09:59:59.000Z' }]) {
    const s = setupOrder();
    const o = await seedOrder(s.db, over);
    const before = o.payment_state;
    const res = await approve(s.deps)(post({ orderToken: TOKEN }));
    assertEquals(res.status, 409, JSON.stringify(over));
    assertEquals(await res.json(), { error: 'hold_not_active' });
    assertEquals([s.calls, o.stage, o.payment_state], [[], 'brief', before]);
  }
});

Deno.test('approve twice: the second call gives 409 and Stripe capture is called once', async () => {
  const s = setupOrder();
  await seedOrder(s.db);
  assertEquals((await approve(s.deps)(post({ orderToken: TOKEN }))).status, 200);
  assertEquals((await approve(s.deps)(post({ orderToken: TOKEN }))).status, 409);
  assertEquals(captures(s).length, 1);
});

Deno.test('two concurrent approves: one claims, the other gets 409 in_progress; one capture', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const s = setupOrder({ capture: async () => (await gate, { status: 200, body: { id: 'pi_hold_1', status: 'succeeded' } }) });
  const o = await seedOrder(s.db);
  const first = approve(s.deps)(post({ orderToken: TOKEN }));
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(o.payment_state, 'capturing');
  const second = await approve(s.deps)(post({ orderToken: TOKEN }));
  assertEquals([second.status, await second.json()], [409, { error: 'in_progress' }]);
  release();
  assertEquals((await first).status, 200);
  assertEquals(captures(s).length, 1);
  assertEquals([o.stage, o.payment_state], ['approved', 'captured']);
});

Deno.test('decline then approve: the approve gives 409 and nothing is captured', async () => {
  const s = setupOrder();
  await seedOrder(s.db);
  assertEquals((await decline(s.deps)(post({ orderToken: TOKEN }))).status, 200);
  assertEquals((await approve(s.deps)(post({ orderToken: TOKEN }))).status, 409);
  assertEquals(captures(s).length, 0);
});

Deno.test('a capture error gives 402, the stage stays brief and the hold is held again', async () => {
  const s = setupOrder({
    capture: () => ({ status: 402, body: { error: { type: 'card_error', code: 'card_declined', payment_intent: { id: 'pi_hold_1', status: 'requires_capture' } } } }),
  });
  const o = await seedOrder(s.db);
  const res = await approve(s.deps)(post({ orderToken: TOKEN }));
  assertEquals(res.status, 402);
  assertEquals(await res.json(), { error: 'capture_failed' });
  assertEquals([o.stage, o.payment_state, o.approved_at ?? null], ['brief', 'held', null]);
  assertEquals(kinds(s), ['capture_started', 'capture_failed']);
  assertEquals(s.db.orderEvents.find((e) => e.kind === 'capture_failed')!.detail.code, 'card_declined');
});

Deno.test('a capture outage (500, or a network error with the hold still uncaptured) gives 402 and reverts to held', async () => {
  const s = setupOrder({ capture: () => ({ status: 500, body: { error: { type: 'api_error' } } }) });
  const o = await seedOrder(s.db);
  assertEquals((await approve(s.deps)(post({ orderToken: TOKEN }))).status, 402);
  assertEquals([o.stage, o.payment_state], ['brief', 'held']);

  const n = setupOrder({ capture: () => Promise.reject(new Error('network down')) });
  const p = await seedOrder(n.db);
  assertEquals((await approve(n.deps)(post({ orderToken: TOKEN }))).status, 402);
  assertEquals([p.stage, p.payment_state], ['brief', 'held']);
});

Deno.test('capture outcome unknown (network error and the read-back fails): stays capturing, 503 capture_pending, no decline', async () => {
  for (const retrieve of [() => Promise.reject(new Error('down')), () => ({ status: 503, body: { error: { type: 'api_error' } } })]) {
    const s = setupOrder({ capture: () => Promise.reject(new Error('connection reset')), retrieve });
    const o = await seedOrder(s.db);
    const res = await approve(s.deps)(post({ orderToken: TOKEN }));
    assertEquals([res.status, await res.json()], [503, { error: 'capture_pending' }]);
    assertEquals([o.stage, o.payment_state], ['brief', 'capturing'], 'not reverted to held: the money may have moved');
    assertEquals(kinds(s), ['capture_started', 'capture_unknown']);
    const d = await decline(s.deps)(post({ orderToken: TOKEN }));
    assertEquals([d.status, await d.json()], [409, { error: 'in_progress' }]);
    assertEquals((await approve(s.deps)(post({ orderToken: TOKEN }))).status, 409);
    assertEquals([o.stage, o.payment_state], ['brief', 'capturing']);
  }
});

Deno.test('a retry after a failed capture uses a new Idempotency-Key, so Stripe really tries again', async () => {
  let n = 0;
  const s = setupOrder({
    capture: () => (++n === 1 ? { status: 500, body: { error: { type: 'api_error' } } } : { status: 200, body: { id: 'pi_hold_1', status: 'succeeded' } }),
  });
  const o = await seedOrder(s.db);
  assertEquals((await approve(s.deps)(post({ orderToken: TOKEN }))).status, 402);
  assertEquals(o.payment_state, 'held');
  assertEquals((await approve(s.deps)(post({ orderToken: TOKEN }))).status, 200);
  const keys = captures(s).map((c) => c.key);
  assertEquals(keys.length, 2);
  assert(keys[0] !== keys[1] && keys.every((k) => /^capture-pi_hold_1-\d+$/.test(k!)), keys.join());
  assertEquals([o.stage, o.payment_state], ['approved', 'captured']);
});

Deno.test('a capture whose response was lost but Stripe captured it finishes the approval', async () => {
  const s = setupOrder({
    capture: () => Promise.reject(new Error('connection reset')),
    retrieve: () => ({ status: 200, body: { id: 'pi_hold_1', status: 'succeeded' } }),
  });
  const o = await seedOrder(s.db);
  assertEquals((await approve(s.deps)(post({ orderToken: TOKEN }))).status, 200);
  assertEquals([o.stage, o.payment_state], ['approved', 'captured']);
});

Deno.test('capturing a hold Stripe already cancelled (expired) gives 409 hold_not_active and hold_expired', async () => {
  const s = setupOrder({
    capture: () => ({ status: 400, body: { error: { type: 'invalid_request_error', code: 'payment_intent_unexpected_state',
      payment_intent: { id: 'pi_hold_1', status: 'canceled' } } } }),
  });
  const o = await seedOrder(s.db);
  const res = await approve(s.deps)(post({ orderToken: TOKEN }));
  assertEquals([res.status, await res.json()], [409, { error: 'hold_not_active' }]);
  assertEquals([o.stage, o.payment_state], ['brief', 'hold_expired']);
});

Deno.test('approve: unknown token 404, bad body 400, rate limit 30/min per token; no token or Stripe id in logs', async () => {
  const s = setupOrder({ capture: () => ({ status: 402, body: { error: { type: 'card_error', code: 'card_declined' } } }) });
  await seedOrder(s.db);
  assertEquals((await approve(s.deps)(post({ orderToken: 'unknown-token-unknown' }))).status, 404);
  assertEquals((await approve(s.deps)(post({ orderToken: 7 }))).status, 400);
  const logs = await captureLogs(async () => {
    for (let i = 0; i < 30; i++) assertEquals((await approve(s.deps)(post({ orderToken: TOKEN }))).status, 402);
    assertEquals((await approve(s.deps)(post({ orderToken: TOKEN }))).status, 429);
  });
  for (const x of [TOKEN, 'pi_hold_1', 'cus_1', 'ann@example.com']) assert(!logs.includes(x), x);
});

/** The same deps, with Pushover answering (or failing) and Resend recording, so the alert can be seen. */
function withAlerts(s: ReturnType<typeof setupOrder>, pushover: 'ok' | 'down' | 'hang' = 'ok') {
  const pushes: URLSearchParams[] = [];
  const inner = s.deps.fetch;
  const fetch = ((url: string, init: RequestInit = {}) => {
    if (url === 'https://api.pushover.net/1/messages.json') {
      if (pushover === 'hang') return Promise.reject(new DOMException('timeout', 'TimeoutError'));
      if (pushover === 'down') return Promise.resolve(new Response('{}', { status: 500 }));
      pushes.push(new URLSearchParams(String(init.body)));
      return Promise.resolve(Response.json({ status: 1 }));
    }
    if (url.includes('resend')) return Promise.resolve(Response.json({ id: 'e' }));
    return inner(url as never, init);
  }) as typeof globalThis.fetch;
  const env = (k: string) => ({ PUSHOVER_APP_TOKEN: 'tok', PUSHOVER_USER_KEY: 'usr', OWNER_EMAIL: 'owner@ninthwindow.app', RESEND_API_KEY: 'rk',
    EMAIL_FROM: 'NinthWindow <hello@ninthwindow.app>' } as Record<string, string>)[k] ?? s.deps.env(k);
  return { deps: { ...s.deps, fetch, env }, pushes };
}

Deno.test('approve raises one approved alert (no client details) and dismisses the order\'s open alerts', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db);
  await s.db.addOwnerAlert({ orderId: o.id, kind: 'new_order', dedupeKey: `new_order:${o.id}`, priority: 0, title: 'New order #1001' });
  await s.db.addOwnerAlert({ orderId: o.id, kind: 'hold_ending', dedupeKey: `hold_ending:${o.id}:x`, priority: 1, title: 'Hold' });
  await s.db.addOwnerAlert({ orderId: o.id, kind: 'stuck', dedupeKey: `event:1`, priority: 2, title: 'Stuck' });
  const a = withAlerts(s);
  assertEquals((await approve(a.deps)(post({ orderToken: TOKEN }))).status, 200);
  const row = s.db.ownerAlerts.find((r) => r.dedupe_key === `approved:${o.id}`)!;
  assertEquals([row.kind, row.title, row.priority], ['approved', 'Approved · #1001 · two_weeks', 0]);
  assertEquals(a.pushes.length, 1);
  assert(!a.pushes[0].toString().includes('ann') && !a.pushes[0].toString().includes('example.com'));
  assertEquals(s.db.ownerAlerts.filter((r) => r.dismissed_at).map((r) => r.kind).sort(), ['hold_ending', 'new_order']);
  // a second approve is refused and raises nothing more
  assertEquals((await approve(a.deps)(post({ orderToken: TOKEN }))).status, 409);
  assertEquals(a.pushes.length, 1);
});

Deno.test('a failing Pushover and email still answer 200 approved; the alert stays stored for the hourly retry', async () => {
  for (const mode of ['down', 'hang'] as const) {
    const s = setupOrder();
    const o = await seedOrder(s.db);
    const a = withAlerts(s, mode);
    const deps = { ...a.deps, env: (k: string) => (k === 'OWNER_EMAIL' ? undefined : a.deps.env(k)) };
    const logs = await captureLogs(async () => {
      const res = await approve(deps)(post({ orderToken: TOKEN }));
      assertEquals([res.status, await res.json()], [200, { stage: 'approved', paymentState: 'captured' }]);
    });
    assertEquals(o.stage, 'approved');
    assertEquals(s.db.ownerAlerts.map((r) => [r.kind, r.sent_at, r.send_attempts]), [['approved', null, 1]]);
    assert(!logs.includes('ann@'), logs);
  }
});

Deno.test('an alert that throws is logged as alert_failed and never changes the answer', async () => {
  const s = setupOrder();
  await seedOrder(s.db);
  s.db.addOwnerAlert = () => Promise.reject(new Error('db_error'));
  const logs = await captureLogs(async () => {
    const res = await approve(s.deps)(post({ orderToken: TOKEN }));
    assertEquals([res.status, await res.json()], [200, { stage: 'approved', paymentState: 'captured' }]);
  });
  assert(logs.includes('alert_failed approved'), logs);
});
