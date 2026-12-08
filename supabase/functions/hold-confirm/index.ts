import { hashToken } from '../_shared/tokens.ts';
import { clientIp, endpoint, json, readJson } from '../_shared/http.ts';
import { rateLimit } from '../_shared/guard.ts';
import { dbFromEnv, type Deps, type OrderRow } from '../_shared/db.ts';
import { createStripe, type Stripe } from '../_shared/stripe.ts';

// Statuses in which Stripe.js confirmCardPayment can still finish the hold (3-D Secure or a retried card).
const CONFIRMABLE = new Set(['requires_payment_method', 'requires_action', 'requires_confirmation']);

/** The second chance (spec §13) is open: stage brief, the hold ran out, the window not passed and not yet used. */
function chanceOpen(o: OrderRow, now: Date): boolean {
  return o.stage === 'brief' && o.payment_state === 'hold_expired' && !o.second_chance_used
    && !!o.second_chance_until && new Date(o.second_chance_until) > now;
}

/**
 * The second chance's new hold: an unconfirmed manual-capture PaymentIntent for the same amount on the saved card
 * (Idempotency-Key rehold-<orderId>, so a repeat or a concurrent tap gets the same intent), recorded by
 * start_second_chance_hold (hold_expired -> hold_failed, used). The client's own Confirm your card then finishes it:
 * we never hold the card without their tap. An intent the order did not take (closed or started meanwhile with another)
 * is cancelled (cancel-orphan-<pi>) and refused.
 */
async function startRehold(deps: Deps, stripe: Stripe, o: OrderRow): Promise<{ clientSecret: string } | null> {
  const pi = await stripe.createPaymentIntent({
    amount: o.hold_cents, currency: 'usd', customer: o.stripe_customer, payment_method: o.stripe_payment_method,
    capture_method: 'manual', payment_method_types: ['card'], metadata: { orderId: o.id, kind: 'hold' },
  }, `rehold-${o.id}`);
  const recorded = await deps.db.startSecondChanceHold(o.id, pi.id) || (await deps.db.getOrder(o.id))?.hold_intent === pi.id;
  if (recorded && CONFIRMABLE.has(pi.status) && typeof pi.client_secret === 'string') return { clientSecret: pi.client_secret };
  if (!recorded) {
    await stripe.cancelPaymentIntent(pi.id, {}, `cancel-orphan-${pi.id}`).catch(() => console.warn('rehold_cancel_failed'));
  }
  return null;
}

/**
 * POST { orderToken } -> { clientSecret, paymentMethod } so the order page can finish a hold with Stripe.js:
 *   - hold_failed with an intent: that intent's secret, while Stripe can still confirm it. A second-chance hold
 *     (second_chance_used) only while its window is open.
 *   - hold_expired with the second chance open (spec §13): a new hold PaymentIntent, see startRehold.
 * Anything else is 409 not_confirmable. No Turnstile: the order token (256 bits) is the credential, as for order-view.
 */
export function makeHandler(deps: Deps) {
  return endpoint('hold-confirm', async (req, origin) => {
    if (!(await rateLimit(deps.db, `holdconfirm:${clientIp(req)}`, 10, 60, deps.now))) return json({ error: 'rate_limited' }, 429, origin);
    const b = await readJson(req);
    if (!b || typeof b.orderToken !== 'string' || !b.orderToken || b.orderToken.length > 128) return json({ error: 'bad_request' }, 400, origin);
    const o = await deps.db.findOrderByTokenHash(await hashToken(b.orderToken));
    if (!o) return json({ error: 'not_found' }, 404, origin);
    const no = () => json({ error: 'not_confirmable' }, 409, origin);
    const stripe = createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', deps.fetch);
    const now = deps.now();

    if (o.payment_state === 'hold_expired') {
      if (!chanceOpen(o, now) || !o.stripe_customer || !o.stripe_payment_method || !o.hold_cents) return no();
      const r = await startRehold(deps, stripe, o);
      return r ? json({ clientSecret: r.clientSecret, paymentMethod: o.stripe_payment_method }, 200, origin) : no();
    }

    if (o.payment_state !== 'hold_failed' || !o.hold_intent) return no();
    if (o.second_chance_used && !(o.second_chance_until && new Date(o.second_chance_until) > now)) return no();
    const pi = await stripe.retrievePaymentIntent(o.hold_intent);
    if (!CONFIRMABLE.has(pi.status) || typeof pi.client_secret !== 'string') return no();
    return json({ clientSecret: pi.client_secret, paymentMethod: o.stripe_payment_method }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
