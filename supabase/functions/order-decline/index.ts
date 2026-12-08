import { endpoint, json } from '../_shared/http.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { createStripe, type PaymentIntent, StripeError } from '../_shared/stripe.ts';
import { alertForOrder, RESOLVED_BY } from '../_shared/alerts.ts';
import { orderFromRequest, stripeReason } from '../_shared/orderAccess.ts';

/**
 * POST { orderToken }: the client declines the brief, which releases the hold.
 *   1. claim_decline (SQL, row lock): stage 'brief' -> 'declined' FIRST, payment_state 'releasing' when there is a hold
 *      to cancel. From here the payment_intent.canceled webhook can no longer mark the order hold_expired (it finishes
 *      releasing -> released instead). An order already declined/releasing is claimed again to retry the cancel.
 *      Not in 'brief', or an approval is capturing -> 409. The claim returns the intent it locked and an attempt id.
 *   2. Cancel with Idempotency-Key cancel-<intent>-<attempt> (a new key per try, so a retry is a real retry).
 *      Cancelled, or already cancelled/expired -> 'released'.
 *   3. Otherwise the decline still stands (it is the client's decision and the order is already declined): 200 with
 *      paymentState 'releasing' and an owner event: release_failed_captured when the hold was already captured (the
 *      owner must refund), release_failed for anything else. A repeated decline, the cancel webhook or Stripe's own
 *      7-day expiry of the authorization ends a failed release in 'released'.
 */
export function makeHandler(deps: Deps) {
  return endpoint('order-decline', async (req, origin) => {
    const o = await orderFromRequest(deps, req, origin);
    if (o instanceof Response) return o;
    const claim = await deps.db.claimDecline(o.id);
    if (!claim) return json({ error: o.payment_state === 'capturing' ? 'in_progress' : 'wrong_stage' }, 409, origin);
    // The decline stands whatever happens to the cancel below, so the owner hears of it now (alerts never change the answer).
    await alertForOrder(deps, o.id, 'declined', RESOLVED_BY.declined);
    if (claim.newState !== 'releasing' || !claim.intent) return json({ stage: 'declined', paymentState: claim.newState }, 200, origin);

    const intent = claim.intent;
    const stripe = createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', deps.fetch);
    let pi: PaymentIntent | undefined;
    let err: unknown;
    try {
      pi = await stripe.cancelPaymentIntent(intent, { cancellation_reason: 'requested_by_customer' }, `cancel-${intent}-${claim.attempt}`);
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
    const kind = pi?.status === 'succeeded' ? 'release_failed_captured' : 'release_failed';
    const reason = err ? stripeReason(err) : 'not_canceled';
    await deps.db.addOrderEvent(o.id, kind, {
      intent, attempt: claim.attempt, reason, code: err instanceof StripeError ? err.code ?? null : null, pi_status: pi?.status ?? null,
    });
    console.warn(kind, reason);
    return json({ stage: 'declined', paymentState: 'releasing' }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
