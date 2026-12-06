import { endpoint, json } from '../_shared/http.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { createStripe, type PaymentIntent, StripeError } from '../_shared/stripe.ts';
import { orderFromRequest, stripeReason } from '../_shared/orderAccess.ts';

/**
 * POST { orderToken }: the client approves the brief, which captures the hold.
 *   1. claim_approve (SQL, row lock): stage 'brief' + payment_state 'held' (unexpired) -> 'capturing'. Otherwise 409:
 *      wrong_stage, hold_not_active (the order page then offers hold-confirm) or in_progress (another approve is capturing).
 *   2. Capture with Idempotency-Key capture-<orderId>, so a retry after a lost response cannot capture twice.
 *   3. Captured -> complete_approve: stage 'approved', payment_state 'captured', approved_at.
 *      Stripe says the hold is cancelled (expired) -> payment_state 'hold_expired', 409 hold_not_active.
 *      Any other failure -> back to 'held' with stage 'brief', 402 capture_failed.
 * When the capture answer is lost (network error, or an error without the intent), the intent is read back to learn
 * what happened before deciding. Every write is a guarded SQL transition that also writes its order_events row.
 */
export function makeHandler(deps: Deps) {
  return endpoint('order-approve', async (req, origin) => {
    const o = await orderFromRequest(deps, req, origin);
    if (o instanceof Response) return o;
    const claim = await deps.db.claimApprove(o.id);
    if (claim === 'not_found') return json({ error: 'not_found' }, 404, origin);
    if (claim !== 'claimed') return json({ error: claim }, 409, origin);

    const intent = o.hold_intent!; // claim_approve requires one
    const stripe = createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', deps.fetch);
    let pi: PaymentIntent | undefined;
    let err: unknown;
    try {
      pi = await stripe.capturePaymentIntent(intent, `capture-${o.id}`);
    } catch (e) {
      err = e;
      pi = e instanceof StripeError ? e.paymentIntent : undefined;
      if (!pi?.status) pi = await stripe.retrievePaymentIntent(intent).catch(() => undefined);
    }

    if (pi?.status === 'succeeded') {
      if (!(await deps.db.completeApprove(o.id, { intent }))) {
        // a run that took over a stale claim finished first
        const now = await deps.db.getOrder(o.id);
        if (now?.stage !== 'approved') return json({ error: 'in_progress' }, 409, origin);
      }
      return json({ stage: 'approved', paymentState: 'captured' }, 200, origin);
    }

    const detail = {
      intent, reason: err ? stripeReason(err) : 'not_captured', code: err instanceof StripeError ? err.code ?? null : null,
      pi_status: pi?.status ?? null,
    };
    console.warn('capture_failed', detail.reason);
    if (pi?.status === 'canceled') {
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
