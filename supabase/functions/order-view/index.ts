import { endpoint, json } from '../_shared/http.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { orderFromRequest } from '../_shared/orderAccess.ts';

/** The stored summary's cards, field by field (never answersHash or anything else stored beside them). */
function cards(summary: unknown) {
  const list = (summary as { cards?: unknown } | null)?.cards;
  if (!Array.isArray(list)) return [];
  return list.filter((c) => c && typeof c === 'object').map((c) => ({
    key: String(c.key ?? ''), title: String(c.title ?? ''), text: String(c.text ?? ''), flagged: c.flagged === true,
    note: typeof c.note === 'string' ? c.note : '',
  }));
}

/**
 * POST { orderToken } -> the order page's view of one order. Nothing else: no email, Stripe ids, token hash or
 * other orders. confirmable: the order has a hold intent (Confirm your card can work). createdAt (ISO) lets the page say when the brief is due (created + 72 h). briefUrl is a 10-minute signed URL into the private `briefs` bucket, present only once a brief exists.
 */
export function makeHandler(deps: Deps) {
  return endpoint('order-view', async (req, origin) => {
    const o = await orderFromRequest(deps, req, origin);
    if (o instanceof Response) return o;
    const body: Record<string, unknown> = {
      number: o.number, firstName: o.first_name ?? '', stage: o.stage, paymentState: o.payment_state, plan: o.plan,
      feeCents: o.fee_cents, holdCents: o.hold_cents, holdExpiresAt: o.hold_expires_at, createdAt: o.created_at ?? null,
      summary: cards(o.summary),
      // a failed hold the client can finish with Confirm your card (hold-confirm needs the intent); never the id itself
      confirmable: o.hold_intent != null,
    };
    if (o.brief_path) {
      // a storage hiccup must not hide the order: the page shows it without the download link
      const url = await deps.db.createBriefUrl(o.brief_path).catch(() => null);
      if (url) body.briefUrl = url;
      else console.warn('brief_url_failed');
    }
    return json(body, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
