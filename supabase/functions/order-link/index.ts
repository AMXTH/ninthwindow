import { clientIp, endpoint, json, readJson } from '../_shared/http.ts';
import { rateLimit } from '../_shared/guard.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { hasTokenSecret, orderToken } from '../_shared/orderToken.ts';

/** A Stripe Checkout Session id: `cs_` then letters, digits and underscores, at most 255 characters in all. */
const SESSION_ID = /^cs_[A-Za-z0-9_]{1,252}$/;
/** How long after the order is made the Paid screen may still fetch its link (the session id sits in the browser's
 * history; the email carries the link for good). */
const WINDOW_MS = 2 * 3600_000;

/**
 * POST { sessionId } -> { orderToken } for the order that Checkout Session created, so the Paid screen (success_url
 * `#paid-{CHECKOUT_SESSION_ID}`) can open the order page without waiting for the email. The token is re-derived
 * (HMAC, orderToken.ts) exactly as the webhook derived the emailed one; nothing new is stored.
 *
 * 404 not_yet until the webhook has made the order; 410 expired 2 h after it was made (the email has the link).
 * The session id works like a bearer secret here: it is never logged, and neither is the token.
 */
export function makeHandler(deps: Deps) {
  return endpoint('order-link', async (req, origin) => {
    if (!(await rateLimit(deps.db, `order-link:${clientIp(req)}`, 30, 60, deps.now))) return json({ error: 'rate_limited' }, 429, origin);
    const b = await readJson(req);
    const sessionId = b?.sessionId;
    if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return json({ error: 'bad_request' }, 400, origin);
    const secret = deps.env('ORDER_TOKEN_SECRET');
    if (!hasTokenSecret(secret)) {
      console.error('order_link_failed', 'no_token_secret');
      return json({ error: 'server_error' }, 500, origin);
    }
    const o = await deps.db.findOrderBySessionId(sessionId);
    if (!o) return json({ error: 'not_yet' }, 404, origin);
    const made = Date.parse(o.created_at ?? '');
    if (!Number.isFinite(made) || deps.now().getTime() - made > WINDOW_MS) return json({ error: 'expired' }, 410, origin);
    return json({ orderToken: await orderToken(secret, sessionId) }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
