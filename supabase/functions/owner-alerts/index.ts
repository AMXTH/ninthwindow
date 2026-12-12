import { endpoint, json, readJson } from '../_shared/http.ts';
import { dbFromEnv, type AlertKind, type Deps } from '../_shared/db.ts';
import { requireOwner } from '../_shared/owner.ts';
import { ALERT_STYLE, raiseAlert } from '../_shared/alerts.ts';

/**
 * POST (owner only), one of:
 *   { dismiss: id }  dismisses that alert -> { dismissed: boolean } (false: unknown or already dismissed). Done on an open
 *                    preview_refund alert first records the order's $20 as refunded (set_preview_refund 'refunded').
 *   { test: kind }   raises a test alert titled "Test: <kind>" that plays that kind's sound (the owner's setting or the
 *                    default), deduped on test:<now ms>, with no order -> { outcome } as raiseAlert answers
 * 400 bad_request for anything else. Alerts carry the kind only: no names, emails or phones.
 */
export function makeHandler(deps: Deps) {
  return endpoint('owner-alerts', async (req, origin) => {
    const owner = await requireOwner(deps, req, origin);
    if (owner instanceof Response) return owner;

    const b = await readJson(req);
    const bad = () => json({ error: 'bad_request' }, 400, origin);
    if (!b || (b.dismiss === undefined) === (b.test === undefined)) return bad();
    if (b.dismiss !== undefined) {
      if (typeof b.dismiss !== 'number' || !Number.isSafeInteger(b.dismiss) || b.dismiss < 1) return bad();
      // Done on "Refund the $20 in Stripe" (plan 3a-3 §5): the $20 is recorded as refunded first, so a failure leaves the
      // row open to tap again, and a later Cancel and refund never refunds it twice
      const id = b.dismiss;
      const a = (await deps.db.listOpenAlerts()).find((x) => x.id === id);
      if (a?.kind === 'preview_refund' && a.order_id) await deps.db.setPreviewRefund(a.order_id, 'refunded');
      return json({ dismissed: await deps.db.dismissAlert(id) }, 200, origin);
    }
    if (typeof b.test !== 'string' || !Object.hasOwn(ALERT_STYLE, b.test)) return bad();
    const kind = b.test as AlertKind;
    const outcome = await raiseAlert(deps, {
      orderId: null, kind: 'test', dedupeKey: `test:${deps.now().getTime()}`, order: null, title: `Test: ${kind}`, soundKind: kind,
    });
    return json({ outcome }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
