import { hashToken } from '../_shared/tokens.ts';
import { clientIp, endpoint, json, readJson } from '../_shared/http.ts';
import { rateLimit } from '../_shared/guard.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { createStripe } from '../_shared/stripe.ts';

// Statuses in which Stripe.js confirmCardPayment can still finish the hold (3-D Secure or a retried card).
const CONFIRMABLE = new Set(['requires_payment_method', 'requires_action', 'requires_confirmation']);

/**
 * POST { orderToken } -> { clientSecret, paymentMethod } for an order whose hold failed, so the order page
 * can finish it with Stripe.js. No Turnstile: the order token (256 bits) is the credential, as for order-view.
 */
export function makeHandler(deps: Deps) {
  return endpoint('hold-confirm', async (req, origin) => {
    if (!(await rateLimit(deps.db, `holdconfirm:${clientIp(req)}`, 10, 60, deps.now))) return json({ error: 'rate_limited' }, 429, origin);
    const b = await readJson(req);
    if (!b || typeof b.orderToken !== 'string' || !b.orderToken || b.orderToken.length > 128) return json({ error: 'bad_request' }, 400, origin);
    const o = await deps.db.findOrderByTokenHash(await hashToken(b.orderToken));
    if (!o) return json({ error: 'not_found' }, 404, origin);
    if (o.payment_state !== 'hold_failed' || !o.hold_intent) return json({ error: 'not_confirmable' }, 409, origin);
    const pi = await createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', deps.fetch).retrievePaymentIntent(o.hold_intent);
    if (!CONFIRMABLE.has(pi.status) || typeof pi.client_secret !== 'string') return json({ error: 'not_confirmable' }, 409, origin);
    return json({ clientSecret: pi.client_secret, paymentMethod: o.stripe_payment_method }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
