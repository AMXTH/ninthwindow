import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb, type DraftRow } from '../_shared/db.ts';
import { hashToken } from '../_shared/tokens.ts';
import { draftToken } from '../_shared/orderToken.ts';
import { captureLogs, seedOrder } from '../_shared/orderTestKit.ts';
import { makeHandler as daily } from './index.ts';

const T0 = new Date('2026-12-06T09:17:00Z');
const H = 3_600_000;
const DAY = 24 * H;
const CRON = 'cron-secret-'.padEnd(40, 'c');
const TOKEN_SECRET = 'token-secret-'.padEnd(40, 't');

interface Opts { resendStatus?: number; resendReplies?: number[]; pis?: Record<string, number | string>; env?: Record<string, string | undefined> }

function setup(opts: Opts = {}) {
  let clock = T0;
  const db = createFakeDb(() => clock);
  const mail: { to: string; body: string }[] = [];
  const sleeps: number[] = [];
  const replies = [...(opts.resendReplies ?? [])];
  const stripe: string[] = [];
  const f = ((url: string, init: RequestInit = {}) => {
    if (url === 'https://api.resend.com/emails') {
      const b = JSON.parse(String(init.body));
      const scripted = replies.shift();
      if (scripted !== undefined && scripted !== 200) return Promise.resolve(new Response('{}', { status: scripted }));
      if (scripted === undefined && (opts.resendStatus ?? 200) !== 200) return Promise.resolve(new Response('{}', { status: opts.resendStatus }));
      mail.push({ to: b.to, body: b.text });
      return Promise.resolve(Response.json({ id: 'e1' }));
    }
    const m = /^https:\/\/api\.stripe\.com\/v1\/payment_intents\/(\w+)$/.exec(url);
    if (m && (init.method ?? 'GET') === 'GET') {
      stripe.push(m[1]);
      const st = opts.pis?.[m[1]];
      if (typeof st === 'number') return Promise.resolve(Response.json({ error: { code: 'api_error' } }, { status: st }));
      if (st === undefined) return Promise.reject(new TypeError('network'));
      return Promise.resolve(Response.json({ id: m[1], status: st }));
    }
    return Promise.reject(new Error(`unexpected ${url}`));
  }) as unknown as typeof fetch;
  const vars: Record<string, string | undefined> = {
    DAILY_CRON_SECRET: CRON, ORDER_TOKEN_SECRET: TOKEN_SECRET, RESEND_API_KEY: 'rk', EMAIL_FROM: 'NinthWindow <hello@ninthwindow.app>',
    STRIPE_SECRET_KEY: 'sk_test_1', ...opts.env,
  };
  const deps = { db, fetch: f, now: () => clock, env: (k: string) => vars[k] };
  const sleep = (ms: number) => (sleeps.push(ms), Promise.resolve());
  return { db, mail, stripe, deps, sleeps, sleep, setClock: (d: Date) => (clock = d) };
}

const req = (secret: string | null = CRON) =>
  new Request('https://x/daily', { method: 'POST', headers: secret === null ? {} : { 'x-cron-secret': secret } });

async function run(s: ReturnType<typeof setup>, secret: string | null = CRON) {
  let res!: Response;
  const logs = await captureLogs(async () => void (res = await daily(s.deps, s.sleep)(req(secret))));
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text), text, logs };
}

/** A draft created `ageDays` before the clock, with the resume hash of its derived token. */
async function seedDraft(s: ReturnType<typeof setup>, ageDays: number, over: Partial<DraftRow> = {}): Promise<DraftRow> {
  const id = crypto.randomUUID();
  const created = new Date(T0.getTime() - ageDays * DAY);
  const d: DraftRow = {
    id, resume_hash: await hashToken(await draftToken(TOKEN_SECRET, id)), email: 'ann@example.com', answers: {}, uploads: [],
    summary: null, rewrite_rounds: 0, plan: null, source: null, created_at: created.toISOString(), reminded_at: null,
    expires_at: new Date(created.getTime() + 7 * DAY).toISOString(), ...over,
  };
  s.db.drafts.push(d);
  return d;
}

Deno.test('wrong, missing or unset cron secret is 401 and touches nothing', async () => {
  for (const [secret, env] of [
    [null, undefined], ['wrong', undefined], [CRON.slice(0, -1) + 'x', undefined], ['', ''], [CRON, ''], [CRON, 'short'],
  ] as [string | null, string | undefined][]) {
    const s = setup(env === undefined ? {} : { env: { DAILY_CRON_SECRET: env } });
    const d = await seedDraft(s, 12);
    s.db.objects.add(`drafts/${d.id}/0.jpg`);
    const r = await run(s, secret);
    assertEquals(r.status, 401, `${secret} / ${env}`);
    assertEquals(r.body, { error: 'unauthorized' });
    assertEquals(s.db.drafts.length, 1);
    assertEquals(s.db.objects.size, 1);
    assertEquals(s.mail.length + s.stripe.length, 0);
  }
  const s = setup();
  assertEquals((await daily(s.deps)(new Request('https://x/daily', { method: 'GET', headers: { 'x-cron-secret': CRON } }))).status, 405);
});

