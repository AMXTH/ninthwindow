import { endpoint, json, readJson } from '../_shared/http.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { requireOwner } from '../_shared/owner.ts';
import { RESOLVED_BY } from '../_shared/alerts.ts';
import { releaseHold } from '../_shared/release.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST { orderId } (owner only): the owner closes an order for the client.
 *   1. close_for_client (SQL, row lock): the claim_decline claim, with event order_closed_by_owner, from stage
 *      'submitted' or 'brief'. Nothing to claim -> 409 wrong_stage (or in_progress while an approval is capturing).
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
