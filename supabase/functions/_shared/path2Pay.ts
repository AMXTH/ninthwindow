import { type Deps, type OrderRow, type Path2Job, path2LinesOk, path2LinkOk } from './db.ts';
import { createStripe, StripeError } from './stripe.ts';
import { hasTokenSecret, orderToken } from './orderToken.ts';
import { orderLink, SITE } from './orders.ts';

export type Half = 'first' | 'second';

/** The owner's link (the halfway preview, the finished app), trimmed: https, at most 500 characters, no spaces (SQL
 * path2_link_ok, 0038). Null when it is not one. */
export function readLink(raw: unknown): string | null {
  const u = typeof raw === 'string' ? raw.trim() : '';
  if (!path2LinkOk(u)) return null;
  try {
    return new URL(u).protocol === 'https:' ? u : null;
  } catch {
    return null;
  }
}

/** The owner's plain-text list (the halfway check's built and left), one item a line: each line trimmed, blank lines
 * dropped; 1 to 10 lines of at most 160 characters (SQL path2_lines_ok, 0038). Null when it is not one. */
export function readLines(raw: unknown): string[] | null {
  if (typeof raw !== 'string') return null;
  const items = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return path2LinesOk(items) ? items : null;
}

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
 * a double tap never makes a second saved session (Review Focus 2). A Stripe error on that key (which Stripe replays for
 * 24 hours) is retried once under <key>-m<minute>: a call a minute later asks Stripe again. Two calls in different
 * minutes may each make a session, but only the one setPath2Session saved is ever shown; the other is never paid. `back` is where Checkout returns the client: their order page.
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
  const params = {
    mode: 'payment',
    payment_method_types: ['card'],
    ...(o.stripe_customer ? { customer: o.stripe_customer } : { customer_email: o.client_email }),
    line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: halfDue(job, half), product_data: { name: `${title}: ${half} half` } } }],
    payment_intent_data: { metadata: meta },
    metadata: meta,
    success_url: back,
    cancel_url: back,
  };
  const key = `path2-${half}-${job.id}-${prev ?? 'new'}`;
  let session;
  try {
    session = await stripe.createCheckoutSession(params, key);
  } catch (e) {
    // Stripe replays a key's failed answer for 24 hours: try once more under the key of this minute, so the Pay button
    // works again within a minute of Stripe recovering. Calls within the same minute share that key (one session); a
    // session made under another minute's key is only shown if setPath2Session saved it (below). Not for a key in use.
    if (!(e instanceof StripeError) || e.code === 'idempotency_key_in_use') throw e;
    session = await stripe.createCheckoutSession(params, `${key}-m${Math.floor(deps.now().getTime() / 60_000)}`);
  }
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