Deno.test('a 5.5-day-old draft with an email gets one reminder with its resume link; a second run sends none', async () => {
  const s = setup();
  const d = await seedDraft(s, 5.5);
  await seedDraft(s, 4.5, { email: 'young@example.com' });
  const r = await run(s);
  assertEquals(r.status, 200);
  assertEquals(s.mail.length, 1);
  assertEquals(s.mail[0].to, 'ann@example.com');
  assert(s.mail[0].body.includes(`https://ninthwindow.app/#resume-${await draftToken(TOKEN_SECRET, d.id)}`), s.mail[0].body);
  assert(s.mail[0].body.includes('stops working in 2 days'));
  assertEquals(d.reminded_at, T0.toISOString());
  assertEquals(r.body.steps.reminders, { due: 1, sent: 1, skipped: 0, failed: 0, deferred: 0 });
  const again = await run(s);
  assertEquals(s.mail.length, 1);
  assertEquals(again.body.steps.reminders, { due: 0, sent: 0, skipped: 0, failed: 0, deferred: 0 });
});

Deno.test('a draft with no email is never emailed or claimed', async () => {
  const s = setup();
  const d = await seedDraft(s, 6, { email: null });
  for (let i = 0; i < 2; i++) await run(s);
  assertEquals(s.mail.length, 0);
  assertEquals(d.reminded_at, null);
});

Deno.test('a draft whose stored hash is not the derived token is not emailed (the link would be dead)', async () => {
  const s = setup();
  const d = await seedDraft(s, 6, { resume_hash: await hashToken('legacy-random-token') });
  const r = await run(s);
  assertEquals(s.mail.length, 0);
  assertEquals(d.reminded_at, null);
  assertEquals(r.body.steps.reminders, { due: 1, sent: 0, skipped: 1, failed: 0, deferred: 0 });
});

Deno.test('a failed reminder send releases the claim so the next run sends it', async () => {
  const s = setup({ resendStatus: 500 });
  const d = await seedDraft(s, 5.5);
  const r = await run(s);
  assertEquals([r.status, r.body.ok], [200, false], 'a failed count is ok:false but still 200');
  assertEquals(r.body.steps.reminders, { due: 1, sent: 0, skipped: 0, failed: 1, deferred: 0 });
  assertEquals(d.reminded_at, null, 'claim released');
  assert(r.logs.includes('email_failed_500') && !r.logs.includes('ann@example.com'), r.logs);
  const ok = setup();
  ok.db.drafts.push(d);
  await run(ok);
  assertEquals(ok.mail.length, 1);
  assertEquals(d.reminded_at, T0.toISOString());
});

Deno.test('a draft past its expiry plus the 4-day grace and its 2 files are deleted; live drafts and other files are kept; gone files are tolerated', async () => {
  const s = setup();
  const old = await seedDraft(s, 11.5, { uploads: [{ path: 'x/0.jpg' }, { path: 'x/1.jpg' }] });
  const gone = await seedDraft(s, 12, { uploads: [{ path: 'y/0.jpg' }] }); // its files were already removed
  const live = await seedDraft(s, 2);
  for (const p of [`drafts/${old.id}/0.jpg`, `drafts/${old.id}/1.jpg`, `drafts/${live.id}/0.jpg`, `orders/o1/0.jpg`]) s.db.objects.add(p);
  const r = await run(s);
  assertEquals(r.status, 200);
  assertEquals(s.db.drafts.map((d) => d.id), [live.id]);
  assertEquals([...s.db.objects].sort(), [`drafts/${live.id}/0.jpg`, 'orders/o1/0.jpg'].sort());
  assertEquals(r.body.steps.expire, { expired: 2, deleted: 2, objects: 2, failed: 0 });
  assert(!s.db.drafts.some((d) => d.id === gone.id));
  assertEquals(s.mail.length, 0, 'expired drafts are not reminded');
});

Deno.test('a held order expiring in 20 h gets one hold_expiring event per UTC day', async () => {
  const s = setup();
  const o = await seedOrder(s.db, { stage: 'brief', payment_state: 'held', hold_expires_at: new Date(T0.getTime() + 20 * H).toISOString() });
  const sub = await seedOrder(s.db, { stage: 'submitted', payment_state: 'held', hold_expires_at: new Date(T0.getTime() + 10 * H).toISOString() });
  await seedOrder(s.db, { stage: 'approved', payment_state: 'held', hold_expires_at: new Date(T0.getTime() + 10 * H).toISOString() });
  await seedOrder(s.db, { stage: 'brief', payment_state: 'hold_failed', hold_expires_at: new Date(T0.getTime() + 10 * H).toISOString() });
  await seedOrder(s.db, { stage: 'brief', payment_state: 'held', hold_expires_at: new Date(T0.getTime() + 30 * H).toISOString() });
  await seedOrder(s.db, { stage: 'brief', payment_state: 'held', hold_expires_at: new Date(T0.getTime() - H).toISOString() });
  const count = (id: string) => s.db.orderEvents.filter((e) => e.order_id === id && e.kind === 'hold_expiring').length;
  assertEquals((await run(s)).body.steps.holds, { flagged: 2 });
  assertEquals((await run(s)).body.steps.holds, { flagged: 0 }, 'same day: no second event');
  assertEquals([count(o.id), count(sub.id)], [1, 1]);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'hold_expiring').length, 2);
  assertEquals(s.db.orderEvents.find((e) => e.order_id === o.id && e.kind === 'hold_expiring')?.detail.hold_expires_at, o.hold_expires_at);
  s.setClock(new Date(T0.getTime() + 15 * H)); // 00:17 UTC next day, hold expires in 5 h
  await run(s);
  assertEquals(count(o.id), 2, 'one more on the next UTC day');
});

