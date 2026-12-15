import type { Deps, OrderRow, Path2Job } from './db.ts';
import { createStripe, StripeError } from './stripe.ts';
import { hasTokenSecret, orderToken } from './orderToken.ts';
import { orderLink, SITE } from './orders.ts';

export type Half = 'first' | 'second';

/** What a half costs: the first is the quote's half (rounded up to the dollar), the second the rest of the total. */
export const halfDue = (job: Pick<Path2Job, 'quote'>, half: Half) =>
  half === 'first' ? job.quote.halfCents : job.quote.totalCents - job.quote.halfCents;

/**
 * The client's order page, from the token derived from their Checkout session (as the brief email makes it); the site
 * when it cannot be made (no ORDER_TOKEN_SECRET, or no session on the order).
 */
export async function clientLink(deps: Deps, o: OrderRow): Promise<string> {
  const secret = deps.env('ORDER_TOKEN_SECRET');
  if (!hasTokenSecret(secret) || !o.stripe_session_id) return SITE;
  return orderLink(await orderToken(secret, o.stripe_session_id));
}

/**
 * A half's Checkout page. The job's saved session for that half while it is open; none once it is paid (the webhook moves
 * the job on); a new one when there is none yet or it expired. The Idempotency-Key path2-<half>-<job>-<previous session>
 * makes two calls at once create the same session, and setPath2Session saves it only over the session the call saw, so
 * a double tap never makes a second session (Review Focus 2). `back` is where Checkout returns the client: their order page.
 * Throws on a Stripe failure (see payUrlOrNull).
 */
export async function halfUrl(deps: Deps, o: OrderRow, job: Path2Job, half: Half, back: string): Promise<string | null> {
  const stripe = createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', deps.fetch);
  const prev = half === 'first' ? job.firstSession : job.secondSession;
  if (prev) {
    const s = await stripe.retrieveCheckoutSession(prev);
    if (s.status === 'open' && s.url) return s.url;
    if (s.status !== 'expired') return null; // complete: paid, the webhook moves the job on
  }
  const meta = { kind: 'path2_half', half, orderId: o.id };
  const title = job.quote.kind === 'recommended' ? 'The recommended version' : 'The full version';
  const session = await stripe.createCheckoutSession({
    mode: 'payment',
    payment_method_types: ['card'],
    ...(o.stripe_customer ? { customer: o.stripe_customer } : { customer_email: o.client_email }),
    line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: halfDue(job, half), product_data: { name: `${title}: ${half} half` } } }],
    payment_intent_data: { metadata: meta },
    metadata: meta,
    success_url: back,
    cancel_url: back,
  }, `path2-${half}-${job.id}-${prev ?? 'new'}`);
  if (typeof session?.url !== 'string' || !session.url.startsWith('https://')) throw new Error('stripe_no_url');
  if (await deps.db.setPath2Session(o.id, half, session.id, prev)) return session.url;
  // another call saved first: with the same key it saved this same session; otherwise show the one it saved
  const now = await deps.db.path2Job(o.id);
  const saved = half === 'first' ? now?.firstSession : now?.secondSession;
  if (saved === session.id) return session.url;
  if (!saved) return null;
  const s = await stripe.retrieveCheckoutSession(saved);
  return s.status === 'open' ? s.url ?? null : null;
}

/**
 * halfUrl, but never throwing: the state change is already made, so a page that cannot be made just now (Stripe down, no
 * url, or 409 idempotency_key_in_use while a call at once is still creating it) answers null and the order page offers
 * the Pay button, which asks again. Logs a reason code, never the error message.
 */
export async function payUrlOrNull(deps: Deps, o: OrderRow, job: Path2Job, half: Half, back: string): Promise<string | null> {
  try {
    return await halfUrl(deps, o, job, half, back);
  } catch (e) {
    const reason = e instanceof StripeError ? (e.code === 'idempotency_key_in_use' ? 'in_flight' : `stripe_${e.status}`)
      : e instanceof Error && e.message === 'stripe_no_url' ? 'no_url' : 'error';
    console.warn(`${half}_session_failed`, reason);
    return null;
  }
}
