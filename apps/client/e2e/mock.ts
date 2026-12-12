import type { Page, Route } from '@playwright/test';

export const FUNCTIONS = 'https://fn.test/functions/v1';
export const STORAGE = 'https://storage.test';
export const TOKEN = 'e2e-resume-token-AAAAAAAAAAAAAAAAAAAAAAAAAAAA';

/** What the `prices` function answers with the default settings (founding tier). */
export const FOUNDING_PRICES = {
  tier: 'founding', feeCents: 1500, previewCents: 2000,
  plans: { starter: { totalCents: 4900, holdCents: 3400 }, two_weeks: { totalCents: 9900, holdCents: 8400 },
    thirty_days: { totalCents: 14900, holdCents: 13400 } },
};

/**
 * Puts a draft on this phone (the persisted `nw-flow` state) before the app first loads, once per test: a reload keeps
 * whatever the app has written since.
 */
export async function seedFlow(page: Page, state: Record<string, unknown>) {
  await page.addInitScript((s) => {
    if (sessionStorage.getItem('e2e-seeded')) return;
    sessionStorage.setItem('e2e-seeded', '1');
    localStorage.setItem('nw-flow', JSON.stringify({ state: s, version: 1 }));
  }, { resumeToken: null, answers: {}, uploads: [], summary: null, roundsLeft: 3, plan: null, email: '', firstName: '', source: null, ...state });
}

/** A call the app made to a mocked function. */
export type Call = { name: string; body: Record<string, unknown> };
type Reply = { status?: number; json?: unknown } | 'abort';
type Handler = (body: Record<string, unknown>) => Reply | Promise<Reply>;

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type, authorization, apikey, x-upsert',
  'access-control-allow-methods': 'POST, PUT, OPTIONS',
};

/** Replaces Cloudflare Turnstile with a stub that answers every challenge with a fake token. */
const TURNSTILE_STUB = `
window.turnstile = {
  render(el, opts) { window.__ts = opts; return 'w1'; },
  execute() { const o = window.__ts; setTimeout(() => o && o.callback('e2e-turnstile-token'), 0); },
  reset() {},
};`;

/**
 * Replaces Stripe.js (js.stripe.com/v3) with a stub. `confirmCardPayment` records its arguments in
 * `window.__stripeCalls` and answers with `window.__stripeResult` (a held PaymentIntent unless a test sets an error).
 */
const STRIPE_STUB = `
window.__stripeCalls = [];
window.Stripe = function (key) {
  return {
    confirmCardPayment(clientSecret, data) {
      window.__stripeCalls.push({ key, clientSecret, data });
      return Promise.resolve(window.__stripeResult || { paymentIntent: { id: 'pi_hold_1', status: 'requires_capture' } });
    },
  };
};`;

/**
 * Mocks every edge function and the storage upload host. Defaults behave like a healthy backend; override one
 * function with `mock.on(name, handler)`. `mock.calls` records each call in order (Turnstile tokens included).
 */
export async function mockBackend(page: Page) {
  const calls: Call[] = [];
  const puts: { url: string; contentType: string | undefined; size: number }[] = [];
  let slot = 0;
  const handlers: Record<string, Handler> = {
    'draft-save': () => ({ json: { resumeToken: TOKEN, expiresAt: '2026-12-13T10:00:00.000Z' } }),
    'draft-resume': () => ({ status: 404, json: { error: 'not_found' } }),
    'upload-url': (b) => ({
      json: { urls: Array.from({ length: Number(b.count) }, () => {
        const path = `drafts/00000000-0000-0000-0000-0000000000e2/${slot++}.jpg`;
        return { path, signedUrl: `${STORAGE}/storage/v1/object/upload/sign/uploads/${path}?token=signed` };
      }) },
    }),
    'upload-remove': () => ({ json: { removed: true } }),
    track: () => ({ status: 204 }),
    prices: () => ({ json: FOUNDING_PRICES }),
  };

  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', (r) =>
    r.fulfill({ contentType: 'text/javascript', body: TURNSTILE_STUB }));

  // the built site carries a Content-Security-Policy meta: record anything it blocks
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__csp.push(`${e.effectiveDirective} ${e.blockedURI}`));
  });

  let stripeLoads = 0;
  await page.route('https://js.stripe.com/v3*', (r) => {
    stripeLoads++;
    return r.fulfill({ contentType: 'text/javascript', body: STRIPE_STUB });
  });

  await page.route(`${FUNCTIONS}/**`, async (route: Route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const name = new URL(req.url()).pathname.split('/').pop()!;
    const body = (req.postDataJSON() ?? {}) as Record<string, unknown>;
    calls.push({ name, body });
    const h = handlers[name];
    const reply = h ? await h(body) : { status: 404, json: { error: 'no_mock' } };
    if (reply === 'abort') return route.abort('internetdisconnected');
    return route.fulfill({
      status: reply.status ?? 200,
      headers: { ...cors, 'content-type': 'application/json' },
      body: reply.status === 204 ? '' : JSON.stringify(reply.json ?? {}),
    });
  });

  await page.route(`${STORAGE}/**`, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    puts.push({ url: req.url(), contentType: req.headers()['content-type'], size: req.postDataBuffer()?.length ?? 0 });
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: '{"Key":"x"}' });
  });

  return {
    calls,
    puts,
    /** What the page's Content-Security-Policy blocked so far (directive and URL). */
    cspViolations: () => page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []),
    /** How many times the page fetched Stripe.js. */
    stripeLoads: () => stripeLoads,
    on(name: string, h: Handler) { handlers[name] = h; },
    named: (name: string) => calls.filter((c) => c.name === name),
  };
}