Deno.test('keepalive pings the database and old rate_hits rows are deleted', async () => {
  const s = setup();
  let pings = 0;
  s.db.ping = () => (pings++, Promise.resolve());
  s.db.hits.set(`save:1.1.1.1|${new Date(T0.getTime() - 2 * DAY).toISOString()}`, 3);
  s.db.hits.set(`save:1.1.1.1|${new Date(T0.getTime() - DAY - 60_000).toISOString()}`, 1);
  s.db.hits.set(`save:1.1.1.1|${new Date(T0.getTime() - H).toISOString()}`, 2);
  const r = await run(s);
  assertEquals(pings, 1);
  assertEquals(r.body.steps.keepalive, { ok: true });
  assertEquals(r.body.steps.rateHits, { deleted: 2 });
  assertEquals([...s.db.hits.keys()], [`save:1.1.1.1|${new Date(T0.getTime() - H).toISOString()}`]);
});

Deno.test('orders stuck in capturing for over 10 minutes are reconciled from the hold PaymentIntent', async () => {
  const s = setup({ pis: { pi_s: 'succeeded', pi_r: 'requires_capture', pi_c: 'canceled', pi_p: 'processing', pi_5: 503 } });
  const ids: Record<string, string> = {};
  for (const pi of ['pi_s', 'pi_r', 'pi_c', 'pi_p', 'pi_5', 'pi_x', 'pi_fresh']) {
    const o = await seedOrder(s.db, { stage: 'brief', payment_state: 'capturing', hold_intent: pi, token_hash: pi });
    ids[pi] = o.id;
    const age = pi === 'pi_fresh' ? 5 : 11;
    s.db.orderEvents.push({ order_id: o.id, kind: 'capture_started', detail: {}, at: new Date(T0.getTime() - age * 60_000).toISOString() });
  }
  const r = await run(s);
  const st = (pi: string) => { const o = s.db.orders.find((x) => x.id === ids[pi])!; return `${o.stage}/${o.payment_state}`; };
  assertEquals(st('pi_s'), 'approved/captured');
  assertEquals(st('pi_r'), 'brief/held');
  assertEquals(st('pi_c'), 'brief/hold_expired');
  for (const pi of ['pi_p', 'pi_5', 'pi_x', 'pi_fresh']) assertEquals(st(pi), 'brief/capturing', pi);
  const ev = (pi: string, kind: string) => s.db.orderEvents.find((e) => e.order_id === ids[pi] && e.kind === kind);
  assertEquals(ev('pi_s', 'approved')?.detail.via, 'daily');
  assertEquals(s.db.ownerAlerts.map((a) => a.dedupe_key), [`approved:${s.db.orders.find((x) => x.hold_intent === 'pi_s')!.id}`]);
  assertEquals([ev('pi_r', 'capture_reconciled')?.detail.to, ev('pi_r', 'capture_reconciled')?.detail.pi_status], ['held', 'requires_capture']);
  assertEquals(ev('pi_c', 'capture_reconciled')?.detail.to, 'hold_expired');
  assert(!s.stripe.includes('pi_fresh'), 'a claim younger than 10 minutes is left to order-approve');
  assertEquals(r.body.steps.capturing, { stuck: 6, approved: 1, held: 1, expired: 1, unresolved: 1, failed: 2 });
  assert(r.logs.includes('capture_reconcile_failed stripe_503_api_error'), r.logs);
  assert(r.logs.includes('capture_reconcile_failed network_error'), r.logs);
  assert(r.logs.includes('capture_unresolved processing'), r.logs);
  assert(!/\bpi_/.test(r.logs), r.logs);
});

Deno.test('one failing step does not stop the others; the summary has counts only', async () => {
  const s = setup({ env: { ORDER_TOKEN_SECRET: undefined } }); // reminders cannot build links
  s.db.expiredDrafts = () => Promise.reject(new Error('db_error'));
  const due = await seedDraft(s, 5.5);
  const old = await seedDraft(s, 12);
  const o = await seedOrder(s.db, { stage: 'brief', payment_state: 'held', hold_expires_at: new Date(T0.getTime() + 20 * H).toISOString() });
  s.db.hits.set(`k|${new Date(T0.getTime() - 2 * DAY).toISOString()}`, 1);
  const r = await run(s);
  assertEquals(r.status, 500);
  assertEquals(r.body.ok, false);
  assertEquals(r.body.steps.reminders, { error: 'no_token_secret' });
  assertEquals(r.body.steps.expire, { error: 'db_error' });
  assertEquals(r.body.steps.holds, { flagged: 1 });
  assertEquals(r.body.steps.keepalive, { ok: true });
  assertEquals(r.body.steps.rateHits, { deleted: 1 });
  assertEquals(r.body.steps.capturing.stuck, 0);
  assertEquals(due.reminded_at, null, 'nothing claimed without a token secret');
  assert(s.db.drafts.some((d) => d.id === old.id));
  assertEquals(s.db.orderEvents.filter((e) => e.order_id === o.id && e.kind === 'hold_expiring').length, 1);
  assert(r.logs.includes('daily_step_failed reminders no_token_secret'), r.logs);
  assert(r.logs.includes('daily_step_failed expire db_error'), r.logs);
  for (const secret of ['ann@example.com', CRON, TOKEN_SECRET, due.id]) {
    assert(!r.text.includes(secret) && !r.logs.includes(secret), secret);
  }
});

