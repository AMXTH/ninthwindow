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
const base = { turnstile: 't', resumeToken: 'tok', plan: 'two_weeks', email: 'ann@example.com', firstName: 'Ann' };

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
  assertEquals((await checkout(s.deps)(post({ ...base, plan: 'thirty_days' }))).status, 200);
  const b = s.stripe[0].body;
  assertEquals([b.get('metadata[tier]'), b.get('metadata[fee]'), b.get('metadata[total]'), b.get('metadata[hold]')], ['standard', '1900', '19900', '18000']);
  assertEquals(b.get('line_items[0][price_data][unit_amount]'), '1900');
  // owner-edited prices in settings win over the defaults
  const t = setup();
  await seed(t.db);
  (t.db.settings.prices as { founding: { fee: number } }).founding.fee = 1000;
  await checkout(t.deps)(post({ ...base, plan: 'starter' }));
  assertEquals([t.stripe[0].body.get('metadata[fee]'), t.stripe[0].body.get('metadata[hold]')], ['1000', '3900']);
});

Deno.test('validation: plan, email, firstName (trimmed, capped at 60) before Turnstile', async () => {
  const s = setup(false);
  await seed(s.db);
  for (const bad of [{ plan: 'gold' }, { plan: undefined }, { email: 'nope' }, { email: '' }, { firstName: '' }, { firstName: '   ' },
    { firstName: 7 }, { resumeToken: '' }]) {
    assertEquals((await checkout(s.deps)(post({ ...base, ...bad }))).status, 400, JSON.stringify(bad));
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
