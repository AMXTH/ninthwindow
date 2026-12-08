import { endpoint, json } from '../_shared/http.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { createStripe, type PaymentIntent, StripeError } from '../_shared/stripe.ts';
import { alertForOrder, RESOLVED_BY } from '../_shared/alerts.ts';
import { orderFromRequest, stripeReason } from '../_shared/orderAccess.ts';

/**
 * POST { orderToken }: the client approves the brief, which captures the hold.
 *   1. claim_approve (SQL, row lock): stage 'brief' + payment_state 'held' (unexpired) -> 'capturing'. It returns the
 *      hold intent it locked and an attempt id. Otherwise 409: wrong_stage, hold_not_active (the order page then offers
 *      hold-confirm) or in_progress (another approve is capturing).
 *   2. Capture with Idempotency-Key capture-<intent>-<attempt>: a new key per claim, so a retry after a failure really
 *      tries again instead of replaying Stripe's cached answer. A hold can be captured only once, so a second attempt
 *      cannot charge twice: it fails with the intent already 'succeeded', which completes the approval.
 *   3. The intent's status decides (read back from Stripe when the capture's answer did not carry it):
 *      succeeded -> complete_approve: stage 'approved', payment_state 'captured', approved_at (200);
 *      canceled (the authorization expired) -> 'hold_expired', 409 hold_not_active;
 *      any other known status -> back to 'held' with stage 'brief', 402 capture_failed;
 *      unknown (network failure and the read-back failed too) -> stays 'capturing', 503 capture_pending. The money may
 *      have moved, so the order must not look held (a decline would then pass). The payment_intent.succeeded webhook
 *      or an approve after the 5-minute takeover settles it.
 */
export function makeHandler(deps: Deps) {
  return endpoint('order-approve', async (req, origin) => {
    const o = await orderFromRequest(deps, req, origin);
    if (o instanceof Response) return o;
    const claim = await deps.db.claimApprove(o.id);
    if (claim.outcome === 'not_found') return json({ error: 'not_found' }, 404, origin);
    if (claim.outcome !== 'claimed' || !claim.intent) return json({ error: claim.outcome }, 409, origin);

    const intent = claim.intent;
    const stripe = createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', deps.fetch);
    let pi: PaymentIntent | undefined;
    let err: unknown;
    try {
      pi = await stripe.capturePaymentIntent(intent, `capture-${intent}-${claim.attempt}`);
    } catch (e) {
      err = e;
      pi = e instanceof StripeError ? e.paymentIntent : undefined;
      if (!pi?.status) pi = await stripe.retrievePaymentIntent(intent).catch(() => undefined);
    }

    if (pi?.status === 'succeeded') {
      if (await deps.db.completeApprove(o.id, { intent })) {
        await alertForOrder(deps, o.id, 'approved', RESOLVED_BY.approved);
      } else {
        // the webhook or a run that took over a stale claim finished first (and raised the alert)
        const now = await deps.db.getOrder(o.id);
        if (now?.stage !== 'approved') return json({ error: 'in_progress' }, 409, origin);
      }
      return json({ stage: 'approved', paymentState: 'captured' }, 200, origin);
    }

    const detail = {
      intent, attempt: claim.attempt, reason: err ? stripeReason(err) : 'not_captured',
      code: err instanceof StripeError ? err.code ?? null : null, pi_status: pi?.status ?? null,
    };
    if (!pi?.status) {
      await deps.db.addOrderEvent(o.id, 'capture_unknown', detail);
      console.warn('capture_unknown', detail.reason);
      return json({ error: 'capture_pending' }, 503, origin);
    }
    console.warn('capture_failed', detail.reason);
    if (pi.status === 'canceled') {
      await deps.db.setPaymentState(o.id, ['capturing'], 'hold_expired', 'capture_failed', detail);
      return json({ error: 'hold_not_active' }, 409, origin);
    }
    await deps.db.setPaymentState(o.id, ['capturing'], 'held', 'capture_failed', detail);
    return json({ error: 'capture_failed' }, 402, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
