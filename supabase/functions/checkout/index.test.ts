import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb } from '../_shared/db.ts';
import { hashToken } from '../_shared/tokens.ts';
import { makeHandler as checkout } from './index.ts';

const T0 = new Date('2026-12-06T10:00:00Z');
const CARDS = { cards: [{ key: 'purpose', title: 'P', text: 'T', flagged: false, note: '' }], answersHash: 'h' };

function setup(turnstileOk = true) {
  const db = createFakeDb();
  const stripe: { url: string; body: URLSearchParams; headers: Record<string, string> }[] = [];
  let clock = T0;
  const f = ((url: string, init: RequestInit = {}) => {
    if (url.includes('turnstile')) return Promise.resolve(Response.json({ success: turnstileOk }));
    if (url === 'https://api.stripe.com/v1/checkout/sessions') {
      stripe.push({ url, body: new URLSearchParams(init.body as string), headers: init.headers as Record<string, string> });
      return Promise.resolve(Response.json({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' }));
    }
    return Promise.reject(new Error(`unexpected ${url}`));
  }) as unknown as typeof fetch;
  const env = (k: string) => ({ TURNSTILE_SECRET: 's', STRIPE_SECRET_KEY: 'sk_test_123' } as Record<string, string>)[k];
  return { db, stripe, deps: { db, fetch: f, now: () => clock, env }, setClock: (d: Date) => (clock = d) };
}
const post = (body: unknown, ip = '1.1.1.1') =>
  new Request('https://x/fn', { method: 'POST', headers: { 'cf-connecting-ip': ip, origin: 'https://ninthwindow.app' }, body: JSON.stringify(body) });
/** What `prices` showed for each plan with the default settings (founding) and once 20 orders are paid (standard). */
const SEEN = {
  founding: { starter: 4900, two_weeks: 9900, thirty_days: 14900, fee: 1500 },
  standard: { starter: 7900, two_weeks: 14900, thirty_days: 19900, fee: 1500 },
};
const seen = (tier: 'founding' | 'standard', plan: 'starter' | 'two_weeks' | 'thirty_days') =>
  ({ tier, feeCents: SEEN[tier].fee, totalCents: SEEN[tier][plan] });
const base = { turnstile: 't', resumeToken: 'tok', plan: 'two_weeks', email: 'ann@example.com', firstName: 'Ann', quote: seen('founding', 'two_weeks') };

async function seed(db: ReturnType<typeof createFakeDb>, over: Record<string, unknown> = {}) {
  await db.insertDraft({
    resume_hash: await hashToken('tok'), email: null, answers: {}, uploads: [], summary: CARDS, plan: null, source: 'eight-windows',
    expires_at: '2026-12-13T10:00:00.000Z', ...over,
  } as Parameters<typeof db.insertDraft>[0]);
}

Deno.test('creates a Stripe Checkout Session for the founding fee and returns its url', async () => {
  const s = setup();
  await seed(s.db);
  const res = await checkout(s.deps)(post(base));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { url: 'https://checkout.stripe.com/c/pay/cs_test_1' });
  assertEquals(s.stripe.length, 1);
  const { body: b, headers } = s.stripe[0];
  assertEquals(headers.authorization, 'Bearer sk_test_123');
  const id = s.db.drafts[0].id;
  const want: Record<string, string> = {
    mode: 'payment',
    'payment_method_types[0]': 'card',
    customer_creation: 'always',
    customer_email: 'ann@example.com',
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': 'usd',
    'line_items[0][price_data][unit_amount]': '1500',
    'line_items[0][price_data][product_data][name]': 'NinthWindow brief fee — credited to your plan',
    'payment_intent_data[setup_future_usage]': 'off_session',
    'metadata[draftId]': id,
    'metadata[plan]': 'two_weeks',
    'metadata[tier]': 'founding',
    'metadata[fee]': '1500',
    'metadata[total]': '9900',
    'metadata[hold]': '8400',
    'metadata[firstName]': 'Ann',
    success_url: 'https://ninthwindow.app/#paid-{CHECKOUT_SESSION_ID}',
    cancel_url: 'https://ninthwindow.app/#plan',
  };
  for (const [k, v] of Object.entries(want)) assertEquals(b.get(k), v, k);
  assertEquals(s.db.visits, [{ kind: 'checkout', source: 'eight-windows' }]);
});

Deno.test('uses the settings prices and the standard tier once 20 orders are paid', async () => {
  const s = setup();
  await seed(s.db);
  s.db.settings.paid_orders_count = 20;
  assertEquals((await checkout(s.deps)(post({ ...base, plan: 'thirty_days', quote: seen('standard', 'thirty_days') }))).status, 200);
  const b = s.stripe[0].body;
  assertEquals([b.get('metadata[tier]'), b.get('metadata[fee]'), b.get('metadata[total]'), b.get('metadata[hold]')], ['standard', '1500', '19900', '18400']);
  assertEquals(b.get('line_items[0][price_data][unit_amount]'), '1500');
  // owner-edited prices in settings win over the defaults
  const t = setup();
  await seed(t.db);
  (t.db.settings.prices as { founding: { fee: number } }).founding.fee = 1000;
  assertEquals((await checkout(t.deps)(post({ ...base, plan: 'starter', quote: { tier: 'founding', feeCents: 1000, totalCents: 4900 } }))).status, 200);
  assertEquals([t.stripe[0].body.get('metadata[fee]'), t.stripe[0].body.get('metadata[hold]')], ['1000', '3900']);
});

Deno.test('validation: plan, email, firstName (trimmed, capped at 60) before Turnstile', async () => {
  const s = setup(false);
  await seed(s.db);
  for (const [i, bad] of [{ plan: 'gold' }, { plan: undefined }, { email: 'nope' }, { email: '' }, { firstName: '' }, { firstName: '   ' },
    { firstName: 7 }, { resumeToken: '' }, { quote: undefined }, { quote: { tier: 'founding', feeCents: '1500', totalCents: 9900 } },
    { quote: { tier: 'founding', feeCents: 1500 } }, { quote: 'cheap' }].entries()) {
    // one IP each: more cases than the 10/min limit
    assertEquals((await checkout(s.deps)(post({ ...base, ...bad }, `4.4.4.${i}`))).status, 400, JSON.stringify(bad));
  }
  const ok = setup();
  await seed(ok.db);
  assertEquals((await checkout(ok.deps)(post({ ...base, firstName: `  ${'x'.repeat(80)} ` }))).status, 200);
  assertEquals(ok.stripe[0].body.get('metadata[firstName]'), 'x'.repeat(60));
});

Deno.test('Turnstile 403, unknown draft 404, expired 410, no summary 409; Stripe is not called', async () => {
  const bad = setup(false);
  await seed(bad.db);
  assertEquals((await checkout(bad.deps)(post(base))).status, 403);
  const s = setup();
  await seed(s.db);
  assertEquals((await checkout(s.deps)(post({ ...base, resumeToken: 'nope' }))).status, 404);
  s.setClock(new Date('2026-12-14T00:00:00Z'));
  assertEquals((await checkout(s.deps)(post(base))).status, 410);
  for (const summary of [null, { cards: [] }, { answersHash: 'h' }]) {
    const n = setup();
    await seed(n.db, { summary });
    assertEquals((await checkout(n.deps)(post(base))).status, 409);
    assertEquals(n.stripe.length, 0);
  }
  assertEquals(bad.stripe.length + s.stripe.length, 0);
});

Deno.test('rate limit 10/min per IP, checked first', async () => {
  const s = setup(false);
  for (let i = 0; i < 10; i++) assertEquals((await checkout(s.deps)(post({}))).status, 400);
  assertEquals((await checkout(s.deps)(post(base))).status, 429);
  assert((await checkout(s.deps)(post(base, '2.2.2.2'))).status !== 429);
});

Deno.test('the Checkout Session expires no later than the draft (and within Stripe\'s 24 h)', async () => {
  const far = setup();
  await seed(far.db); // draft expires in 7 days
  assertEquals((await checkout(far.deps)(post(base))).status, 200);
  assertEquals(far.stripe[0].body.get('expires_at'), String(T0.getTime() / 1000 + 86_400 - 60), 'capped just under 24 h');
  const near = setup();
  await seed(near.db, { expires_at: '2026-12-06T12:00:00.000Z' }); // 2 h left
  assertEquals((await checkout(near.deps)(post(base))).status, 200);
  assertEquals(near.stripe[0].body.get('expires_at'), String(Date.parse('2026-12-06T12:00:00.000Z') / 1000), 'capped at the draft expiry');
});

Deno.test('checkout refuses with 410 draft_expiring when under 31 minutes remain (Stripe needs 30)', async () => {
  const s = setup();
  await seed(s.db, { expires_at: '2026-12-06T10:30:59.000Z' });
  const res = await checkout(s.deps)(post(base));
  assertEquals(res.status, 410);
  assertEquals((await res.json()).error, 'draft_expiring');
  assertEquals(s.stripe.length, 0);
  const ok = setup();
  await seed(ok.db, { expires_at: '2026-12-06T10:31:00.000Z' });
  assertEquals((await checkout(ok.deps)(post(base))).status, 200);
});

Deno.test('409 price_changed, and no Stripe session, when the client saw other prices than checkout would charge', async () => {
  // the 20th paid order went through while the client was looking at founding prices
  const s = setup();
  await seed(s.db);
  s.db.settings.paid_orders_count = 20;
  const res = await checkout(s.deps)(post(base));
  assertEquals(res.status, 409);
  assertEquals(await res.json(), { error: 'price_changed' });
  // the owner edited a price or the fee; or the client sent another plan's total
  const t = setup();
  await seed(t.db);
  (t.db.settings.prices as { founding: { plans: { two_weeks: number } } }).founding.plans.two_weeks = 12900;
  assertEquals((await checkout(t.deps)(post(base))).status, 409);
  const u = setup();
  await seed(u.db);
  for (const quote of [{ ...base.quote, feeCents: 1900 }, seen('founding', 'starter'), { ...base.quote, tier: 'standard' }]) {
    assertEquals((await checkout(u.deps)(post({ ...base, quote }, `3.3.3.${quote.totalCents % 7}`))).status, 409, JSON.stringify(quote));
  }
  assertEquals(s.stripe.length + t.stripe.length + u.stripe.length, 0);
  assertEquals(s.db.visits.length + t.db.visits.length + u.db.visits.length, 0);
});

const SMS = { phone: '(555) 123-4567', smsConsent: true };

Deno.test('texts on, consent ticked and a good number: the E.164 phone and consent go on the draft', async () => {
  const s = setup();
  await seed(s.db);
  s.db.ownerSettings.smsEnabled = true;
  assertEquals((await checkout(s.deps)(post({ ...base, ...SMS }))).status, 200);
  const d = s.db.drafts[0];
  assertEquals(d.phone, '+15551234567');
  assertEquals(d.sms_consent_at, T0.toISOString());
  assertEquals(d.sms_consent_version, 'v1');
});

Deno.test('texts on but no consent ticked: no phone is stored, and an earlier one is cleared', async () => {
  const s = setup();
  await seed(s.db, { phone: '+15559990000', sms_consent_at: T0.toISOString(), sms_consent_version: 'v1' });
  s.db.ownerSettings.smsEnabled = true;
  assertEquals((await checkout(s.deps)(post({ ...base, phone: '5551234567', smsConsent: false }))).status, 200);
  assertEquals([s.db.drafts[0].phone, s.db.drafts[0].sms_consent_at, s.db.drafts[0].sms_consent_version], [null, null, null]);
});

Deno.test('texts off: a phone is ignored, even a bad one', async () => {
  const s = setup();
  await seed(s.db);
  assertEquals((await checkout(s.deps)(post({ ...base, phone: 'nonsense', smsConsent: true }))).status, 200);
  assertEquals(s.db.drafts[0].phone ?? null, null);
  assertEquals(s.db.drafts[0].sms_consent_at ?? null, null);
});

Deno.test('texts on, consent ticked, bad or missing number: 400 bad_phone and no Stripe session', async () => {
  for (const phone of ['555-1234', '+44 20 7946 0958', '', undefined, 5551234567]) {
    const s = setup();
    await seed(s.db);
    s.db.ownerSettings.smsEnabled = true;
    const res = await checkout(s.deps)(post({ ...base, phone, smsConsent: true }));
    assertEquals(res.status, 400);
    assertEquals((await res.json()).error, 'bad_phone');
    assertEquals(s.stripe.length, 0);
  }
});

Deno.test('Clickable preview: a second line item, metadata preview, and the hold stays total - fee', async () => {
  const s = setup();
  await seed(s.db);
  const quote = { ...base.quote, previewCents: 2000 };
  assertEquals((await checkout(s.deps)(post({ ...base, preview: true, quote }))).status, 200);
  const b = s.stripe[0].body;
  assertEquals(b.get('line_items[0][price_data][unit_amount]'), '1500');
  assertEquals(b.get('line_items[1][quantity]'), '1');
  assertEquals(b.get('line_items[1][price_data][currency]'), 'usd');
  assertEquals(b.get('line_items[1][price_data][unit_amount]'), '2000');
  assertEquals(b.get('line_items[1][price_data][product_data][name]'), 'Clickable preview: a tappable sketch of your main screens');
  assertEquals([b.get('metadata[preview]'), b.get('metadata[fee]'), b.get('metadata[total]'), b.get('metadata[hold]')], ['2000', '1500', '9900', '8400']);
  // without the box: one line item and preview '0'
  const t = setup();
  await seed(t.db);
  assertEquals((await checkout(t.deps)(post(base))).status, 200);
  assertEquals(t.stripe[0].body.get('line_items[1][quantity]'), null);
  assertEquals(t.stripe[0].body.get('metadata[preview]'), '0');
});

Deno.test('Clickable preview: price_changed when the shown preview price differs or is missing; nothing is created', async () => {
  const s = setup();
  await seed(s.db);
  for (const [i, previewCents] of ([1500, undefined] as (number | undefined)[]).entries()) {
    const res = await checkout(s.deps)(post({ ...base, preview: true, quote: { ...base.quote, previewCents } }, `5.5.5.${i}`));
    assertEquals(res.status, 409);
    assertEquals(await res.json(), { error: 'price_changed' });
  }
  assertEquals(s.stripe.length, 0);
});
