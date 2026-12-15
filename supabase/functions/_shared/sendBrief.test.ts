import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb, type OrderRow } from './db.ts';
import { captureLogs, seedOrder, T0 } from './orderTestKit.ts';
import { sendBrief } from './sendBrief.ts';

const OWNER_EMAIL = 'owner@ninthwindow.app';
const ENV: Record<string, string> = {
  ORDER_TOKEN_SECRET: 'x'.repeat(32), RESEND_API_KEY: 're_1', EMAIL_FROM: 'NinthWindow <team@ninthwindow.app>',
  PUSHOVER_APP_TOKEN: 'tok', PUSHOVER_USER_KEY: 'usr', OWNER_EMAIL,
};

function setup() {
  const db = createFakeDb(() => T0);
  const mails: { to: string; text: string }[] = [];
  const pushes: URLSearchParams[] = [];
  const f = ((url: string, init: RequestInit = {}) => {
    if (url === 'https://api.resend.com/emails') {
      const b = JSON.parse(String(init.body));
      mails.push({ to: b.to, text: String(b.text) });
      return Promise.resolve(Response.json({ id: 'em_1' }));
    }
    if (url === 'https://api.pushover.net/1/messages.json') {
      pushes.push(new URLSearchParams(String(init.body)));
      return Promise.resolve(Response.json({ status: 1 }));
    }
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch;
  const deps = { db, fetch: f, now: () => T0, env: (k: string) => ENV[k] };
  return { db, deps, mails, pushes };
}
const seed = (db: ReturnType<typeof createFakeDb>, over: Partial<OrderRow> = {}) =>
  seedOrder(db, { stage: 'submitted', brief_version: 0, brief_changes: 0, plan: 'basic', ...over });
const client = (s: ReturnType<typeof setup>) => s.mails.filter((m) => m.to !== OWNER_EMAIL);
const stuck = (s: ReturnType<typeof setup>) => s.db.ownerAlerts.filter((a) => a.kind === 'stuck').map((a) => a.title);

Deno.test('sendBrief: a quote past our line is refused for the owner, but an auto-send goes out without the offer', async () => {
  const s = setup();
  const o = await seed(s.db);
  const quote = { hours: 40, claudeCents: 1500, hostingCents: 0, kind: 'full' as const, items: [] };
  const refused = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: '# Brief', quote });
  assertEquals(refused, { ok: false, error: 'past_line' });
  assertEquals([s.db.briefs.length, client(s).length], [0, 0]);

  const r = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: '# Brief', quote, auto: true });
  assert(r.ok);
  assertEquals([r.outcome, r.dropped, r.offered], ['sent', 'past_line', false]);
  assertEquals(s.db.path2Jobs.length, 0, 'no quote frozen');
  const [mail] = client(s);
  assert(!/full version|Total:|Estimated finish/.test(mail.text), 'no card');
  assertEquals(s.db.orderEvents.find((e) => e.kind === 'brief_sent')?.detail.auto, true, 'the event records auto: true');
});

Deno.test('sendBrief: an auto-send with a quote we would call invalid (under $2) goes out without the offer', async () => {
  const s = setup();
  Object.assign(s.db.ownerSettings.path2, { rateCents: 0, baseCents: 0, baseHours: 0 });
  const o = await seed(s.db);
  const quote = { hours: 1, claudeCents: 1500, hostingCents: 0 };
  assertEquals(await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: '# Brief', quote }), { ok: false, error: 'bad_quote' });
  const r = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: '# Brief', quote, auto: true });
  assert(r.ok);
  assertEquals([r.dropped, r.offered], ['bad_quote', false]);
  assertEquals(s.db.path2Jobs.length, 0);
});

Deno.test('sendBrief: an owner send records no auto flag; a fitting quote is frozen and offered', async () => {
  const s = setup();
  const o = await seed(s.db);
  const r = await sendBrief(s.deps, {
    orderId: o.id, expectedVersion: 0, markdown: '# Brief', quote: { hours: 5, claudeCents: 1500, hostingCents: 0, kind: 'full', items: ['Sync'] },
  });
  assert(r.ok);
  assertEquals([r.dropped, r.offered], [null, true]);
  // the full version's base: $150 covers the 5 hours; (15000 + 1500) x 1.05 - 2400 = 14925 -> $149
  assertEquals(s.db.path2Jobs.map((j) => [j.state, j.quote.totalCents, j.quote.baseCents, j.quote.baseHours, j.quote.items]),
    [['offered', 14900, 15000, 5, ['Sync']]]);
  assertEquals(s.db.orderEvents.find((e) => e.kind === 'brief_sent')?.detail.auto, false);
});

