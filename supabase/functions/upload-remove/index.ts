import { hashToken } from '../_shared/tokens.ts';
import { clientIp, endpoint, json, readJson } from '../_shared/http.ts';
import { rateLimit } from '../_shared/guard.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';

/** The only shape upload-url issues: drafts/<uuid>/<n>.jpg. */
const PATH = /^drafts\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/\d{1,4}\.jpg$/;

/**
 * Removes one reference photo from a draft: `{resumeToken, path}` -> `{removed}`. The resume token is the credential
 * (no Turnstile, like the order functions); rate limited per IP. The path leaves drafts.uploads atomically (SQL
 * remove_upload), then the stored object is deleted. A path under this draft's folder that is no longer listed (a retry
 * after a storage failure or a lost answer) still has its object deleted, so the photo is really gone.
 */
export function makeHandler(deps: Deps) {
  return endpoint('upload-remove', async (req, origin) => {
    if (!(await rateLimit(deps.db, `upload-remove:${clientIp(req)}`, 30, 60, deps.now))) {
      return json({ error: 'rate_limited' }, 429, origin);
    }
    const b = await readJson(req);
    if (!b || typeof b.resumeToken !== 'string' || !b.resumeToken || typeof b.path !== 'string' || !PATH.test(b.path)) {
      return json({ error: 'bad_request' }, 400, origin);
    }
    const path = b.path;
    const d = await deps.db.findDraftByHash(await hashToken(b.resumeToken));
    if (!d) return json({ error: 'not_found' }, 404, origin);
    if (new Date(d.expires_at) <= deps.now()) return json({ error: 'expired' }, 410, origin);
    if (!path.startsWith(`drafts/${d.id}/`)) return json({ error: 'not_found' }, 404, origin);

    const removed = await deps.db.removeUpload(d.id, path);
    await deps.db.deleteUploadObject(path);
    return json({ removed }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
