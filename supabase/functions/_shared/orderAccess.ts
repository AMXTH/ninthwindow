import { hashToken } from './tokens.ts';
import { json, readJson } from './http.ts';
import { rateLimit } from './guard.ts';
import type { Deps, OrderRow } from './db.ts';
import { StripeError } from './stripe.ts';

/** order-view, order-approve, order-decline and order-full share one budget per order token: 30 calls a minute. */
export const ORDER_RATE_MAX = 30;

/**
 * Reads `{ orderToken }`, rate-limits on the token's SHA-256 hash (never the raw token) and loads the order by that hash.
 * No Turnstile: the 256-bit order token is the credential. Returns the order, or the error response to send.
 */
export async function orderFromRequest(deps: Deps, req: Request, origin: string | null): Promise<OrderRow | Response> {
  const b = await readJson(req);
  if (!b || typeof b.orderToken !== 'string' || !b.orderToken || b.orderToken.length > 128) {
    return json({ error: 'bad_request' }, 400, origin);
  }
  const hash = await hashToken(b.orderToken);
  if (!(await rateLimit(deps.db, `order:${hash}`, ORDER_RATE_MAX, 60, deps.now))) return json({ error: 'rate_limited' }, 429, origin);
  const o = await deps.db.findOrderByTokenHash(hash);
  return o ?? json({ error: 'not_found' }, 404, origin);
}

/** A content-free reason for logs and events: Stripe's status and code, never ids, bodies or card data. */
export function stripeReason(e: unknown): string {
  return e instanceof StripeError ? e.message : 'network_error';
}
