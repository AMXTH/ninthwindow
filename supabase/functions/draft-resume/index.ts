import { hashToken } from '../../../packages/shared/src/tokens.ts';
import { clientIp, endpoint, json, readJson } from '../_shared/http.ts';
import { rateLimit } from '../_shared/guard.ts';
import { dbFromEnv } from '../_shared/db.ts';
import type { Deps } from '../draft-save/index.ts';

export function makeHandler(deps: Deps) {
  return endpoint(async (req, origin) => {
    if (!(await rateLimit(deps.db, `resume:${clientIp(req)}`, 30, 60, deps.now))) {
      return json({ error: 'rate_limited' }, 429, origin);
    }
    const b = await readJson(req);
    if (!b || typeof b.resumeToken !== 'string' || !b.resumeToken) return json({ error: 'bad_request' }, 400, origin);
    const d = await deps.db.findDraftByHash(await hashToken(b.resumeToken));
    if (!d) return json({ error: 'not_found' }, 404, origin);
    if (new Date(d.expires_at) <= deps.now()) return json({ error: 'expired' }, 410, origin);
    return json({ answers: d.answers, uploads: d.uploads, summary: d.summary, plan: d.plan, expiresAt: d.expires_at }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
