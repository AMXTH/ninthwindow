import { endpoint, json, readJson } from '../_shared/http.ts';
import { dbFromEnv, type Deps, type OrderRow, type Path2Job } from '../_shared/db.ts';
import { createStripe, StripeError } from '../_shared/stripe.ts';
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
 * The first half's Checkout page. The job's saved session while it is open; none once it is paid (the webhook moves the
 * job on); a new one when there is none yet or it expired. The Idempotency-Key path2-first-<job>-<previous session>
 * makes two calls at once create the same session, and setPath2Session saves it only over the session the call saw, so
 * a double tap never makes a second session (Review Focus 2).
 */
async function firstHalfUrl(deps: Deps, o: OrderRow, job: Path2Job, token: string): Promise<string | null> {
  const stripe = createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', deps.fetch);
  if (job.firstSession) {
    const s = await stripe.retrieveCheckoutSession(job.firstSession);
    if (s.status === 'open' && s.url) return s.url;
    if (s.status !== 'expired') return null; // complete: paid, the webhook moves the job on
  }
  const meta = { kind: 'path2_half', half: 'first', orderId: o.id };
  const title = job.quote.kind === 'recommended' ? 'The recommended version' : 'The full version';
  const session = await stripe.createCheckoutSession({
    mode: 'payment',
    payment_method_types: ['card'],
    ...(o.stripe_customer ? { customer: o.stripe_customer } : { customer_email: o.client_email }),
    line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: job.quote.halfCents, product_data: { name: `${title}: first half` } } }],
    payment_intent_data: { metadata: meta },
    metadata: meta,
    success_url: orderLink(token),
    cancel_url: orderLink(token),
  }, `path2-first-${job.id}-${job.firstSession ?? 'new'}`);
  if (typeof session?.url !== 'string' || !session.url.startsWith('https://')) throw new Error('stripe_no_url');
  if (await deps.db.setPath2Session(o.id, 'first', session.id, job.firstSession)) return session.url;
  // another call saved first: with the same key it saved this same session; otherwise show the one it saved
  const saved = (await deps.db.path2Job(o.id))?.firstSession;
  if (saved === session.id) return session.url;
  if (!saved) return null;
  const s = await stripe.retrieveCheckoutSession(saved);
  return s.status === 'open' ? s.url ?? null : null;
}

/**
 * firstHalfUrl, but never throwing: the choice is already made (choose_full committed), so a page that cannot be made
 * just now (Stripe down, no url, or 409 idempotency_key_in_use while a call at once is still creating it) answers null and
 * the order page offers Pay the first half, which asks again. Logs a reason code, never the error message.
 */
async function payUrlOrNull(deps: Deps, o: OrderRow, job: Path2Job, token: string): Promise<string | null> {
  try {
    return await firstHalfUrl(deps, o, job, token);
  } catch (e) {
    const reason = e instanceof StripeError ? (e.code === 'idempotency_key_in_use' ? 'in_flight' : `stripe_${e.status}`)
      : e instanceof Error && e.message === 'stripe_no_url' ? 'no_url' : 'error';
    console.warn('first_session_failed', reason);
    return null;
  }
}

/**
 * POST { orderToken }: the client picks the full (or recommended) version from the brief's quote.
 *   1. choose_full (SQL, row locks): stage brief + an offered job -> stage full_build, job 'awaiting_first' while a slot
 *      is free, else 'queued'. A repeat answers the current state; otherwise 409 wrong_stage / no_offer, or 409 busy
 *      while the $39 approval's capture (or a release) is in flight (0033), so a choice never strands a capture.
 *   2. The $24 hold is released (releaseForFull); the owner hears of it (alert full_chosen, deduped per order).
 *   3. awaiting_first: { state, payUrl } with the first half's Checkout page (firstHalfUrl). queued: { state, eta }
 *      (nothing is charged until the owner starts the job). Any later state: { state }. payUrl is null when the page cannot
 *      be made just now (payUrlOrNull).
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
    if (state === 'awaiting_first') return json({ state, payUrl: await payUrlOrNull(deps, o, job, token) }, 200, origin);
    if (state === 'queued') return json({ state, eta: job.eta }, 200, origin);
    return json({ state }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