Deno.test('a reminder summary never carries emails or tokens', async () => {
  const s = setup();
  const d = await seedDraft(s, 5.5);
  const r = await run(s);
  const token = await draftToken(TOKEN_SECRET, d.id);
  for (const x of ['ann@example.com', token, d.id]) assert(!r.text.includes(x) && !r.logs.includes(x), x);
});

Deno.test('grace period: a draft expired less than 4 days ago keeps its row and files (Stripe retries a webhook for 3 days)', async () => {
  const s = setup();
  const d = await seedDraft(s, 10.5); // expired 3.5 days ago
  const edge = await seedDraft(s, 11); // expired exactly 4 days ago: still kept (strictly older goes)
  s.db.objects.add(`drafts/${d.id}/0.jpg`);
  const r = await run(s);
  assertEquals(r.body.steps.expire, { expired: 0, deleted: 0, objects: 0, failed: 0 });
  assertEquals(s.db.drafts.map((x) => x.id), [d.id, edge.id]);
  assertEquals(s.db.objects.size, 1);
});

Deno.test('a draft referenced by an order is never deleted, nor are its files', async () => {
  const s = setup();
  const d = await seedDraft(s, 12);
  await seedOrder(s.db, { draft_id: d.id, uploads: [{ path: `drafts/${d.id}/0.jpg` }] });
  s.db.objects.add(`drafts/${d.id}/0.jpg`);
  const r = await run(s);
  assertEquals(r.body.steps.expire, { expired: 0, deleted: 0, objects: 0, failed: 0 });
  assertEquals(s.db.drafts.length, 1);
  assertEquals(s.db.objects.size, 1);
  assertEquals(await s.db.deleteExpiredDraft(d.id), false, 'the row delete re-checks the order reference');
});

Deno.test('a fresh takeover between the listing and the revert is not reverted', async () => {
  const s = setup({ pis: { pi_r: 'requires_capture' } });
  const o = await seedOrder(s.db, { stage: 'brief', payment_state: 'capturing', hold_intent: 'pi_r' });
  s.db.orderEvents.push({ order_id: o.id, kind: 'capture_started', detail: {}, at: new Date(T0.getTime() - 11 * 60_000).toISOString() });
  const list = s.db.stuckCapturingOrders.bind(s.db);
  s.db.stuckCapturingOrders = async () => {
    const rows = await list();
    s.db.orderEvents.push({ order_id: o.id, kind: 'capture_started', detail: {}, at: T0.toISOString() }); // order-approve takes over
    return rows;
  };
  const r = await run(s);
  assertEquals(o.payment_state, 'capturing');
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'capture_reconciled').length, 0);
  assertEquals(r.body.steps.capturing, { stuck: 1, approved: 0, held: 0, expired: 0, unresolved: 1, failed: 0 });
});

Deno.test('reminders are paced 600 ms apart, a 429 is retried once, and a run sends at most 50', async () => {
  const s = setup({ resendReplies: [200, 429, 200, 429, 429] });
  for (let i = 0; i < 53; i++) await seedDraft(s, 5.5 + i / 1000);
  const r = await run(s);
  assertEquals(r.body.steps.reminders, { due: 53, sent: 49, skipped: 0, failed: 1, deferred: 3 });
  assertEquals(s.mail.length, 49);
  assertEquals(s.sleeps.filter((ms) => ms === 600).length, 49, 'a pause between consecutive sends');
  assertEquals(s.sleeps.filter((ms) => ms === 1500).length, 2, 'one back-off per 429');
  assertEquals(s.db.drafts.filter((d) => d.reminded_at).length, 49, 'the failed one is released, the deferred never claimed');
  const next = await run(s);
  assertEquals(next.body.steps.reminders.sent, 4);
});

Deno.test('orders stuck in fee_paid, or without their order email, an hour after payment: events written once a day, no owner email from daily', async () => {
  const s = setup({ env: { OWNER_EMAIL: 'owner@ninthwindow.app' } });
  const ago = (h: number) => new Date(T0.getTime() - h * H).toISOString();
  const stuck = await seedOrder(s.db, { number: 1001, stage: 'submitted', payment_state: 'fee_paid', hold_intent: null, created_at: ago(2) });
  await seedOrder(s.db, { number: 1002, stage: 'submitted', payment_state: 'fee_paid', hold_intent: null, created_at: ago(0.5) });
  const noMail = await seedOrder(s.db, { number: 1003, stage: 'submitted', payment_state: 'held', created_at: ago(3) });
  const fine = await seedOrder(s.db, { number: 1004, stage: 'submitted', payment_state: 'held', created_at: ago(3) });
  for (const o of [stuck, fine]) s.db.orderEvents.push({ order_id: o.id, kind: 'email_order_received', detail: { sent_at: ago(2) }, at: ago(2) });
  const r = await run(s);
  assertEquals(r.status, 200);
  assertEquals(r.body.ok, true);
  assertEquals(r.body.steps.stuck, { flagged: 2 });
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'stuck_fee_paid').map((e) => e.order_id), [stuck.id]);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'stuck_order_email').map((e) => e.order_id), [noMail.id]);
  // the hourly job turns the events into alerts: the daily answer no longer sends owner_alert, and raises none
  assertEquals(s.mail.length, 0);
  assertEquals(s.db.ownerAlerts.length, 0);
  assert(!r.text.includes('owner_alert') && !('emailed' in r.body.steps.stuck));
  // same UTC day: nothing new
  assertEquals((await run(s)).body.steps.stuck, { flagged: 0 });
  // next day: still stuck, written again (and #1002 is now over an hour old too)
  s.setClock(new Date(T0.getTime() + DAY));
  assertEquals((await run(s)).body.steps.stuck.flagged, 4);
  assertEquals(s.mail.length, 0);
});

