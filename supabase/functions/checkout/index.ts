import { hashToken } from '../_shared/tokens.ts';
import { clientIp, endpoint, json, readJson } from '../_shared/http.ts';
import { rateLimit, verifyTurnstile } from '../_shared/guard.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { createStripe } from '../_shared/stripe.ts';
import { isPlan, quoteNow, SITE } from '../_shared/orders.ts';
import { normaliseUsPhone, SMS_CONSENT_VERSION } from '../_shared/phone.ts';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_NAME = 60;
// Stripe lets a Checkout Session live 30 minutes to 24 hours. The session must end before the draft does, so a client
// cannot pay for a draft that the daily job has deleted (it would get no order): it expires at the draft's expiry or
// just under 24 h, whichever is sooner, and checkout refuses when fewer than 31 minutes remain (1 minute of slack).
const MIN_SESSION_SEC = 31 * 60;
const MAX_SESSION_SEC = 24 * 3600 - 60;
export const FEE_LINE = 'NinthWindow brief fee — credited to your plan';
export const PREVIEW_LINE = 'Clickable preview: a tappable sketch of your main screens';

/** The prices the client was shown (from `prices`) for its plan: checkout charges only if they are still today's. */
type Seen = { tier: string; feeCents: number; totalCents: number; previewCents: number | null };
const cents = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
function readSeen(v: unknown): Seen | null {
  const q = v as Partial<Seen> | null;
  if (!q || typeof q !== 'object' || typeof q.tier !== 'string' || !cents(q.feeCents) || !cents(q.totalCents)) return null;
  return { tier: q.tier, feeCents: q.feeCents, totalCents: q.totalCents, previewCents: cents(q.previewCents) ? q.previewCents : null };
}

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
    const seen = readSeen(b.quote);
    if (!seen) return json({ error: 'bad_quote' }, 400, origin);

    if (!(await verifyTurnstile(String(b.turnstile ?? ''), ip, deps.env('TURNSTILE_SECRET') ?? '', deps.fetch))) {
      return json({ error: 'turnstile_failed' }, 403, origin);
    }
    const d = await deps.db.findDraftByHash(await hashToken(b.resumeToken));
    if (!d) return json({ error: 'not_found' }, 404, origin);
    if (new Date(d.expires_at) <= deps.now()) return json({ error: 'expired' }, 410, origin);
    if (!hasCards(d.summary)) return json({ error: 'no_summary' }, 409, origin);
    const nowSec = Math.floor(deps.now().getTime() / 1000);
    const draftEndSec = Math.floor(new Date(d.expires_at).getTime() / 1000);
    if (draftEndSec - nowSec < MIN_SESSION_SEC) return json({ error: 'draft_expiring' }, 410, origin);
    const sessionEndSec = Math.min(draftEndSec, nowSec + MAX_SESSION_SEC);

    // Same rule as next_tier(), on one read of the settings row; `prices` shows the client exactly this (quoteNow).
    const q = (await quoteNow(deps.db))(b.plan);
    // The founding limit was reached or the owner changed prices since the client looked: never charge or hold an
    // amount the client was not shown (Stripe Checkout shows only the fee, not the hold).
    // The Clickable preview is bought only when the box is ticked; then the price shown for it must be today's too.
    const preview = b.preview === true ? q.preview : 0;
    if (seen.tier !== q.tier || seen.feeCents !== q.fee || seen.totalCents !== q.total || (preview > 0 && seen.previewCents !== preview)) {
      return json({ error: 'price_changed' }, 409, origin);
    }

    // Order-update texts: only when the owner has them on and the client ticked the box. A phone sent while they are off
    // is ignored. The consent (when, and which wording) is stored with the number; unticking clears an earlier one.
    let sms: { phone: string; consentAt: string } | null = null;
    if ((await deps.db.getOwnerSettings()).smsEnabled && b.smsConsent === true) {
      const phone = typeof b.phone === 'string' ? normaliseUsPhone(b.phone) : null;
      if (!phone) return json({ error: 'bad_phone' }, 400, origin);
      sms = { phone, consentAt: deps.now().toISOString() };
    }
    await deps.db.updateDraft(d.resume_hash, {
      phone: sms?.phone ?? null, sms_consent_at: sms?.consentAt ?? null, sms_consent_version: sms ? SMS_CONSENT_VERSION : null,
    });

    const stripe = createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', deps.fetch);
    const session = await stripe.createCheckoutSession({
      mode: 'payment',
      payment_method_types: ['card'],
      customer_creation: 'always',
      customer_email: email,
      client_reference_id: d.id,
      line_items: [
        { quantity: 1, price_data: { currency: 'usd', unit_amount: q.fee, product_data: { name: FEE_LINE } } },
        ...(preview > 0 ? [{ quantity: 1, price_data: { currency: 'usd', unit_amount: preview, product_data: { name: PREVIEW_LINE } } }] : []),
      ],
      payment_intent_data: { setup_future_usage: 'off_session', metadata: { draftId: d.id, kind: 'fee' } },
      // The webhook trusts these (signed by Stripe) and re-checks amount_total against fee + preview.
      metadata: { draftId: d.id, plan: b.plan, tier: q.tier, fee: q.fee, total: q.total, hold: q.hold, preview, firstName },
      expires_at: sessionEndSec,
      // Stripe puts the session id in place of the placeholder; the Paid screen asks order-link for the order page with it.
      success_url: `${SITE}/#paid-{CHECKOUT_SESSION_ID}`,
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
