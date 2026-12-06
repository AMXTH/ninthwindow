import { hashToken } from '../_shared/tokens.ts';
import { clientIp, endpoint, json, readJson } from '../_shared/http.ts';
import { rateLimit, verifyTurnstile } from '../_shared/guard.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { quote } from '../_shared/pricing.ts';
import { createStripe } from '../_shared/stripe.ts';
import { isPlan, readPrices, SITE } from '../_shared/orders.ts';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_NAME = 60;
export const FEE_LINE = 'NinthWindow brief fee — credited to your plan';

const hasCards = (summary: unknown) => {
  const c = (summary as { cards?: unknown } | null)?.cards;
  return Array.isArray(c) && c.length > 0;
};

export function makeHandler(deps: Deps) {
  return endpoint('checkout', async (req, origin) => {
    const ip = clientIp(req);
    if (!(await rateLimit(deps.db, `checkout:${ip}`, 10, 60, deps.now))) return json({ error: 'rate_limited' }, 429, origin);

    const b = await readJson(req);
    if (!b || typeof b.resumeToken !== 'string' || !b.resumeToken) return json({ error: 'bad_request' }, 400, origin);
    if (!isPlan(b.plan)) return json({ error: 'bad_plan' }, 400, origin);
    const email = typeof b.email === 'string' ? b.email.trim() : '';
    if (!email || email.length > 254 || !EMAIL_RE.test(email)) return json({ error: 'bad_email' }, 400, origin);
    // deno-lint-ignore no-control-regex
    const firstName = typeof b.firstName === 'string' ? b.firstName.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_NAME).trim() : '';
    if (!firstName) return json({ error: 'bad_name' }, 400, origin);

    if (!(await verifyTurnstile(String(b.turnstile ?? ''), ip, deps.env('TURNSTILE_SECRET') ?? '', deps.fetch))) {
      return json({ error: 'turnstile_failed' }, 403, origin);
    }
    const d = await deps.db.findDraftByHash(await hashToken(b.resumeToken));
    if (!d) return json({ error: 'not_found' }, 404, origin);
    if (new Date(d.expires_at) <= deps.now()) return json({ error: 'expired' }, 410, origin);
    if (!hasCards(d.summary)) return json({ error: 'no_summary' }, 409, origin);

    // Same rule as next_tier(): founding while paid_orders_count < settings.founding_limit, on one read of the row.
    const pricing = await deps.db.getPricing();
    const prices = readPrices(pricing.prices, pricing.foundingLimit);
    if (!prices) throw new Error('bad_prices');
    const q = quote(b.plan, pricing.paidOrdersCount, prices);

    const stripe = createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', deps.fetch);
    const session = await stripe.createCheckoutSession({
      mode: 'payment',
      payment_method_types: ['card'],
      customer_creation: 'always',
      customer_email: email,
      client_reference_id: d.id,
      line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: q.fee, product_data: { name: FEE_LINE } } }],
      payment_intent_data: { setup_future_usage: 'off_session', metadata: { draftId: d.id, kind: 'fee' } },
      // The webhook trusts these (signed by Stripe) and re-checks amount_total against fee.
      metadata: { draftId: d.id, plan: b.plan, tier: q.tier, fee: q.fee, total: q.total, hold: q.hold, firstName },
      success_url: `${SITE}/#paid`,
      cancel_url: `${SITE}/#plan`,
    });
    if (typeof session?.url !== 'string' || !session.url.startsWith('https://')) throw new Error('stripe_no_url');
    await deps.db.insertVisit('checkout', d.source ?? null).catch(() => {});
    return json({ url: session.url }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
