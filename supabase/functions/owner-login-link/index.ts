import { clientIp, endpoint, json } from '../_shared/http.ts';
import { rateLimit } from '../_shared/guard.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';

const REDIRECT = 'https://ninthwindow.app/floor/';

/**
 * POST {} -> 200 { sent: true }, always. Recovery for the owner's sign-in (passkey lost or not yet made): asks Supabase
 * Auth to email a sign-in link to OWNER_EMAIL, an address set on the server. The body is never read, so nobody can
 * choose the address, and the answer is the same whether or not anything was sent, so a stranger learns nothing.
 * `create_user: false` means Supabase sends nothing unless that account was invited (docs/setup-business-app.md step 5).
 *
 * 429 over 3 per 10 minutes per IP or 6 per hour in all. The IP is checked first so one noisy address cannot use up the
 * shared allowance. Failures log only `owner_link_failed` and a reason code.
 */
export function makeHandler(deps: Deps) {
  return endpoint('owner-login-link', async (req, origin) => {
    if (!(await rateLimit(deps.db, `ownerlink:${clientIp(req)}`, 3, 600, deps.now))) return json({ error: 'rate_limited' }, 429, origin);
    if (!(await rateLimit(deps.db, 'ownerlink:all', 6, 3600, deps.now))) return json({ error: 'rate_limited' }, 429, origin);

    const email = deps.env('OWNER_EMAIL');
    const url = deps.env('SUPABASE_URL');
    const anon = deps.env('SUPABASE_ANON_KEY');
    if (!email || !url || !anon) {
      console.error('owner_link_failed', 'not_configured');
      return json({ sent: true }, 200, origin);
    }
    try {
      // GoTrue reads the redirect from the query string; the same value in the body is what the plan specifies.
      const res = await deps.fetch(`${url.replace(/\/+$/, '')}/auth/v1/otp?redirect_to=${encodeURIComponent(REDIRECT)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', apikey: anon },
        body: JSON.stringify({ email, create_user: false, options: { email_redirect_to: REDIRECT } }),
      });
      if (!res.ok) console.error('owner_link_failed', `status_${res.status}`);
    } catch {
      console.error('owner_link_failed', 'network');
    }
    return json({ sent: true }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