Deno.test('daily with no OWNER_EMAIL and stuck orders is still ok and logs nothing about an owner email', async () => {
  const s = setup();
  await seedOrder(s.db, { stage: 'submitted', payment_state: 'fee_paid', hold_intent: null, created_at: new Date(T0.getTime() - 2 * H).toISOString() });
  const r = await run(s);
  assertEquals(r.body.ok, true);
  assertEquals(r.body.steps.stuck, { flagged: 2 });
  assert(!r.logs.includes('owner_alert_failed'), r.logs);
});

// ---------- orphan uploads and orphan brief PDFs ----------

const agoD = (ms: number) => new Date(T0.getTime() - ms).toISOString();

Deno.test('orphanUploads removes a drafts/ folder with no draft row once its newest object is over a day old; others stay', async () => {
  const s = setup();
  const live = crypto.randomUUID();
  const ordered = crypto.randomUUID();
  s.db.drafts.push({ id: live, email: null, answers: {}, uploads: [], step: 1, created_at: agoD(30 * DAY), expires_at: new Date(T0.getTime() + DAY).toISOString() } as unknown as DraftRow);
  const orphan = 'aaaaaaaa-0000-4000-8000-000000000001';
  const fresh = 'aaaaaaaa-0000-4000-8000-000000000002';
  const mixed = 'aaaaaaaa-0000-4000-8000-000000000003';
  await seedOrder(s.db, { draft_id: ordered });
  const put = (p: string, ago: number) => (s.db.objects.add(p), s.db.objectTimes.set(p, agoD(ago)));
  put(`drafts/${orphan}/0.jpg`, 2 * DAY);
  put(`drafts/${orphan}/1.jpg`, 3 * DAY);
  put(`drafts/${live}/0.jpg`, 9 * DAY); // has a draft row
  put(`drafts/${ordered}/0.jpg`, 9 * DAY); // an order was made from it: its photos may still be moving
  put(`drafts/${fresh}/0.jpg`, H); // newer than a day
  put(`drafts/${mixed}/0.jpg`, 5 * DAY);
  put(`drafts/${mixed}/1.jpg`, H); // newest object is recent: the folder stays whole
  put('orders/o1/0.jpg', 9 * DAY); // not a drafts/ object
  const r = await run(s);
  assertEquals(r.status, 200);
  assertEquals(r.body.steps.orphanUploads, { folders: 1, objects: 2, failed: 0, deferred: 0 });
  assertEquals([...s.db.objects].sort(), [
    `drafts/${live}/0.jpg`, `drafts/${ordered}/0.jpg`, `drafts/${fresh}/0.jpg`, `drafts/${mixed}/0.jpg`, `drafts/${mixed}/1.jpg`, 'orders/o1/0.jpg',
  ].sort());
  assert(!r.text.includes(orphan), 'counts only');
  const again = await run(s);
  assertEquals(again.body.steps.orphanUploads, { folders: 0, objects: 0, failed: 0, deferred: 0 });
});

Deno.test('orphanUploads removes at most 200 folders a run; the rest are deferred to tomorrow', async () => {
  const s = setup();
  for (let i = 0; i < 205; i++) {
    const p = `drafts/${crypto.randomUUID()}/0.jpg`;
    s.db.objects.add(p);
    s.db.objectTimes.set(p, agoD(3 * DAY));
  }
  const r = await run(s);
  assertEquals(r.body.steps.orphanUploads, { folders: 200, objects: 200, failed: 0, deferred: 5 });
  assertEquals(s.db.objects.size, 5);
});

Deno.test('orphanBriefs removes a briefs/ object over a day old that no briefs row references, at most 200 a run', async () => {
  const s = setup();
  const o = await seedOrder(s.db, {});
  const put = (p: string, ago: number) => (s.db.briefObjects.set(p, new Uint8Array([1])), s.db.briefObjectTimes.set(p, agoD(ago)));
  const kept = `${o.id}/v1-${crypto.randomUUID()}.pdf`;
  const orphan = `${o.id}/v2-${crypto.randomUUID()}.pdf`;
  const young = `${o.id}/v3-${crypto.randomUUID()}.pdf`;
  const legacy = `${o.id}/legacy.pdf`;
  put(legacy, 9 * DAY); // referenced only by orders.brief_path (an order from before versions)
  o.brief_path = legacy;
  put(kept, 5 * DAY);
  put(orphan, 2 * DAY);
  put(young, H); // an upload that is still being sent
  s.db.briefs.push({ id: 1, order_id: o.id, version: 1, markdown: null, pdf_path: kept, counted: false, created_at: agoD(5 * DAY) });
  const r = await run(s);
  assertEquals(r.body.steps.orphanBriefs, { removed: 1, failed: 0, deferred: 0 });
  assertEquals([...s.db.briefObjects.keys()].sort(), [kept, young, legacy].sort());
  assert(!r.text.includes(o.id), 'counts only');

  for (let i = 0; i < 203; i++) put(`${o.id}/v9-${crypto.randomUUID()}.pdf`, 3 * DAY);
  const big = await run(s);
  assertEquals(big.body.steps.orphanBriefs, { removed: 200, failed: 0, deferred: 3 });
  assertEquals(s.db.briefObjects.size, 3 + 3);
});

