import { endpoint, json } from '../_shared/http.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { releaseHold } from '../_shared/release.ts';
import { alertForOrder, RESOLVED_BY } from '../_shared/alerts.ts';
import { orderFromRequest } from '../_shared/orderAccess.ts';

/**
 * POST { orderToken }: the client declines the brief, which releases the hold.
 *   1. claim_decline (SQL, row lock): stage 'brief' -> 'declined' FIRST, payment_state 'releasing' when there is a hold
 *      to cancel. From here the payment_intent.canceled webhook can no longer mark the order hold_expired (it finishes
 *      releasing -> released instead). An order already declined/releasing is claimed again to retry the cancel.
 *      Not in 'brief', or an approval is capturing -> 409. The claim returns the intent it locked and an attempt id.
 *   2. releaseHold (_shared/release.ts) cancels the hold. If that fails the decline still stands (it is the client's
 *      decision and the order is already declined): 200 with paymentState 'releasing' and an owner event.
 */
export function makeHandler(deps: Deps) {
  return endpoint('order-decline', async (req, origin) => {
    const o = await orderFromRequest(deps, req, origin);
    if (o instanceof Response) return o;
    const claim = await deps.db.claimDecline(o.id);
    if (!claim) return json({ error: o.payment_state === 'capturing' ? 'in_progress' : 'wrong_stage' }, 409, origin);
    // The decline stands whatever happens to the cancel below, so the owner hears of it now (alerts never change the answer).
    await alertForOrder(deps, o.id, 'declined', RESOLVED_BY.declined);
    return json({ stage: 'declined', paymentState: await releaseHold(deps, o.id, claim) }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
