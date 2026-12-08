import type { Deps } from './db.ts';
import { json } from './http.ts';
import { rateLimit } from './guard.ts';

const BEARER = /^Bearer ([^\s]+)$/;

/**
 * The check every owner function starts with. Asks Supabase Auth who the bearer token belongs to and lets only the
 * account whose id is exactly OWNER_USER_ID through. Fails closed: anything unexpected is a refusal.
 *
 *  401 signed_out   no/odd Authorization header, Supabase says the token is not valid, or its answer has no string id
 *  403 not_owner    a valid account that is not the owner
 *  429 rate_limited the owner's own 120/min allowance (a stranger cannot spend it: they are refused before it)
 *  500 server_error OWNER_USER_ID or the Supabase settings are not set, or Supabase Auth did not answer within 5 s
 *
 * CORS: only passes `origin` to `json`; the calling `endpoint` already answers preflight. Never logs the token or id.
 */
export async function requireOwner(deps: Deps, req: Request, origin: string | null): Promise<{ userId: string } | Response> {
  const token = BEARER.exec(req.headers.get('authorization') ?? '')?.[1];
  if (!token) return json({ error: 'signed_out' }, 401, origin);

  const ownerId = deps.env('OWNER_USER_ID');
  const url = deps.env('SUPABASE_URL');
  const anon = deps.env('SUPABASE_ANON_KEY');
  if (!ownerId || !url || !anon) {
    console.error('require_owner_failed', 'not_configured');
    return json({ error: 'server_error' }, 500, origin);
  }

  let userId: unknown;
  try {
    const res = await deps.fetch(`${url.replace(/\/+$/, '')}/auth/v1/user`, {
      headers: { authorization: `Bearer ${token}`, apikey: anon },
      signal: AbortSignal.timeout(5000), // a hung Supabase Auth must not hold the function
    });
    if (res.ok) userId = (await res.json())?.id;
  } catch (e) {
    // Supabase did not answer in 5 s: our failure, not a sign-out. Anything else (network failure, a body that is not
    // JSON) is signed out, never a pass.
    if (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      console.error('require_owner_failed', 'timeout');
      return json({ error: 'server_error' }, 500, origin);
    }
    userId = undefined;
  }
  if (typeof userId !== 'string' || userId === '') return json({ error: 'signed_out' }, 401, origin);
  if (userId !== ownerId) return json({ error: 'not_owner' }, 403, origin);

  if (!(await rateLimit(deps.db, `owner:${userId}`, 120, 60, deps.now))) return json({ error: 'rate_limited' }, 429, origin);
  return { userId };
}
