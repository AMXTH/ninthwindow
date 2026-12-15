import { endpoint, json, readJson } from '../_shared/http.ts';
import { dbFromEnv, type Deps, type OrderRow } from '../_shared/db.ts';
import { payUrlOrNull } from '../_shared/path2Pay.ts';
import { releaseHold } from '../_shared/release.ts';
import { alertForOrder, raiseAlert, RESOLVED_BY } from '../_shared/alerts.ts';
import { createStripe, type Stripe } from '../_shared/stripe.ts';
import { orderFromRequest } from '../_shared/orderAccess.ts';
import { orderLink } from '../_shared/orders.ts';
import { path2StoppedAt } from '../_shared/timeline.ts';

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

/** Expires a Checkout page so it can no longer be paid, trying once more on a failure. False when it still failed. */
async function expireWithRetry(stripe: Stripe, sessionId: string): Promise<boolean> {
  for (let i = 0; i < 2; i++) {
    try {
      await stripe.expireCheckoutSession(sessionId);
      return true;
    } catch {
      console.warn('path2_expire_failed', i + 1);
    }
  }
  return false;
}

/**
 * The client ends the full build at any point after the start (0038: in_progress, awaiting_second or finishing) and gets
 * the work as it is; what they have paid is not refunded. `from` is the job state the client's page showed (400
 * bad_request without one).
 *   1. At awaiting_second the second half's Checkout page is read first: while it is complete or paid (the webhook not
 *      in yet), 409 changed, so a client who just paid is never stopped. A page that cannot be read just now does not
 *      block the stop (a payment that lands after it rings refund_needed, below).
 *   2. path2_stop(order, from) moves the job to stopped (stopped_from: where) and the order to stage complete; a job no
 *      longer in `from` (the second half paid, the halfway check sent, the app delivered meanwhile) answers 409 changed,
 *      nothing written, and the page refreshes before the client decides again.
 *   3. An unpaid second half's Checkout page is then expired, with one retry (read after the stop, so a page made
 *      meanwhile is the one expired; setPath2Session saves no new page on a stopped job).
 *   4. The owner is alerted (path2_stopped, "Client stopped the build: #n — send them what's built so far (stopped …)",
 *      once per order; "— pay link may still be open" when the expire failed twice).
 * A payment that lands anyway finds the job stopped: the webhook's path2_paid_unexpected and refund_needed.
 * 200 { state: 'stopped' } (also on a repeat); 409 changed, wrong_state (before the start: queued or awaiting_first,
 * which the owner cancels; or ended), no_job.
 */
async function stopBuild(deps: Deps, o: OrderRow, from: string, origin: string | null): Promise<Response> {
  const stripe = createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', deps.fetch);
  if (from === 'awaiting_second') {
    const before = await deps.db.path2Job(o.id);
    if (before?.state === 'awaiting_second' && before.secondSession) {
      const page = await stripe.retrieveCheckoutSession(before.secondSession).catch(() => {
        console.warn('path2_session_read_failed');
        return null;
      });
      if (page?.status === 'complete' || page?.payment_status === 'paid') return json({ error: 'changed' }, 409, origin);
    }
  }
  const out = await deps.db.path2Stop(o.id, from);
  if (out === 'changed' || out === 'wrong_state' || out === 'no_job') return json({ error: out }, 409, origin);
  if (out === 'stopped') {
    const after = await deps.db.path2Job(o.id);
    const linkOpen = after?.secondSession && !after.secondPaidAt ? !(await expireWithRetry(stripe, after.secondSession)) : false;
    const at = path2StoppedAt(after?.stoppedFrom);
    try {
      await raiseAlert(deps, {
        orderId: o.id, kind: 'path2_stopped', dedupeKey: `path2_stopped:${o.id}`, order: { number: o.number, plan: o.plan },
        title: `Client stopped the build: #${o.number} — send them what's built so far` + (at ? ` (stopped ${at})` : '')
          + (linkOpen ? ' — pay link may still be open' : ''),
      });
    } catch {
      console.warn('alert_failed', 'path2_stopped');
    }
  }
  return json({ state: 'stopped' }, 200, origin);
}

/**
 * POST { orderToken, action: 'stop', from }: the client stops the build (stopBuild); from is the job state their page
 * showed. Any other action, or no from: 400 bad_request.
 * POST { orderToken }: the client picks the full (or recommended) version from the brief's quote.
 *   1. choose_full (SQL, row locks): stage brief + an offered job -> stage full_build, job 'awaiting_first' while a slot
 *      is free, else 'queued'. A repeat answers the current state; otherwise 409 wrong_stage / no_offer (also on
 *      an order whose plan is not 'basic', 0036), or 409 busy
 *      while the $39 approval's capture (or a release) is in flight (0033), so a choice never strands a capture.
 *   2. The $24 hold is released (releaseForFull); the owner hears of it (alert full_chosen, deduped per order).
 *   3. awaiting_first: { state, payUrl } with the first half's Checkout page (halfUrl, _shared/path2Pay.ts). queued:
 *      { state, eta } (nothing is charged until the owner starts the job). awaiting_second (the owner's halfway
 *      check, 0038): { state, payUrl } with the second half's page, a new one when the emailed one expired. Any other
 *      state (in_progress, finishing, complete, stopped, cancelled): { state }.
 *      payUrl is null when the page cannot be made just now (payUrlOrNull).
 */
export function makeHandler(deps: Deps) {
  return endpoint('order-full', async (req, origin) => {
    const copy = req.clone();
    const o = await orderFromRequest(deps, req, origin);
    if (o instanceof Response) return o;
    const b = await readJson(copy);
    const token = String(b?.orderToken ?? '');
    if (b?.action !== undefined) {
      if (b.action !== 'stop' || typeof b.from !== 'string' || !b.from) return json({ error: 'bad_request' }, 400, origin);
      return stopBuild(deps, o, b.from, origin);
    }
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
