import { clientIp, endpoint, json, readJson } from '../_shared/http.ts';
import { rateLimit } from '../_shared/guard.ts';
import { dbFromEnv, type VisitKind } from '../_shared/db.ts';
import type { Deps } from '../_shared/db.ts';

// 'paid' is recorded only by the webhook, never by the client.
const CLIENT_KINDS: VisitKind[] = ['open', 'start', 'save', 'summary', 'checkout'];

export function makeHandler(deps: Deps) {
  return endpoint('track', async (req, origin) => {
    if (!(await rateLimit(deps.db, `track:${clientIp(req)}`, 60, 60, deps.now))) {
      return json({ error: 'rate_limited' }, 429, origin);
    }
    const b = await readJson(req);
    if (!b || !CLIENT_KINDS.includes(b.kind as VisitKind)) return json({ error: 'bad_request' }, 400, origin);
    const source = typeof b.source === 'string' ? b.source.slice(0, 64) : null;
    await deps.db.insertVisit(b.kind as VisitKind, source);
    return json(null, 204, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
