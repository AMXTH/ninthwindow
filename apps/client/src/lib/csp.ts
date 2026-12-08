/**
 * The site's Content-Security-Policy, built from the build's env (vite.config.ts writes it into index.html as a
 * `<meta http-equiv>`; GitHub Pages cannot send headers). Pure, so it is unit tested.
 *
 * Allowed: this site; the edge functions host (VITE_FUNCTIONS_URL's origin) and the Supabase project origin
 * (VITE_SUPABASE_URL: the signed upload PUT, and images) for connect; Cloudflare Turnstile and Stripe.js for script
 * and frame, as Stripe documents it (js.stripe.com and *.js.stripe.com; hooks.stripe.com is the 3-D Secure frame;
 * m.stripe.network is framed by some Stripe flows); api.stripe.com for connect. A production build without the
 * functions or Supabase URL fails (the site could not work, and the policy would be wrong). Fonts are
 * self-hosted, so no font host. api.github.com only in a Dev tools build (VITE_DEVTOOLS=1), and always in the Floor
 * (`app: 'floor'`, the owner's app: its Dev tools are always on; it signs in with Supabase Auth on the Supabase origin,
 * already allowed for connect and images).
 * The dev server additionally allows inline scripts/styles and websockets, which Vite's client and React refresh need.
 */

type Env = Partial<Record<'VITE_FUNCTIONS_URL' | 'VITE_SUPABASE_URL' | 'VITE_DEVTOOLS', string>>;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The origin of a configured URL; anything but a plain https URL (or http on loopback, for a local stack) throws. */
function originOf(name: string, value: string | undefined): string | null {
  if (!value) return null;
  let u: URL;
  try { u = new URL(value); } catch { throw new Error(`${name} is not a URL`); }
  const ok = u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.has(u.hostname));
  if (!ok || /[\s;,'"]/.test(value)) throw new Error(`${name} must be an https URL`);
  return u.origin;
}

export function contentSecurityPolicy(env: Env, { dev, app = 'client' }: { dev: boolean; app?: 'client' | 'floor' }): string {
  const fn = originOf('VITE_FUNCTIONS_URL', env.VITE_FUNCTIONS_URL);
  const sb = originOf('VITE_SUPABASE_URL', env.VITE_SUPABASE_URL);
  if (!dev) {
    for (const [name, v] of [['VITE_FUNCTIONS_URL', fn], ['VITE_SUPABASE_URL', sb]] as const) {
      if (!v) throw new Error(`${name} is not set: the production build needs it (see .env.example)`);
    }
  }
  const uniq = (xs: (string | null | false | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))];
  const d: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': uniq(["'self'", dev && "'unsafe-inline'", 'https://challenges.cloudflare.com', 'https://js.stripe.com', 'https://*.js.stripe.com']),
    // React's style props go through the CSSOM (not blocked); 'unsafe-inline' is for inline styles the Turnstile and
    // Stripe widgets may set, and Vite's injected <style> tags in dev
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': uniq(["'self'", 'data:', 'blob:', sb]),
    'font-src': ["'self'"],
    'connect-src': uniq(["'self'", fn, sb, 'https://api.stripe.com', (app === 'floor' || env.VITE_DEVTOOLS === '1') && 'https://api.github.com', dev && 'ws:', dev && 'wss:']),
    'frame-src': ['https://challenges.cloudflare.com', 'https://js.stripe.com', 'https://*.js.stripe.com', 'https://hooks.stripe.com',
      'https://m.stripe.network'],
    'worker-src': ["'self'"],
    'manifest-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
  };
  return Object.entries(d).map(([k, v]) => `${k} ${v.join(' ')}`).join('; ');
}
