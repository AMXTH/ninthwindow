import { clientIp, endpoint, json } from '../_shared/http.ts';
import { rateLimit } from '../_shared/guard.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { PLANS, quoteNow } from '../_shared/orders.ts';

/**
 * GET or POST {} -> today's prices, exactly what checkout would charge (the same quoteNow): the tier, the brief fee
 * and the Clickable preview price and, per plan, the total and the hold (total - fee, as the fee is credited), and whether order-update texts are on. Public data, so no Turnstile; rate
 * limited per IP. Never cached (the tier changes when the founding limit is reached). Bad settings are a 500, so the
 * client never shows a guessed price.
 */
export function makeHandler(deps: Deps) {
  return endpoint('prices', async (req, origin) => {
    if (!(await rateLimit(deps.db, `prices:${clientIp(req)}`, 60, 60, deps.now))) return json({ error: 'rate_limited' }, 429, origin);
    const q = await quoteNow(deps.db);
    const plans: Record<string, { totalCents: number; holdCents: number }> = {};
    for (const plan of PLANS) {
      const { total, hold } = q(plan);
      plans[plan] = { totalCents: total, holdCents: hold };
    }
    const { tier, fee, preview } = q('starter');
    const { smsEnabled } = await deps.db.getOwnerSettings();
    return json({ tier, feeCents: fee, previewCents: preview, plans, smsEnabled }, 200, origin);
  }, { get: true });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