Deno.test('orphanUploads and orphanBriefs: a storage failure on one folder is counted and the rest go on', async () => {
  const s = setup();
  const a = 'aaaaaaaa-0000-4000-8000-00000000000a';
  const b = 'aaaaaaaa-0000-4000-8000-00000000000b';
  for (const id of [a, b]) {
    s.db.objects.add(`drafts/${id}/0.jpg`);
    s.db.objectTimes.set(`drafts/${id}/0.jpg`, agoD(3 * DAY));
  }
  const real = s.db.removeDraftObjects.bind(s.db);
  s.db.removeDraftObjects = (id) => id === a ? Promise.reject(new Error('storage_error')) : real(id);
  const r = await run(s);
  assertEquals(r.body.steps.orphanUploads, { folders: 1, objects: 1, failed: 1, deferred: 0 });
  assertEquals(r.body.ok, false);
  assert(r.logs.includes('orphan_uploads_failed'));
});

Deno.test('the clean-up and the orphan sweeps run last, after holds, capturing and stuck', async () => {
  const r = await run(setup());
  assertEquals(Object.keys(r.body.steps), ['reminders', 'expire', 'holds', 'keepalive', 'rateHits', 'capturing', 'stuck', 'hostingEnding', 'hostingExpired',
    'clientData', 'orphanUploads', 'orphanBriefs']);
});

Deno.test('the orphan sweeps stop at the 45 s budget: the rest are deferred (counts only) and left for tomorrow', async () => {
  const s = setup();
  const o = await seedOrder(s.db, {});
  for (let i = 0; i < 3; i++) {
    const p = `drafts/${crypto.randomUUID()}/0.jpg`;
    s.db.objects.add(p);
    s.db.objectTimes.set(p, agoD(3 * DAY));
    const b = `${o.id}/v9-${crypto.randomUUID()}.pdf`;
    s.db.briefObjects.set(b, new Uint8Array([1]));
    s.db.briefObjectTimes.set(b, agoD(3 * DAY));
  }
  // the earlier steps took 44 s; each folder removal takes 1.5 s more
  const real = s.db.removeDraftObjects.bind(s.db);
  s.db.purgeRateHits = () => (s.setClock(new Date(T0.getTime() + 44_000)), Promise.resolve(0));
  s.db.removeDraftObjects = async (id) => {
    const n = await real(id);
    s.setClock(new Date(s.deps.now().getTime() + 1_500));
    return n;
  };
  const r = await run(s);
  assertEquals(r.body.steps.orphanUploads, { folders: 1, objects: 1, failed: 0, deferred: 2 });
  assertEquals(r.body.steps.orphanBriefs, { removed: 0, failed: 0, deferred: 3 });
  assertEquals(r.body.ok, true, 'deferred is not a failure');
  assertEquals(s.db.objects.size, 2);
  assertEquals(s.db.briefObjects.size, 3);
  assert(!r.text.includes(o.id), 'counts only');
  s.setClock(new Date(T0.getTime() + DAY)); // tomorrow, a fresh budget
  s.db.purgeRateHits = () => Promise.resolve(0);
  const next = await run(s);
  assertEquals(next.body.steps.orphanUploads.deferred + next.body.steps.orphanBriefs.deferred, 0);
  assertEquals([s.db.objects.size, s.db.briefObjects.size], [0, 0]);
});

// ---------- Task 15: the end of hosting ----------

/** A finished order hosted until `inDays` from the clock, its handover zip in the `handovers` bucket. */
async function seedHosted(s: ReturnType<typeof setup>, inDays: number, over = {}) {
  const o = await seedOrder(s.db, {
    id: crypto.randomUUID(), stage: 'complete', payment_state: 'captured', app_slug: 'nw-abcdefghij', app_url: 'https://nw-abcdefghij.pages.dev',
    delivered_at: new Date(T0.getTime() - 40 * DAY).toISOString(), handover_sent_at: new Date(T0.getTime() - (30 - inDays) * DAY).toISOString(),
    hosted_until: new Date(T0.getTime() + inDays * DAY).toISOString(), handover_zip_path: 'nw-abcdefghij/handover-b7.zip', ...over,
  });
  if (o.handover_zip_path) s.db.handoverZips.add(o.handover_zip_path);
  return o;
}

