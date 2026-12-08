import { assertEquals } from 'jsr:@std/assert@1';
import { seedOrder, setupOrder } from './orderTestKit.ts';
import { releaseHold } from './release.ts';

const cancels = (s: ReturnType<typeof setupOrder>) => s.calls.filter((c) => c.path.endsWith('/cancel'));
const kinds = (s: ReturnType<typeof setupOrder>) => s.db.orderEvents.map((e) => e.kind);

Deno.test('releaseHold: cancels with cancel-<intent>-<attempt>, records hold_released with the caller, answers released', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db, { payment_state: 'releasing', stage: 'declined' });
  assertEquals(await releaseHold(s.deps, o.id, { newState: 'releasing', intent: 'pi_hold_1', attempt: 7 }, 'owner-close'), 'released');
  assertEquals(cancels(s), [{ method: 'POST', path: '/payment_intents/pi_hold_1/cancel', key: 'cancel-pi_hold_1-7' }]);
  assertEquals(o.payment_state, 'released');
  const d = s.db.orderEvents.find((e) => e.kind === 'hold_released')!.detail;
  assertEquals([d.intent, d.via], ['pi_hold_1', 'owner-close']);
});

Deno.test('releaseHold: nothing to cancel returns the claim state without calling Stripe', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db, { stage: 'declined', payment_state: 'hold_expired' });
  assertEquals(await releaseHold(s.deps, o.id, { newState: 'hold_expired', intent: null, attempt: 1 }), 'hold_expired');
  assertEquals(await releaseHold(s.deps, o.id, { newState: 'releasing', intent: null, attempt: 1 }), 'releasing');
  assertEquals(s.calls.length, 0);
  assertEquals(kinds(s), []);
});

Deno.test('releaseHold: a hold already cancelled or expired counts as released', async () => {
  const s = setupOrder({
    cancel: () => ({ status: 400, body: { error: { type: 'invalid_request_error', code: 'payment_intent_unexpected_state',
      payment_intent: { id: 'pi_hold_1', status: 'canceled' } } } }),
  });
  const o = await seedOrder(s.db, { payment_state: 'releasing', stage: 'declined' });
  assertEquals(await releaseHold(s.deps, o.id, { newState: 'releasing', intent: 'pi_hold_1', attempt: 1 }), 'released');
  assertEquals(o.payment_state, 'released');
});

Deno.test('releaseHold: a failed cancel stays releasing with release_failed; a captured hold is release_failed_captured', async () => {
  const s = setupOrder({ cancel: () => ({ status: 500, body: { error: { type: 'api_error' } } }) });
  const o = await seedOrder(s.db, { payment_state: 'releasing', stage: 'declined' });
  assertEquals(await releaseHold(s.deps, o.id, { newState: 'releasing', intent: 'pi_hold_1', attempt: 1 }), 'releasing');
  assertEquals(o.payment_state, 'releasing');
  assertEquals(kinds(s), ['release_failed']);

  const c = setupOrder({
    cancel: () => ({ status: 500, body: { error: { type: 'api_error' } } }),
    retrieve: () => ({ status: 200, body: { id: 'pi_hold_1', status: 'succeeded' } }),
  });
  const p = await seedOrder(c.db, { payment_state: 'releasing', stage: 'declined' });
  assertEquals(await releaseHold(c.deps, p.id, { newState: 'releasing', intent: 'pi_hold_1', attempt: 1 }), 'releasing');
  assertEquals(kinds(c), ['release_failed_captured']);
  assertEquals(c.db.orderEvents[0].detail.pi_status, 'succeeded');
});
