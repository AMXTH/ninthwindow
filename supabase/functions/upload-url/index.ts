import { hashToken } from '../_shared/tokens.ts';
import { clientIp, endpoint, json, readJson } from '../_shared/http.ts';
import { rateLimit, verifyTurnstile } from '../_shared/guard.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';

const MAX_UPLOADS = 10;
const PATH_RE = /\/(\d+)\.jpg$/;

export function makeHandler(deps: Deps) {
  return endpoint('upload-url', async (req, origin) => {
    const ip = clientIp(req);
    if (!(await rateLimit(deps.db, `upload:${ip}`, 30, 60, deps.now))) return json({ error: 'rate_limited' }, 429, origin);

    const b = await readJson(req);
    if (!b || typeof b.resumeToken !== 'string' || !b.resumeToken) return json({ error: 'bad_request' }, 400, origin);
    if (!(await verifyTurnstile(String(b.turnstile ?? ''), ip, deps.env('TURNSTILE_SECRET') ?? '', deps.fetch))) {
      return json({ error: 'turnstile_failed' }, 403, origin);
    }
    const count = b.count;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) return json({ error: 'bad_request' }, 400, origin);

    const hash = await hashToken(b.resumeToken);
    const d = await deps.db.findDraftByHash(hash);
    if (!d) return json({ error: 'not_found' }, 404, origin);
    if (new Date(d.expires_at) <= deps.now()) return json({ error: 'expired' }, 410, origin);

    const existing = Array.isArray(d.uploads) ? d.uploads : [];
    if (existing.length + count > MAX_UPLOADS) return json({ error: 'too_many_files' }, 409, origin);

    // Continue numbering after the highest index already issued for this draft.
    let next = 0;
    for (const u of existing) {
      const m = PATH_RE.exec(String((u as { path?: unknown })?.path ?? ''));
      if (m) next = Math.max(next, Number(m[1]) + 1);
    }
    const issued: { path: string; signedUrl: string }[] = [];
    for (let i = 0; i < count; i++) {
      const path = `drafts/${d.id}/${next + i}.jpg`;
      issued.push({ path, signedUrl: await deps.db.createSignedUploadUrl(path) });
    }
    await deps.db.updateDraft(hash, { uploads: [...existing, ...issued.map(({ path }) => ({ path }))] });
    return json({ urls: issued }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