Deno.test('hostingEnding: 7 days before hosted_until the client gets the hosting_ending email, once, with their order link and the date', async () => {
  const s = setup();
  const o = await seedHosted(s, 6.5, { number: 1007 });
  await seedHosted(s, 8, { number: 1008, app_slug: 'nw-bbbbbbbbbb', handover_zip_path: null }); // not yet
  const r = await run(s);
  assertEquals(r.body.steps.hostingEnding, { due: 1, sent: 1, skipped: 0, failed: 0 });
  assertEquals(s.mail.length, 1);
  assertEquals(s.mail[0].to, o.client_email);
  assert(s.mail[0].body.includes('We host your app for order #1007 until Sat 12 Dec 2026.'), s.mail[0].body);
  assert(s.mail[0].body.includes('https://ninthwindow.app/#order-'), 'the order page link');
  assert(s.db.orderEvents.some((e) => e.order_id === o.id && e.kind === 'email_hosting_ending' && e.detail.sent_at));
  assert(!r.text.includes(o.id) && !r.text.includes('1007') && !r.text.includes('ann@'), 'counts only');

  s.setClock(new Date(T0.getTime() + DAY));
  const next = await run(s);
  assertEquals(next.body.steps.hostingEnding, { due: 1, sent: 1, skipped: 0, failed: 0 }, 'the other order\'s turn');
  assertEquals(s.mail.length, 2, 'the first is not sent again');
});

Deno.test('hostingEnding: a failed send releases the claim and tomorrow\'s run sends it; no client email: nothing', async () => {
  const s = setup({ resendReplies: [500] });
  await seedHosted(s, 5);
  await seedHosted(s, 5, { number: 1002, client_email: null, app_slug: 'nw-bbbbbbbbbb' });
  const r = await run(s);
  assertEquals(r.body.steps.hostingEnding, { due: 1, sent: 0, skipped: 0, failed: 1 });
  assertEquals(r.body.ok, false);
  assert(r.logs.includes('hosting_ending_failed'), r.logs);
  assert(!s.db.orderEvents.some((e) => e.kind === 'email_hosting_ending'), 'claim released');
  s.setClock(new Date(T0.getTime() + DAY));
  const next = await run(s);
  assertEquals(next.body.steps.hostingEnding, { due: 1, sent: 1, skipped: 0, failed: 0 });
  assertEquals(s.mail.length, 1);
});

Deno.test('hostingExpired: after hosted_until the zip is deleted, an expired clean-up is queued and the zip path cleared, once', async () => {
  const s = setup();
  const o = await seedHosted(s, -0.5);
  s.db.handoverZips.add('nw-abcdefghij/handover-b5.zip'); // an older zip of the same app
  s.db.handoverZips.add('nw-zzzzzzzzzz/handover-b2.zip'); // another app's
  const live = await seedHosted(s, 3, { number: 1002, app_slug: 'nw-bbbbbbbbbb', handover_zip_path: 'nw-bbbbbbbbbb/handover-b9.zip' });
  const r = await run(s);
  assertEquals(r.body.steps.hostingExpired, { due: 1, expired: 1, zips: 2, failed: 0 });
  assertEquals([...s.db.handoverZips].sort(), ['nw-bbbbbbbbbb/handover-b9.zip', 'nw-zzzzzzzzzz/handover-b2.zip']);
  assertEquals(o.handover_zip_path, null);
  assertEquals(live.handover_zip_path, 'nw-bbbbbbbbbb/handover-b9.zip');
  assertEquals(s.db.cleanups.map((c) => [c.slug, c.reason, c.status]), [['nw-abcdefghij', 'expired', 'pending']]);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'hosting_expired').map((e) => [e.order_id, e.detail]),
    [[o.id, { slug: 'nw-abcdefghij', zip: true }]]);
  assertEquals(r.body.steps.hostingEnding.due, 1, 'the live one only: no reminder once hosting has ended');
  const again = await run(s);
  assertEquals(again.body.steps.hostingExpired, { due: 0, expired: 0, zips: 0, failed: 0 });
  assertEquals(s.db.cleanups.length, 1);
});

Deno.test('hostingExpired: only a complete order (a hosted_until left on an order at another stage is not expired)', async () => {
  const s = setup();
  const o = await seedHosted(s, -1, { stage: 'delivered' });
  const r = await run(s);
  assertEquals(r.body.steps.hostingExpired, { due: 0, expired: 0, zips: 0, failed: 0 });
  assertEquals([o.handover_zip_path, s.db.cleanups.length], ['nw-abcdefghij/handover-b7.zip', 0]);
});

Deno.test('hostingExpired: a storage failure leaves the order for tomorrow (nothing expired, nothing queued)', async () => {
  const s = setup();
  const o = await seedHosted(s, -1);
  s.db.removeHandoverZips = () => Promise.reject(new Error('storage_error'));
  const r = await run(s);
  assertEquals(r.body.steps.hostingExpired, { due: 1, expired: 0, zips: 0, failed: 1 });
  assertEquals(r.body.ok, false);
  assert(r.logs.includes('hosting_expire_failed storage_error'), r.logs);
  assertEquals([o.handover_zip_path, s.db.cleanups.length], ['nw-abcdefghij/handover-b7.zip', 0]);
});

// ---------- the 90-day clean-up of client data (0045) ----------

