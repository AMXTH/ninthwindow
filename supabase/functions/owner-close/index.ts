import { endpoint, json, readJson } from '../_shared/http.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { requireOwner } from '../_shared/owner.ts';
import { RESOLVED_BY } from '../_shared/alerts.ts';
import { releaseHold } from '../_shared/release.ts';
import { createStripe } from '../_shared/stripe.ts';

/** The client has confirmed this hold (or Stripe is finishing it). */
const CONFIRMED = new Set(['requires_capture', 'processing', 'succeeded']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST { orderId } (owner only): the owner closes an order for the client.
 *   0. Spec §13 (R17): during the second chance (hold_failed with the chance used) the new hold is read first. One the
 *      client has already confirmed (requires_capture, or processing / succeeded) is never cancelled: 409
 *      card_confirmed, nothing changes (the webhook moves it to held; the hourly job has the same guard).
 *   1. close_for_client (SQL, row lock): the claim_decline claim, with event order_closed_by_owner, from stage
 *      'brief' only; an expired hold, or an unconfirmed second-chance hold, also writes brief_only (0018). Nothing to claim -> 409 wrong_stage (or in_progress while an approval is capturing).
 *   2. releaseHold (_shared/release.ts) cancels the hold exactly as order-decline does. If that fails the close
 *      stands: 200 with paymentState 'releasing' and an owner event (release_failed...).
 *   3. The order's open alerts are dismissed (RESOLVED_BY.closed); a failure there never changes the answer.
 * 400 bad_request, 404 not_found. Never charges. Logs reason codes only.
 */
export function makeHandler(deps: Deps) {
  return endpoint('owner-close', async (req, origin) => {
    const owner = await requireOwner(deps, req, origin);
    if (owner instanceof Response) return owner;

    const b = await readJson(req);
    if (!b || typeof b.orderId !== 'string' || !UUID.test(b.orderId)) return json({ error: 'bad_request' }, 400, origin);
    const o = await deps.db.getOrder(b.orderId);
    if (!o) return json({ error: 'not_found' }, 404, origin);

    if (o.stage === 'brief' && o.payment_state === 'hold_failed' && o.second_chance_used && o.hold_intent) {
      const pi = await createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', deps.fetch).retrievePaymentIntent(o.hold_intent);
      if (CONFIRMED.has(pi.status)) return json({ error: 'card_confirmed' }, 409, origin);
    }
    const claim = await deps.db.closeForClient(o.id);
    if (!claim) return json({ error: o.payment_state === 'capturing' ? 'in_progress' : 'wrong_stage' }, 409, origin);
    const paymentState = await releaseHold(deps, o.id, claim, 'owner-close');
    await deps.db.dismissAlerts(o.id, RESOLVED_BY.closed).catch(() => console.warn('alert_dismiss_failed', 'closed'));
    return json({ stage: 'declined', paymentState }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
