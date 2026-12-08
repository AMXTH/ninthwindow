import { clientIp, endpoint, json } from '../_shared/http.ts';
import { rateLimit } from '../_shared/guard.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';

/**
 * GET -> 200 {ok:true} when the database answers (db.ping), otherwise 503 {ok:false}. For the uptime checker
 * (docs/setup-business-app.md step 3): it also keeps the free database awake. Public, no CORS needed, rate limited per IP
 * (120 a minute). HEAD is answered like GET with no body. Answers carry no detail; a failure logs only a reason code.
 */
export function makeHandler(deps: Deps) {
  const get = endpoint('health', async (req) => {
    try {
      if (!(await rateLimit(deps.db, `health:${clientIp(req)}`, 120, 60, deps.now))) return json({ error: 'rate_limited' }, 429);
      await deps.db.ping();
      return json({ ok: true });
    } catch {
      console.error('health_db_unreachable');
      return json({ ok: false }, 503);
    }
  }, { get: true });
  // Uptime checkers often default to HEAD: answer it like GET (same status), without a body.
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'HEAD') return get(req);
    const res = await get(new Request(req.url, { method: 'GET', headers: req.headers }));
    return new Response(null, { status: res.status, headers: res.headers });
  };
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
