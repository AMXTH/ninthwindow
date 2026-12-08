import { endpoint, json, readJson } from '../_shared/http.ts';
import { dbFromEnv, type AlertKind, type Deps } from '../_shared/db.ts';
import { requireOwner } from '../_shared/owner.ts';
import { ALERT_STYLE, raiseAlert } from '../_shared/alerts.ts';

/**
 * POST (owner only), one of:
 *   { dismiss: id }  dismisses that alert -> { dismissed: boolean } (false: unknown or already dismissed)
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
      return json({ dismissed: await deps.db.dismissAlert(b.dismiss) }, 200, origin);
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