Deno.test('sendBrief: a recommended quote is priced on the recommended base; the full one on the full base (today\'s settings)', async () => {
  const s = setup();
  const o = await seed(s.db);
  const r = await sendBrief(s.deps, {
    orderId: o.id, expectedVersion: 0, markdown: '# Brief', quote: { hours: 5, claudeCents: 1500, hostingCents: 0, kind: 'recommended', items: [] },
  });
  assert(r.ok);
  // $75 covers 3 hours, 2 more at $25: (7500 + 5000 + 1500) x 1.05 - 2400 = 12300
  assertEquals(s.db.path2Jobs.map((j) => [j.quote.kind, j.quote.totalCents, j.quote.baseCents, j.quote.baseHours, j.quote.rateCents, j.quote.marginPct]),
    [['recommended', 12300, 7500, 3, 2500, 5]]);
  Object.assign(s.db.ownerSettings.path2, { baseCents: 20000, baseHours: 4, recBaseCents: 1000, recBaseHours: 1 });
  const r2 = await sendBrief(s.deps, {
    orderId: o.id, expectedVersion: 1, markdown: '# Brief', quote: { hours: 5, claudeCents: 1500, hostingCents: 0, kind: 'full', items: [] },
  });
  assert(r2.ok);
  // (20000 + 2500 + 1500) x 1.05 - 2400 = 22800
  assertEquals(s.db.path2Jobs.map((j) => [j.quote.kind, j.quote.totalCents, j.quote.baseCents, j.quote.baseHours]), [['full', 22800, 20000, 4]]);
});

Deno.test('sendBrief: a failed cancel of an offered quote rings stuck (offer not cancelled), kind and number only', async () => {
  const s = setup();
  const o = await seed(s.db);
  s.db.cancelPath2Offer = () => Promise.reject(new Error('db_error'));
  let r!: Awaited<ReturnType<typeof sendBrief>>;
  const logs = await captureLogs(async () => void (r = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: '# Brief' })));
  assert(r.ok, 'the brief still went out');
  assertEquals(stuck(s), [`Order stuck · #${o.number} · basic · offer not cancelled`]);
  assert(logs.includes('send_brief_cancel_offer_failed'));
  assert(!logs.includes('ann@example.com'));
});

Deno.test('sendBrief: offer_path2 answering false (the client already chose) rings stuck (quote not saved: job already chosen)', async () => {
  const s = setup();
  const o = await seed(s.db);
  s.db.offerPath2 = () => Promise.resolve(false);
  const r = await sendBrief(s.deps, {
    orderId: o.id, expectedVersion: 0, markdown: '# Brief', quote: { hours: 5, claudeCents: 1500, hostingCents: 0 },
  });
  assert(r.ok);
  assertEquals(stuck(s), [`Order stuck · #${o.number} · basic · quote not saved: job already chosen`]);
});

Deno.test('sendBrief: refusals: not_found, stale (with the version), wrong_stage, no_preview', async () => {
  const s = setup();
  assertEquals(await sendBrief(s.deps, { orderId: crypto.randomUUID(), expectedVersion: 0, markdown: '# B' }), { ok: false, error: 'not_found' });
  const o = await seed(s.db, { stage: 'brief', brief_version: 1 });
  assertEquals(await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: '# B' }), { ok: false, error: 'stale', version: 1 });
  const p = await seed(s.db, { stage: 'approved' });
  assertEquals(await sendBrief(s.deps, { orderId: p.id, expectedVersion: 0, markdown: '# B' }), { ok: false, error: 'wrong_stage' });
  const q = await seed(s.db, { add_preview: true, sketch_url: null, preview_refund: null });
  assertEquals(await sendBrief(s.deps, { orderId: q.id, expectedVersion: 0, markdown: '# B', auto: true }), { ok: false, error: 'no_preview' });
  assertEquals(s.db.briefs.length, 0);
});

Deno.test('sendBrief: an order on an old plan never gets a Path 2 quote: none frozen, an offered one cancelled, no card', async () => {
  const s = setup();
  const o = await seed(s.db, { plan: 'two_weeks' });
  await s.db.offerPath2(o.id, 1, {
    claudeCents: 1500, hostingCents: 0, hours: 5, rateCents: 4000, marginPct: 15, creditCents: 2400, laborCents: 20000,
    subtotalCents: 21500, marginCents: 3225, totalCents: 22300, halfCents: 11200, pastLine: false, kind: 'full', items: [],
  }, '2026-12-19');
  const r = await sendBrief(s.deps, {
    orderId: o.id, expectedVersion: 0, markdown: '# Brief', quote: { hours: 5, claudeCents: 1500, hostingCents: 0, kind: 'full', items: ['Sync'] },
  });
  assert(r.ok);
  assertEquals([r.offered, r.dropped], [false, null]);
  assertEquals(s.db.path2Jobs.map((j) => j.state), ['cancelled'], 'the old offer is cancelled, no new one');
  const [mail] = client(s);
  assert(!/full version|Total:|Estimated finish/.test(mail.text), 'no card');
});

Deno.test('sendBrief: a total under $2 is bad_quote (refused for the owner, dropped for an auto-send)', async () => {
  const s = setup();
  // no base, 1 hour at $22, no margin, $3 Claude use, less the $24 start: $1 total
  Object.assign(s.db.ownerSettings.path2, { rateCents: 2200, marginPct: 0, baseCents: 0, baseHours: 0 });
  const o = await seed(s.db);
  const quote = { hours: 1, claudeCents: 300, hostingCents: 0 };
  assertEquals(await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: '# Brief', quote }), { ok: false, error: 'bad_quote' });
  const r = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: '# Brief', quote, auto: true });
  assert(r.ok);
  assertEquals([r.dropped, r.offered], ['bad_quote', false]);
  assertEquals(s.db.path2Jobs.length, 0);
});
