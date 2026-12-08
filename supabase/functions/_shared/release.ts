import type { Deps, DeclineClaim } from './db.ts';
import { createStripe, type PaymentIntent, StripeError } from './stripe.ts';
import { stripeReason } from './orderAccess.ts';

/**
 * The hold-release step shared by order-decline (the client declines) and owner-close (the owner closes the order),
 * run after the SQL claim (claim_decline / close_for_client) has already moved the order to declined:
 *   - Nothing to cancel (the claim answered something other than 'releasing', or has no intent): returns the claim's state.
 *   - Cancel with Idempotency-Key cancel-<intent>-<attempt> (a new key per try, so a retry is a real retry).
 *     Cancelled, or already cancelled/expired -> 'released' (written as hold_released, via `via`).
 *   - Otherwise the decline stands and the answer is 'releasing', with an owner event: release_failed_captured when the
 *     hold was already captured (the owner must refund), release_failed for anything else. A repeated decline/close,
 *     the cancel webhook or Stripe's own 7-day expiry of the authorization ends a failed release in 'released'.
 * Logs reason codes only.
 */
export async function releaseHold(deps: Deps, orderId: string, claim: DeclineClaim, via = 'order-decline'): Promise<string> {
  if (claim.newState !== 'releasing' || !claim.intent) return claim.newState;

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
    await deps.db.setPaymentState(orderId, ['releasing'], 'released', 'hold_released', { intent, via });
    return 'released';
  }
  const kind = pi?.status === 'succeeded' ? 'release_failed_captured' : 'release_failed';
  const reason = err ? stripeReason(err) : 'not_canceled';
  await deps.db.addOrderEvent(orderId, kind, {
    intent, attempt: claim.attempt, reason, code: err instanceof StripeError ? err.code ?? null : null, pi_status: pi?.status ?? null,
  });
  console.warn(kind, reason);
  return 'releasing';
}
