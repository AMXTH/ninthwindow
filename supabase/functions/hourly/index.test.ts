import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb } from '../_shared/db.ts';
import { captureLogs, seedOrder } from '../_shared/orderTestKit.ts';
import { makeHandler as hourly } from './index.ts';

const T0 = new Date('2026-12-08T09:41:00Z');
const H = 3_600_000;
const CRON = 'cron-secret-'.padEnd(40, 'c');
const ago = (h: number) => new Date(T0.getTime() - h * H).toISOString();
const ahead = (h: number) => new Date(T0.getTime() + h * H).toISOString();

function setup(opts: { pushover?: 'ok' | 'down'; env?: Record<string, string | undefined> } = {}) {
  let clock = T0;
  const db = createFakeDb(() => clock);
  const pushes: URLSearchParams[] = [];
  const mail: string[] = [];
  let pushover = opts.pushover ?? 'ok';
  const f = ((url: string, init: RequestInit = {}) => {
    if (url === 'https://api.pushover.net/1/messages.json') {
      if (pushover === 'down') return Promise.resolve(new Response('{}', { status: 500 }));
      pushes.push(new URLSearchParams(String(init.body)));
      return Promise.resolve(Response.json({ status: 1 }));
    }
    if (url === 'https://api.resend.com/emails') {
      mail.push(JSON.parse(String(init.body)).subject);
      return Promise.resolve(Response.json({ id: 'e1' }));
    }
    return Promise.reject(new Error(`unexpected ${url}`));
  }) as unknown as typeof fetch;
  const vars: Record<string, string | undefined> = {
    DAILY_CRON_SECRET: CRON, PUSHOVER_APP_TOKEN: 'tok', PUSHOVER_USER_KEY: 'usr', OWNER_EMAIL: 'owner@ninthwindow.app',
    RESEND_API_KEY: 'rk', EMAIL_FROM: 'NinthWindow <hello@ninthwindow.app>', ...opts.env,
  };
  const deps = { db, fetch: f, now: () => clock, env: (k: string) => vars[k] };
  return { db, pushes, mail, deps, setPushover: (m: 'ok' | 'down') => (pushover = m), setClock: (d: Date) => (clock = d) };
}

const req = (secret: string | null = CRON, method = 'POST') =>
  new Request('https://x/hourly', { method, headers: secret === null ? {} : { 'x-cron-secret': secret } });

async function run(s: ReturnType<typeof setup>, secret: string | null = CRON) {
  let res!: Response;
  const logs = await captureLogs(async () => void (res = await hourly(s.deps)(req(secret))));
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text), text, logs };
}
const keys = (s: ReturnType<typeof setup>) => s.db.ownerAlerts.map((a) => `${a.kind}|${a.dedupe_key}`).sort();

Deno.test('hourly answers 401 without the secret, with a wrong or short one, and 405 for GET', async () => {
  const s = setup();
  assertEquals((await run(s, null)).status, 401);
  assertEquals((await run(s, 'nope')).status, 401);
  assertEquals((await hourly(setup({ env: { DAILY_CRON_SECRET: 'short' } }).deps)(req('short'))).status, 401);
  assertEquals((await hourly(s.deps)(req(CRON, 'GET'))).status, 405);
  assertEquals(s.db.ownerAlerts.length, 0);
});

Deno.test('briefDue raises brief_due:<orderId> for briefs due within 12 h (and late ones), not for later or sent briefs', async () => {
  const s = setup();
  const soon = await seedOrder(s.db, { number: 1001, stage: 'submitted', payment_state: 'held', created_at: ago(61) }); // due in 11 h
  const late = await seedOrder(s.db, { number: 1002, stage: 'submitted', payment_state: 'held', created_at: ago(80) });
  await seedOrder(s.db, { number: 1003, stage: 'submitted', payment_state: 'held', created_at: ago(10) });
  await seedOrder(s.db, { number: 1004, stage: 'brief', payment_state: 'held', created_at: ago(100) });
  const r = await run(s);
  assertEquals(r.status, 200);
  assertEquals(r.body.steps.briefDue, { due: 2, raised: 2, duplicate: 0, failed: 0, deferred: 0 });
  assertEquals(keys(s).filter((k) => k.startsWith('brief_due')), [`brief_due|brief_due:${late.id}`, `brief_due|brief_due:${soon.id}`].sort());
  const t = (n: number) => s.db.ownerAlerts.find((a) => a.dedupe_key === `brief_due:${n === 1001 ? soon.id : late.id}`)!;
  assertEquals([t(1001).title, t(1001).priority, t(1001).order_id], ['Brief due · #1001 · two_weeks', 1, soon.id]);
  assertEquals(s.pushes.length, 2);
});

