import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb } from '../_shared/db.ts';
import { hashToken } from '../_shared/tokens.ts';
import { makeHandler as prices } from './index.ts';
import { makeHandler as checkout } from '../checkout/index.ts';

const T0 = new Date('2026-12-06T10:00:00Z');
const PLANS = ['starter', 'two_weeks', 'thirty_days'] as const;

function setup() {
  const db = createFakeDb(() => T0);
  const stripe: URLSearchParams[] = [];
  const f = ((url: string, init: RequestInit = {}) => {
    if (url.includes('turnstile')) return Promise.resolve(Response.json({ success: true }));
    if (url === 'https://api.stripe.com/v1/checkout/sessions') {
      stripe.push(new URLSearchParams(init.body as string));
      return Promise.resolve(Response.json({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' }));
    }
    return Promise.reject(new Error(`unexpected ${url}`));
  }) as unknown as typeof fetch;
  const env = (k: string) => ({ TURNSTILE_SECRET: 's', STRIPE_SECRET_KEY: 'sk_test_123' } as Record<string, string>)[k];
  return { db, stripe, deps: { db, fetch: f, now: () => T0, env } };
}
const req = (method = 'POST', ip = '1.1.1.1') => new Request('https://x/fn', {
  method, headers: { 'cf-connecting-ip': ip, origin: 'https://ninthwindow.app' }, ...(method === 'POST' ? { body: '{}' } : {}),
});

/** What checkout charges and holds for each plan, read back from the Stripe session it creates. */
async function checkoutCharges(s: ReturnType<typeof setup>, shown: { tier: string; feeCents: number; plans: Record<string, { totalCents: number }> }) {
  const out: Record<string, { tier: string; fee: number; total: number; hold: number }> = {};
  for (const plan of PLANS) {
    await s.db.insertDraft({
      resume_hash: await hashToken(`tok-${plan}`), email: null, answers: {}, uploads: [], plan: null, source: null,
      summary: { cards: [{ key: 'purpose', title: 'P', text: 'T', flagged: false, note: '' }] }, expires_at: '2026-12-13T10:00:00.000Z',
    });
    const res = await checkout(s.deps)(new Request('https://x/fn', {
      method: 'POST', headers: { 'cf-connecting-ip': `9.9.9.${PLANS.indexOf(plan)}` },
      // checkout accepts only the prices the client was shown, so a 200 here already proves they match
      body: JSON.stringify({ turnstile: 't', resumeToken: `tok-${plan}`, plan, email: 'a@example.com', firstName: 'Ann',
        quote: { tier: shown.tier, feeCents: shown.feeCents, totalCents: shown.plans[plan].totalCents } }),
    }));
    assertEquals(res.status, 200);
    const b = s.stripe.at(-1)!;
    out[plan] = { tier: b.get('metadata[tier]')!, fee: Number(b.get('line_items[0][price_data][unit_amount]')),
      total: Number(b.get('metadata[total]')), hold: Number(b.get('metadata[hold]')) };
  }
  return out;
}

/** prices' answer must equal checkout's charges for the same settings. */
async function assertSameAsCheckout(s: ReturnType<typeof setup>) {
  const body = await (await prices(s.deps)(req())).json();
  const charged = await checkoutCharges(s, body);
  for (const plan of PLANS) {
    assertEquals(body.tier, charged[plan].tier, plan);
    assertEquals(body.feeCents, charged[plan].fee, plan);
    assertEquals(body.plans[plan], { totalCents: charged[plan].total, holdCents: charged[plan].hold }, plan);
  }
  return body;
}

Deno.test('prices: founding tier from the default settings, the same as checkout charges', async () => {
  const s = setup();
  const res = await prices(s.deps)(req());
  assertEquals(res.status, 200);
  assertEquals(res.headers.get('cache-control'), 'no-store');
  assertEquals(res.headers.get('access-control-allow-origin'), 'https://ninthwindow.app');
  assertEquals(await res.json(), {
    tier: 'founding', feeCents: 1500, previewCents: 2000,
    plans: { basic: { totalCents: 3900, holdCents: 2400 }, starter: { totalCents: 4900, holdCents: 3400 }, two_weeks: { totalCents: 9900, holdCents: 8400 },
      thirty_days: { totalCents: 14900, holdCents: 13400 } }, smsEnabled: false,
  });
  await assertSameAsCheckout(s);
});

Deno.test('prices: standard tier once the founding limit is reached, the same as checkout charges', async () => {
  const s = setup();
  s.db.settings.paid_orders_count = 20;
  const body = await assertSameAsCheckout(s);
  assertEquals(body.tier, 'standard');
  assertEquals(body.feeCents, 1500);
  assertEquals(body.plans.two_weeks, { totalCents: 14900, holdCents: 13400 });
  // the 20th paid order is the last at founding prices
  const f = setup();
  f.db.settings.paid_orders_count = 19;
  assertEquals((await assertSameAsCheckout(f)).tier, 'founding');
});

Deno.test('prices: owner-edited settings and founding limit win, the same as checkout charges', async () => {
  const s = setup();
  const p = s.db.settings.prices as { founding: { fee: number; plans: Record<string, number> } };
  p.founding.fee = 1000;
  p.founding.plans.starter = 5500;
  s.db.settings.founding_limit = 50;
  s.db.settings.paid_orders_count = 30;
  const body = await assertSameAsCheckout(s);
  assertEquals(body.feeCents, 1000);
  assertEquals(body.plans.starter, { totalCents: 5500, holdCents: 4500 });
});

Deno.test('prices: GET works too; bad settings are a 500 with no guessed prices', async () => {
  const s = setup();
  const res = await prices(s.deps)(req('GET'));
  assertEquals(res.status, 200);
  assertEquals((await res.json()).tier, 'founding');
  assertEquals((await prices(s.deps)(req('PUT'))).status, 405);
  (s.db.settings.prices as { founding: { fee: unknown } }).founding.fee = 'free';
  const orig = console.error;
  console.error = () => {};
  try {
    const bad = await prices(s.deps)(req());
    assertEquals(bad.status, 500);
    assert(!('tier' in await bad.json()));
  } finally { console.error = orig; }
});

Deno.test('prices: preflight answers CORS; rate limit 60/min per IP', async () => {
  const s = setup();
  const pre = await prices(s.deps)(req('OPTIONS'));
  assertEquals(pre.status, 204);
  assertEquals(pre.headers.get('access-control-allow-origin'), 'https://ninthwindow.app');
  for (let i = 0; i < 60; i++) assertEquals((await prices(s.deps)(req())).status, 200);
  assertEquals((await prices(s.deps)(req())).status, 429);
  assertEquals((await prices(s.deps)(req('POST', '2.2.2.2'))).status, 200);
});

Deno.test('prices: smsEnabled follows the owner setting', async () => {
  const s = setup();
  assertEquals((await (await prices(s.deps)(req())).json()).smsEnabled, false);
  s.db.ownerSettings.smsEnabled = true;
  assertEquals((await (await prices(s.deps)(req('POST', '2.2.2.2'))).json()).smsEnabled, true);
});

Deno.test('prices: previewCents is the Clickable preview price', async () => {
  const s = setup();
  assertEquals((await (await prices(s.deps)(req())).json()).previewCents, 2000);
});