/** A finished order with a file in every bucket, a brief, a note and its words; hosting ended `ago` days before the clock. */
async function seedFinished(s: ReturnType<typeof setup>, ago: number, over = {}) {
  const o = await seedOrder(s.db, {
    id: crypto.randomUUID(), stage: 'complete', payment_state: 'captured', first_name: 'Ann', client_email: 'ann@example.com',
    hosted_until: agoD(ago * DAY), summary: { cards: [{ key: 'idea', text: 'a plant app' }] }, answers: { idea: 'a plant app' },
    build_plan: 'Build a plant app', ...over,
  });
  o.uploads = [{ path: `orders/${o.id}/0.jpg` }];
  o.brief_path = `${o.id}/v1.pdf`;
  s.db.orderEvents.push({ order_id: o.id, kind: 'hosting_expired', detail: {}, at: agoD(ago * DAY) });
  s.db.objects.add(`orders/${o.id}/0.jpg`);
  s.db.briefObjects.set(o.brief_path, new Uint8Array([1]));
  s.db.notePhotos.add(`${o.id}/p.jpg`);
  s.db.mockupObjects.set(`${o.id}/d1-b1/shot-1.png`, new Uint8Array([1]));
  s.db.briefs.push({ id: s.db.briefs.length + 1, order_id: o.id, version: 1, markdown: 'A plant app', pdf_path: o.brief_path, counted: false,
    created_at: agoD(100 * DAY) });
  const round = s.db.rounds.length + 1;
  s.db.rounds.push({ id: round, order_id: o.id, number: 1, status: 'delivered', sent_at: agoD(130 * DAY), due_at: null, delivered_at: agoD(129 * DAY),
    counted: true, raw_words: 'make it green' });
  s.db.notes.push({ id: round, round_id: round, order_id: o.id, position: 1, text: 'Make it green', kind: 'change', tag: null, flagged: false,
    flag_reason: null, ruling: null, ruling_reason: null, photo_path: `${o.id}/p.jpg` });
  return o;
}
const files = (s: ReturnType<typeof setup>) => [s.db.objects.size, s.db.briefObjects.size, s.db.notePhotos.size, s.db.mockupObjects.size];

Deno.test('clientData: 90 days after hosting ended the files and words are deleted, once; the order record stays', async () => {
  const s = setup();
  const o = await seedFinished(s, 90.5);
  const newer = await seedFinished(s, 89.5, { number: 1002 });
  const r = await run(s);
  assertEquals(r.body.steps.clientData, { due: 1, deleted: 1, objects: 4, skipped: 0, failed: 0, deferred: 0 });
  assertEquals(files(s), [1, 1, 1, 1], "the newer order's files stay");
  assertEquals([o.summary, o.answers, o.uploads, o.brief_path, o.build_plan], [null, null, null, null, null]);
  assertEquals([o.first_name, o.client_email, o.stage, o.payment_state], ['Ann', 'ann@example.com', 'complete', 'captured']);
  assertEquals([s.db.briefs, s.db.notes].map((rows) => rows.map((x) => x.order_id)), [[newer.id], [newer.id]]);
  assertEquals(s.db.rounds.map((x) => x.raw_words), [null, 'make it green']);
  assertEquals(newer.answers, { idea: 'a plant app' });
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'client_data_deleted').map((e) => [e.order_id, e.detail]),
    [[o.id, { briefs: 1, drafts: 0, notes: 1 }]]);
  assert(!r.text.includes(o.id) && !r.logs.includes(o.id), 'counts only');
  const again = await run(s);
  assertEquals(again.body.steps.clientData, { due: 0, deleted: 0, objects: 0, skipped: 0, failed: 0, deferred: 0 });
});

Deno.test('clientData: an order that closed without a build goes 90 days after it closed; an open one never', async () => {
  const s = setup();
  const closed = await seedFinished(s, 0, { stage: 'declined', payment_state: 'released', hosted_until: null });
  const recent = await seedFinished(s, 0, { number: 1002, stage: 'declined', payment_state: 'released', hosted_until: null });
  const open = await seedFinished(s, 0, { number: 1003, stage: 'brief', payment_state: 'held', hosted_until: null });
  for (const [o, days] of [[closed, 91], [recent, 60], [open, 200]] as const) {
    s.db.orderEvents.push({ order_id: o.id, kind: 'order_declined', detail: {}, at: agoD(days * DAY) });
  }
  const r = await run(s);
  assertEquals([r.body.steps.clientData.due, r.body.steps.clientData.deleted], [1, 1]);
  assertEquals([closed.answers, recent.answers, open.answers], [null, { idea: 'a plant app' }, { idea: 'a plant app' }]);
});

Deno.test('clientData: a storage failure leaves the order for tomorrow, words and all', async () => {
  const s = setup();
  const o = await seedFinished(s, 91);
  const real = s.db.removeOrderObjects.bind(s.db);
  s.db.removeOrderObjects = () => Promise.reject(new Error('storage_error'));
  const r = await run(s);
  assertEquals(r.body.steps.clientData, { due: 1, deleted: 0, objects: 0, skipped: 0, failed: 1, deferred: 0 });
  assertEquals(r.body.ok, false);
  assert(r.logs.includes('client_data_failed storage_error'), r.logs);
  assertEquals(o.answers, { idea: 'a plant app' });
  s.db.removeOrderObjects = real;
  assertEquals((await run(s)).body.steps.clientData.deleted, 1);
});

Deno.test('clientData: past the 45 s budget nothing is touched; tomorrow does it', async () => {
  const s = setup();
  const o = await seedFinished(s, 91);
  s.db.purgeRateHits = () => (s.setClock(new Date(T0.getTime() + 46_000)), Promise.resolve(0));
  const r = await run(s);
  assertEquals(r.body.steps.clientData, { due: 1, deleted: 0, objects: 0, skipped: 0, failed: 0, deferred: 1 });
  assertEquals([o.answers, files(s)], [{ idea: 'a plant app' }, [1, 1, 1, 1]]);
});