Deno.test('holdEnding raises hold_ending:<orderId>:<hold_expires_at>, with "final brief, not approved" once the brief is sent', async () => {
  const s = setup();
  const exp1 = ahead(20);
  const exp2 = ahead(3);
  const waiting = await seedOrder(s.db, { number: 1001, stage: 'submitted', payment_state: 'held', hold_expires_at: exp1 });
  const final = await seedOrder(s.db, { number: 1002, stage: 'brief', payment_state: 'held', hold_expires_at: exp2 });
  await seedOrder(s.db, { number: 1003, stage: 'submitted', payment_state: 'held', hold_expires_at: ahead(30) });
  await seedOrder(s.db, { number: 1004, stage: 'approved', payment_state: 'captured', hold_expires_at: ahead(2) });
  const r = await run(s);
  assertEquals(r.body.steps.holdEnding, { due: 2, raised: 2, duplicate: 0, failed: 0, deferred: 0 });
  const rows = s.db.ownerAlerts.filter((a) => a.kind === 'hold_ending');
  assertEquals(rows.map((a) => a.dedupe_key).sort(), [`hold_ending:${waiting.id}:${exp1}`, `hold_ending:${final.id}:${exp2}`].sort());
  assertEquals(rows.find((a) => a.order_id === waiting.id)!.title, 'Hold ends in under a day · #1001 · two_weeks');
  assertEquals(rows.find((a) => a.order_id === final.id)!.title, 'Hold ends in under a day · #1002 · two_weeks · final brief, not approved');
});

Deno.test('events raises stuck or refund_needed per event, dedupe event:<event_id>; refund kinds and the rest', async () => {
  const s = setup();
  const o = await seedOrder(s.db, { number: 1001, stage: 'brief', payment_state: 'held' });
  const push = (kind: string, order_id: string | null = o.id, at = T0.toISOString()) => s.db.orderEvents.push({ order_id, kind, detail: {}, at });
  const kinds = ['stuck_fee_paid', 'stuck_order_email', 'stuck_hold_orphaned', 'release_failed', 'capture_unexpected', 'hold_needs_owner',
    'checkout_rejected', 'duplicate_payment', 'release_failed_captured'];
  for (const k of kinds) push(k, k === 'checkout_rejected' ? null : o.id);
  push('email_order_received'); // not alertable
  push('stuck_fee_paid', o.id, ago(60)); // older than 2 days
  const r = await run(s);
  assertEquals(r.body.steps.events, { due: 9, raised: 9, duplicate: 0, failed: 0, deferred: 0 });
  const byKind = (k: string) => s.db.ownerAlerts.filter((a) => a.kind === k).length;
  assertEquals([byKind('stuck'), byKind('refund_needed')], [6, 3]);
  const evs = await s.db.alertableEvents();
  const idOf = (kind: string) => evs.find((e) => e.kind === kind)!.eventId;
  const dup = s.db.ownerAlerts.find((a) => a.dedupe_key === `event:${idOf('duplicate_payment')}`)!;
  assertEquals([dup.kind, dup.priority, dup.title], ['refund_needed', 2, 'Refund needed · #1001 · two_weeks · duplicate payment']);
  const rej = s.db.ownerAlerts.find((a) => a.dedupe_key === `event:${idOf('checkout_rejected')}`)!;
  assertEquals([rej.kind, rej.order_id, rej.title], ['refund_needed', null, 'Refund needed · checkout rejected']);
  const orph = s.db.ownerAlerts.find((a) => a.dedupe_key === `event:${idOf('stuck_hold_orphaned')}`)!;
  assertEquals([orph.kind, orph.priority], ['stuck', 2]);
  assert(s.db.ownerAlerts.every((a) => /^event:\d+$/.test(a.dedupe_key)));
});

Deno.test('a second hourly run raises nothing new and sends no second push', async () => {
  const s = setup();
  const o = await seedOrder(s.db, { number: 1001, stage: 'submitted', payment_state: 'held', created_at: ago(70), hold_expires_at: ahead(5) });
  s.db.orderEvents.push({ order_id: o.id, kind: 'stuck_fee_paid', detail: {}, at: T0.toISOString() });
  const first = await run(s);
  assertEquals([first.body.steps.briefDue.raised, first.body.steps.holdEnding.raised, first.body.steps.events.raised], [1, 1, 1]);
  const n = s.pushes.length;
  assertEquals(n, 3);
  const second = await run(s);
  assertEquals(second.body.steps.briefDue, { due: 1, raised: 0, duplicate: 1, failed: 0, deferred: 0 });
  assertEquals(second.body.steps.holdEnding, { due: 1, raised: 0, duplicate: 1, failed: 0, deferred: 0 });
  assertEquals(second.body.steps.events, { due: 1, raised: 0, duplicate: 1, failed: 0, deferred: 0 });
  assertEquals(second.body.steps.retry, { due: 0, sent: 0, failed: 0, deferred: 0 });
  assertEquals(s.db.ownerAlerts.length, 3);
  assertEquals(s.pushes.length, n);
  assertEquals(second.body.ok, true);
});

Deno.test('a stuck order is told again the next UTC day (a new event), once', async () => {
  const s = setup();
  const o = await seedOrder(s.db, { number: 1001, stage: 'submitted', payment_state: 'fee_paid', created_at: ago(5), client_email: null });
  await s.db.flagStuckOrders();
  await run(s);
  s.setClock(new Date(T0.getTime() + 24 * H));
  await s.db.flagStuckOrders();
  await run(s);
  await run(s);
  assertEquals(s.db.ownerAlerts.filter((a) => a.order_id === o.id && a.kind === 'stuck').length, 2);
});

