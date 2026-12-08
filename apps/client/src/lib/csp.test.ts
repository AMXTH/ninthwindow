import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy } from './csp.ts';

const directives = (p: string) => Object.fromEntries(p.split('; ').map((d) => { const [k, ...v] = d.split(' '); return [k, v]; }));

describe('contentSecurityPolicy', () => {
  const prod = directives(contentSecurityPolicy({
    VITE_FUNCTIONS_URL: 'https://abc.supabase.co/functions/v1', VITE_SUPABASE_URL: 'https://abc.supabase.co',
  }, { dev: false }));

  it('allows self, the functions and storage origins, Turnstile and Stripe, and nothing inline for scripts', () => {
    expect(prod['default-src']).toEqual(["'self'"]);
    // Stripe's documented CSP for Stripe.js and 3-D Secure, plus m.stripe.network (used by some Stripe flows)
    expect(prod['script-src']).toEqual(["'self'", 'https://challenges.cloudflare.com', 'https://js.stripe.com', 'https://*.js.stripe.com']);
    expect(prod['frame-src']).toEqual(['https://challenges.cloudflare.com', 'https://js.stripe.com', 'https://*.js.stripe.com',
      'https://hooks.stripe.com', 'https://m.stripe.network']);
    expect(prod['connect-src']).toEqual(["'self'", 'https://abc.supabase.co', 'https://api.stripe.com']);
    expect(prod['img-src']).toEqual(["'self'", 'data:', 'blob:', 'https://abc.supabase.co']);
    expect(prod['font-src']).toEqual(["'self'"]);
    expect(prod['object-src']).toEqual(["'none'"]);
    expect(prod['base-uri']).toEqual(["'self'"]);
    expect(JSON.stringify(prod)).not.toContain('unsafe-eval');
    expect(prod['script-src']).not.toContain("'unsafe-inline'");
    expect(JSON.stringify(prod)).not.toContain('api.github.com');
    expect(JSON.stringify(prod)).not.toContain('fonts.googleapis.com');
  });

  it('lists a functions host on another origin separately', () => {
    const p = directives(contentSecurityPolicy({ VITE_FUNCTIONS_URL: 'https://fn.test/functions/v1', VITE_SUPABASE_URL: 'https://storage.test' }, { dev: false }));
    expect(p['connect-src']).toEqual(["'self'", 'https://fn.test', 'https://storage.test', 'https://api.stripe.com']);
  });

  it('adds api.github.com only for the dev tools build', () => {
    const p = directives(contentSecurityPolicy({
      VITE_FUNCTIONS_URL: 'https://abc.supabase.co/functions/v1', VITE_SUPABASE_URL: 'https://abc.supabase.co', VITE_DEVTOOLS: '1',
    }, { dev: false }));
    expect(p['connect-src']).toContain('https://api.github.com');
  });

  it("the dev server gets the inline scripts and styles Vite's client needs", () => {
    const p = directives(contentSecurityPolicy({}, { dev: true }));
    expect(p['script-src']).toContain("'unsafe-inline'");
    expect(p['style-src']).toContain("'unsafe-inline'");
    expect(p['connect-src']).toContain('ws:');
  });

  it('a production build needs the functions and Supabase URLs (the dev server does not)', () => {
    expect(() => contentSecurityPolicy({ VITE_SUPABASE_URL: 'https://abc.supabase.co' }, { dev: false })).toThrow(/VITE_FUNCTIONS_URL/);
    expect(() => contentSecurityPolicy({ VITE_FUNCTIONS_URL: 'https://abc.supabase.co/functions/v1' }, { dev: false })).toThrow(/VITE_SUPABASE_URL/);
    expect(() => contentSecurityPolicy({}, { dev: true })).not.toThrow();
  });

  it('refuses a value that is not a plain https origin rather than writing it into the policy', () => {
    expect(() => contentSecurityPolicy({ VITE_SUPABASE_URL: "https://x.test; script-src 'unsafe-inline'" }, { dev: false })).toThrow();
    expect(() => contentSecurityPolicy({ VITE_FUNCTIONS_URL: 'javascript:alert(1)' }, { dev: false })).toThrow();
  });

  describe('the Floor', () => {
    const env = { VITE_FUNCTIONS_URL: 'https://fn.test/functions/v1', VITE_SUPABASE_URL: 'https://abc.supabase.co' };
    const floor = directives(contentSecurityPolicy(env, { dev: false, app: 'floor' }));

    it('connects to Supabase (sign-in) and always to api.github.com (its Dev tools are always on)', () => {
      expect(floor['connect-src']).toEqual(["'self'", 'https://fn.test', 'https://abc.supabase.co', 'https://api.stripe.com', 'https://api.github.com']);
      expect(floor['img-src']).toContain('https://abc.supabase.co');
    });

    it("leaves the client's policy as it was: no api.github.com without VITE_DEVTOOLS", () => {
      expect(contentSecurityPolicy(env, { dev: false, app: 'client' })).toBe(contentSecurityPolicy(env, { dev: false }));
      expect(contentSecurityPolicy(env, { dev: false })).not.toContain('api.github.com');
    });

    it('still needs the functions and Supabase URLs for a production build', () => {
      expect(() => contentSecurityPolicy({ VITE_FUNCTIONS_URL: env.VITE_FUNCTIONS_URL }, { dev: false, app: 'floor' })).toThrow(/VITE_SUPABASE_URL/);
    });
  });
});
