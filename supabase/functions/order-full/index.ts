import { endpoint, json, readJson } from '../_shared/http.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { payUrlOrNull } from '../_shared/path2Pay.ts';
import { releaseHold } from '../_shared/release.ts';
import { alertForOrder, RESOLVED_BY } from '../_shared/alerts.ts';
import { orderFromRequest } from '../_shared/orderAccess.ts';
import { orderLink } from '../_shared/orders.ts';

/** The payment states with a $24 hold still to let go of (claim_decline's list). */
const UNRELEASED = ['fee_paid', 'hold_pending', 'held', 'hold_failed'];

/**
 * The $24 hold goes back once the client picks the full version (it is credited in the quote instead). Like
 * order-decline: payment_state moves to 'releasing' FIRST, so the cancel webhook finishes it as released (stripe-webhook
 * treats stage full_build like declined), then releaseHold cancels the intent. No intent: 'released' at once. An expired
 * hold (hold_expired) or one already released has nothing to do (Review Focus 1). A failed cancel leaves 'releasing'
 * with an owner event; the next call (a repeat tap, or the page's Pay button) tries again.
 */
async function releaseForFull(deps: Deps, orderId: string): Promise<void> {
  const o = await deps.db.getOrder(orderId);
  if (!o) return;
  if (UNRELEASED.includes(o.payment_state ?? '')) {
    if (!o.hold_intent) {
      await deps.db.setPaymentState(orderId, UNRELEASED, 'released', 'hold_released', { via: 'order-full', intent: null });
      return;
    }
    await deps.db.setPaymentState(orderId, UNRELEASED, 'releasing', 'full_release_started', { intent: o.hold_intent });
  }
  const now = await deps.db.getOrder(orderId);
  if (now?.payment_state !== 'releasing' || !now.hold_intent) return;
  // a new Idempotency-Key per try, so a retry after a failure really tries again (Stripe replays a key's answer)
  const attempt = crypto.getRandomValues(new Uint32Array(1))[0]!;
  await releaseHold(deps, orderId, { newState: 'releasing', intent: now.hold_intent, attempt }, 'order-full');
}

/**
 * POST { orderToken }: the client picks the full (or recommended) version from the brief's quote.
 *   1. choose_full (SQL, row locks): stage brief + an offered job -> stage full_build, job 'awaiting_first' while a slot
 *      is free, else 'queued'. A repeat answers the current state; otherwise 409 wrong_stage / no_offer (also on
 *      an order whose plan is not 'basic', 0036), or 409 busy
 *      while the $39 approval's capture (or a release) is in flight (0033), so a choice never strands a capture.
 *   2. The $24 hold is released (releaseForFull); the owner hears of it (alert full_chosen, deduped per order).
 *   3. awaiting_first: { state, payUrl } with the first half's Checkout page (halfUrl, _shared/path2Pay.ts). queued:
 *      { state, eta } (nothing is charged until the owner starts the job). awaiting_second (the owner's "ready", Task 8):
 *      { state, payUrl } with the second half's page, a new one when the emailed one expired. Any other state: { state }.
 *      payUrl is null when the page cannot be made just now (payUrlOrNull).
 */
export function makeHandler(deps: Deps) {
  return endpoint('order-full', async (req, origin) => {
    const copy = req.clone();
    const o = await orderFromRequest(deps, req, origin);
    if (o instanceof Response) return o;
    const token = String((await readJson(copy))?.orderToken ?? '');
    const state = await deps.db.chooseFull(o.id);
    if (state === 'wrong_stage' || state === 'no_offer' || state === 'busy') return json({ error: state }, 409, origin);

    await releaseForFull(deps, o.id);
    if (state === 'awaiting_first' || state === 'queued') await alertForOrder(deps, o.id, 'full_chosen', RESOLVED_BY.full_chosen);

    const job = await deps.db.path2Job(o.id);
    if (!job) throw new Error('no_job');
    if (state === 'awaiting_first' || state === 'awaiting_second') {
      const half = state === 'awaiting_first' ? 'first' : 'second';
      return json({ state, payUrl: await payUrlOrNull(deps, o, job, half, orderLink(token)) }, 200, origin);
    }
    if (state === 'queued') return json({ state, eta: job.eta }, 200, origin);
    return json({ state }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