Deno.test('retry delivers stored alerts that failed, and the answer is counts only', async () => {
  const s = setup({ pushover: 'down', env: { OWNER_EMAIL: undefined } });
  const o = await seedOrder(s.db, { number: 1001, stage: 'submitted', payment_state: 'held', created_at: ago(70) });
  const down = await run(s);
  assertEquals(down.body.ok, false);
  assertEquals(down.body.steps.briefDue.failed, 1);
  assertEquals(down.body.steps.retry, { due: 0, sent: 0, failed: 0, deferred: 0 }, 'what this run raised is not retried in it');
  assertEquals(s.db.ownerAlerts[0].send_attempts, 1);
  assertEquals((await run(s)).body.steps.retry, { due: 1, sent: 0, failed: 1, deferred: 0 });
  assertEquals(s.db.ownerAlerts[0].send_attempts, 2, 'the next hour retries it');
  s.setPushover('ok');
  const up = await run(s);
  assertEquals(up.body.ok, true);
  assertEquals(up.body.steps.retry, { due: 1, sent: 1, failed: 0, deferred: 0 });
  assert(s.db.ownerAlerts[0].sent_at);
  assertEquals((await run(s)).body.steps.retry.due, 0);
  for (const text of [down.text, up.text]) {
    assert(!text.includes(o.id) && !text.includes('1001') && !text.includes('owner@') && !text.includes('ann@'), text);
  }
});

Deno.test('a step that throws is reported, the others still run, and the status is 500', async () => {
  const s = setup();
  await seedOrder(s.db, { number: 1001, stage: 'submitted', payment_state: 'held', hold_expires_at: ahead(5) });
  s.db.briefsDueSoon = () => Promise.reject(new Error('db_error'));
  const r = await run(s);
  assertEquals(r.status, 500);
  assertEquals(r.body.ok, false);
  assertEquals(r.body.steps.briefDue, { error: 'db_error' });
  assertEquals(r.body.steps.holdEnding.raised, 1);
  assert(r.logs.includes('hourly_step_failed briefDue db_error'), r.logs);
});

Deno.test('an alert that throws on one item does not stop the rest', async () => {
  const s = setup();
  const a = await seedOrder(s.db, { number: 1001, stage: 'submitted', payment_state: 'held', created_at: ago(70) });
  await seedOrder(s.db, { number: 1002, stage: 'submitted', payment_state: 'held', created_at: ago(71) });
  const real = s.db.addOwnerAlert;
  s.db.addOwnerAlert = (x) => (x.orderId === a.id ? Promise.reject(new Error('db_error')) : real(x));
  const r = await run(s);
  assertEquals(r.body.steps.briefDue, { due: 2, raised: 1, duplicate: 0, failed: 1, deferred: 0 });
  assert(r.logs.includes('alert_failed brief_due'), r.logs);
});

Deno.test('a run stops raising and retrying after 45 s: the rest are deferred, stay unsent, and are picked up next hour', async () => {
  const s = setup();
  for (let i = 0; i < 4; i++) await seedOrder(s.db, { number: 1001 + i, stage: 'submitted', payment_state: 'held', created_at: ago(70), id: crypto.randomUUID() });
  const inner = s.deps.fetch;
  // every Pushover call "takes" 20 s on the injected clock
  const slow = ((u: string, i: RequestInit) => (s.setClock(new Date(s.deps.now().getTime() + 20_000)), inner(u, i))) as typeof fetch;
  s.deps.fetch = slow;
  const r = await run(s);
  assertEquals(r.body.steps.briefDue, { due: 4, raised: 3, duplicate: 0, failed: 0, deferred: 1 });
  assertEquals(r.body.steps.holdEnding.due + r.body.steps.events.due, 0);
  assertEquals(r.body.steps.retry.due, 0);
  assertEquals(s.db.ownerAlerts.length, 3);
  // next hour (clock reset): the fourth is raised
  s.setClock(T0);
  const next = await run(s);
  assertEquals(next.body.steps.briefDue.raised, 1);
  assertEquals(s.db.ownerAlerts.length, 4);
});

Deno.test('the retry step also stops at the budget and defers the rest', async () => {
  const s = setup({ pushover: 'down', env: { OWNER_EMAIL: undefined } });
  for (let i = 0; i < 3; i++) {
    await s.db.addOwnerAlert({ orderId: null, kind: 'stuck', dedupeKey: `old:${i}`, priority: 2, title: 'Order stuck' });
  }
  const inner = s.deps.fetch;
  s.deps.fetch = ((u: string, i: RequestInit) => (s.setClock(new Date(s.deps.now().getTime() + 30_000)), inner(u, i))) as typeof fetch;
  const r = await run(s);
  assertEquals(r.body.steps.retry, { due: 3, sent: 0, failed: 2, deferred: 1 });
});
