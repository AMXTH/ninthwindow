import { endpoint, json } from '../_shared/http.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { createStripe, type PaymentIntent, StripeError } from '../_shared/stripe.ts';
import { orderFromRequest, stripeReason } from '../_shared/orderAccess.ts';

/**
 * POST { orderToken }: the client declines the brief, which releases the hold.
 *   1. claim_decline (SQL, row lock): stage 'brief' -> 'declined' FIRST, payment_state 'releasing' when there is a hold
 *      to cancel. From here the payment_intent.canceled webhook can no longer mark the order hold_expired (it finishes
 *      releasing -> released instead). Not in 'brief', or an approval is capturing -> 409.
 *   2. Cancel the hold with Idempotency-Key cancel-<orderId>. Cancelled, or already cancelled/expired -> 'released'.
 *   3. Any other failure keeps the decline (it is the client's decision and the order is already declined): 200 with
 *      paymentState 'releasing' and a release_failed event for the owner. A repeated decline retries the cancel,
 *      and the cancel webhook (or Stripe's own 7-day expiry of the authorization) also ends in 'released'.
 */
export function makeHandler(deps: Deps) {
  return endpoint('order-decline', async (req, origin) => {
    const o = await orderFromRequest(deps, req, origin);
    if (o instanceof Response) return o;
    let to = await deps.db.claimDecline(o.id);
    if (to === null) {
      if (o.stage === 'declined' && o.payment_state === 'releasing') to = 'releasing'; // retry a failed release
      else return json({ error: o.payment_state === 'capturing' ? 'in_progress' : 'wrong_stage' }, 409, origin);
    }
    if (to !== 'releasing' || !o.hold_intent) return json({ stage: 'declined', paymentState: to }, 200, origin);

    const intent = o.hold_intent;
    const stripe = createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', deps.fetch);
    let pi: PaymentIntent | undefined;
    let err: unknown;
    try {
      pi = await stripe.cancelPaymentIntent(intent, { cancellation_reason: 'requested_by_customer' }, `cancel-${o.id}`);
    } catch (e) {
      err = e;
      pi = e instanceof StripeError ? e.paymentIntent : undefined;
      if (!pi?.status) pi = await stripe.retrievePaymentIntent(intent).catch(() => undefined);
    }
    if (pi?.status === 'canceled') {
      // false when the cancel webhook got there first: released either way
      await deps.db.setPaymentState(o.id, ['releasing'], 'released', 'hold_released', { intent, via: 'order-decline' });
      return json({ stage: 'declined', paymentState: 'released' }, 200, origin);
    }
    const reason = err ? stripeReason(err) : 'not_canceled';
    await deps.db.addOrderEvent(o.id, 'release_failed', {
      intent, reason, code: err instanceof StripeError ? err.code ?? null : null, pi_status: pi?.status ?? null,
    });
    console.warn('release_failed', reason);
    return json({ stage: 'declined', paymentState: 'releasing' }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
