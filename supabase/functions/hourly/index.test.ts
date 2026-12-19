import { assert, assertEquals } from 'jsr:@std/assert@1';
import { PDFDocument } from 'npm:pdf-lib@1.17.1';
import { type CleanupRow, createFakeDb, type NoteRow, type RoundRow } from '../_shared/db.ts';
import { captureLogs, seedOrder } from '../_shared/orderTestKit.ts';
import { makeHandler as hourly } from './index.ts';

const T0 = new Date('2026-12-08T09:41:00Z');
const H = 3_600_000;
const CRON = 'cron-secret-'.padEnd(40, 'c');
const ago = (h: number) => new Date(T0.getTime() - h * H).toISOString();
const ahead = (h: number) => new Date(T0.getTime() + h * H).toISOString();

function setup(opts: {
  pushover?: 'ok' | 'down'; resend?: 'ok' | 'down'; env?: Record<string, string | undefined>;
  /** PaymentIntent id -> status, as Stripe answers a retrieve; a cancel answers canceled. */
  stripe?: Record<string, string>;
  /** What GitHub answers a workflow dispatch. */
  github?: number;
} = {}) {
  let clock = T0;
  const db = createFakeDb(() => clock);
  // these tests were written for the 72-hour brief promise; the brief-due alert timing is not what they test
  db.ownerSettings.briefHours = 72;
  const pushes: URLSearchParams[] = [];
  const mail: string[] = [];
  const mailText: string[] = [];
  const stripeCalls: string[] = [];
  const kicks: { secret: string; body: unknown }[] = [];
  const ghCalls: string[] = [];
  /** Each dispatch's workflow file and inputs, e.g. 'ops.yml {"cleanup_id":"1"}'. */
  const ghDispatches: string[] = [];
  let github = opts.github ?? 204;
  let pushover = opts.pushover ?? 'ok';
  let resend = opts.resend ?? 'ok';
  const mailHtml: string[] = [];
  const f = ((url: string, init: RequestInit = {}) => {
    if (url === 'https://api.pushover.net/1/messages.json') {
      if (pushover === 'down') return Promise.resolve(new Response('{}', { status: 500 }));
      pushes.push(new URLSearchParams(String(init.body)));
      return Promise.resolve(Response.json({ status: 1 }));
    }
    if (url === 'https://api.resend.com/emails') {
      if (resend === 'down' && JSON.parse(String(init.body)).to !== 'owner@ninthwindow.app') return Promise.resolve(new Response('{}', { status: 500 }));
      mailHtml.push(JSON.parse(String(init.body)).html);
      mail.push(JSON.parse(String(init.body)).subject);
      mailText.push(JSON.parse(String(init.body)).text);
      return Promise.resolve(Response.json({ id: 'e1' }));
    }
    if (url.endsWith('/functions/v1/brief-draft')) {
      kicks.push({ secret: (init.headers as Record<string, string>)['x-cron-secret'], body: JSON.parse(String(init.body)) });
      return Promise.resolve(Response.json({ outcome: 'ready' }));
    }
    if (url.startsWith('https://api.github.com/')) {
      ghCalls.push(url);
      const wf = /\/workflows\/([\w.]+)\/dispatches$/.exec(url)?.[1];
      if (wf) ghDispatches.push(`${wf} ${JSON.stringify(JSON.parse(String(init.body)).inputs)}`);
      return Promise.resolve(new Response(null, { status: github }));
    }
    const pi = /^https:\/\/api\.stripe\.com\/v1\/payment_intents\/(\w+)(\/cancel)?$/.exec(url);
    if (pi && opts.stripe?.[pi[1]]) {
      stripeCalls.push(`${init.method ?? 'GET'} ${pi[1]}${pi[2] ?? ''} ${(init.headers as Record<string, string>)['idempotency-key'] ?? ''}`.trim());
      return Promise.resolve(Response.json({ id: pi[1], status: pi[2] ? 'canceled' : opts.stripe[pi[1]] }));
    }
    return Promise.reject(new Error(`unexpected ${url}`));
  }) as unknown as typeof fetch;
  const vars: Record<string, string | undefined> = {
    DAILY_CRON_SECRET: CRON, PUSHOVER_APP_TOKEN: 'tok', PUSHOVER_USER_KEY: 'usr', OWNER_EMAIL: 'owner@ninthwindow.app',
    RESEND_API_KEY: 'rk', EMAIL_FROM: 'NinthWindow <hello@ninthwindow.app>', STRIPE_SECRET_KEY: 'sk_test_1', SUPABASE_URL: 'https://proj.supabase.co',
    ORDER_TOKEN_SECRET: 'order-token-secret-0123456789abcdef', STUDIO_REPO: 'acme/studio', STUDIO_GITHUB_TOKEN: 'ghp_x', ...opts.env,
  };
  const deps = { db, fetch: f, now: () => clock, env: (k: string) => vars[k] };
  return { db, kicks, ghCalls, ghDispatches, setGithub: (n: number) => (github = n), pushes, mail, mailText, mailHtml, stripeCalls, deps, setResend: (m: 'ok' | 'down') => (resend = m), setPushover: (m: 'ok' | 'down') => (pushover = m), setClock: (d: Date) => (clock = d) };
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

Deno.test('holdEnding raises hold_ending:<orderId>:<hold_expires_at>, with "final brief, not approved" only once all 3 changes are used', async () => {
  const s = setup();
  const exp1 = ahead(20);
  const exp2 = ahead(3);
  const exp3 = ahead(4);
  const waiting = await seedOrder(s.db, { number: 1001, stage: 'submitted', payment_state: 'held', hold_expires_at: exp1 });
  const final = await seedOrder(s.db, { number: 1002, stage: 'brief', payment_state: 'held', hold_expires_at: exp2, brief_changes: 3 });
  const changing = await seedOrder(s.db, { number: 1005, stage: 'brief', payment_state: 'held', hold_expires_at: exp3, brief_changes: 2 });
  await seedOrder(s.db, { number: 1003, stage: 'submitted', payment_state: 'held', hold_expires_at: ahead(30) });
  await seedOrder(s.db, { number: 1004, stage: 'approved', payment_state: 'captured', hold_expires_at: ahead(2) });
  const r = await run(s);
  assertEquals(r.body.steps.holdEnding, { due: 3, raised: 3, duplicate: 0, failed: 0, deferred: 0 });
  const rows = s.db.ownerAlerts.filter((a) => a.kind === 'hold_ending');
  assertEquals(rows.map((a) => a.dedupe_key).sort(),
    [`hold_ending:${waiting.id}:${exp1}`, `hold_ending:${final.id}:${exp2}`, `hold_ending:${changing.id}:${exp3}`].sort());
  assertEquals(rows.find((a) => a.order_id === waiting.id)!.title, 'Hold ends in under a day · #1001 · two_weeks');
  assertEquals(rows.find((a) => a.order_id === final.id)!.title, 'Hold ends in under a day · #1002 · two_weeks · final brief, not approved');
  assertEquals(rows.find((a) => a.order_id === changing.id)!.title, 'Hold ends in under a day · #1005 · two_weeks', 'a change is still left: not final');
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
  assertEquals(r.body.steps.events, { due: 9, raised: 9, duplicate: 0, failed: 0, deferred: 0, repeated: 0 });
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
  assertEquals(second.body.steps.events, { due: 1, raised: 0, duplicate: 1, failed: 0, deferred: 0, repeated: 0 });
  assertEquals(second.body.steps.retry, { due: 0, sent: 0, failed: 0, deferred: 0 });
  assertEquals(s.db.ownerAlerts.length, 3);
  assertEquals(s.pushes.length, n);
  assertEquals(second.body.ok, true);
});

Deno.test('a stuck order is told again the next UTC day (a new event), once, by re-sending its open alert: no second row', async () => {
  const s = setup();
  const o = await seedOrder(s.db, { number: 1001, stage: 'submitted', payment_state: 'fee_paid', created_at: ago(5), client_email: null });
  await s.db.flagStuckOrders();
  await run(s);
  assertEquals(s.pushes.length, 1);
  s.setClock(new Date(T0.getTime() + 24 * H));
  await s.db.flagStuckOrders();
  const day2 = await run(s);
  assertEquals(day2.body.steps.events, { due: 1, raised: 0, duplicate: 0, failed: 0, deferred: 0, repeated: 1 });
  const again = await run(s);
  assertEquals(again.body.steps.events, { due: 0, raised: 0, duplicate: 0, failed: 0, deferred: 0, repeated: 0 });
  assertEquals(again.body.steps.retry.due, 0, 'the repeat was delivered: nothing left to retry');
  const rows = s.db.ownerAlerts.filter((a) => a.order_id === o.id && a.kind === 'stuck');
  assertEquals(rows.length, 1, 'one row on the Floor, however many days');
  assertEquals(rows[0].sent_at, new Date(T0.getTime() + 24 * H).toISOString(), 'sent again on day 2');
  assertEquals(s.pushes.length, 2, 'the siren once a day');
  assertEquals(s.pushes[1].get('priority'), '2');
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'owner_alert_repeated').length, 1);
});

Deno.test('after Done, a still-stuck order raises no new stuck alert for that reason; another reason still alerts', async () => {
  const s = setup();
  const o = await seedOrder(s.db, { number: 1001, stage: 'submitted', payment_state: 'fee_paid', created_at: ago(5), client_email: null });
  await s.db.flagStuckOrders();
  await run(s);
  const [first] = s.db.ownerAlerts;
  assertEquals(await s.db.dismissAlert(first.id), true); // the owner taps Done
  s.setClock(new Date(T0.getTime() + 24 * H));
  await s.db.flagStuckOrders();
  const day2 = await run(s);
  assertEquals(day2.body.steps.events, { due: 0, raised: 0, duplicate: 0, failed: 0, deferred: 0, repeated: 0 });
  s.setClock(new Date(T0.getTime() + 48 * H));
  await s.db.flagStuckOrders();
  await run(s);
  assertEquals(s.db.ownerAlerts.length, 1, 'no new row');
  assertEquals(s.pushes.length, 1, 'no new siren');
  assert(first.dismissed_at, 'and the dismissed one stays dismissed');

  s.db.orderEvents.push({ order_id: o.id, kind: 'stuck_hold_orphaned', detail: {}, at: s.deps.now().toISOString() });
  const other = await run(s);
  assertEquals(other.body.steps.events.raised, 1, 'a different stuck reason is its own alert');
  assertEquals(s.db.ownerAlerts.filter((a) => !a.dismissed_at).length, 1);
});

Deno.test('several days of unhandled stuck events (e.g. after an outage) raise one alert, from the newest', async () => {
  const s = setup();
  const o = await seedOrder(s.db, { number: 1001, stage: 'submitted', payment_state: 'fee_paid', created_at: ago(50), client_email: null });
  s.db.orderEvents.push({ order_id: o.id, kind: 'stuck_fee_paid', detail: {}, at: ago(30) });
  s.db.orderEvents.push({ order_id: o.id, kind: 'stuck_fee_paid', detail: {}, at: ago(6) });
  const r = await run(s);
  assertEquals(r.body.steps.events, { due: 1, raised: 1, duplicate: 0, failed: 0, deferred: 0, repeated: 0 });
  assertEquals(s.db.ownerAlerts.length, 1);
});

Deno.test('a repeat that cannot be delivered stays unsent for the retry step', async () => {
  const s = setup();
  const o = await seedOrder(s.db, { number: 1001, stage: 'submitted', payment_state: 'fee_paid', created_at: ago(5), client_email: null });
  await s.db.flagStuckOrders();
  await run(s);
  s.setPushover('down');
  const env = s.deps.env;
  s.deps.env = (k: string) => (k === 'OWNER_EMAIL' ? undefined : env(k)); // and no email fallback
  s.setClock(new Date(T0.getTime() + 24 * H));
  await s.db.flagStuckOrders();
  const day2 = await run(s);
  assertEquals(day2.body.steps.events, { due: 1, raised: 0, duplicate: 0, failed: 1, deferred: 0, repeated: 1 });
  assertEquals(day2.body.ok, false);
  const [row] = s.db.ownerAlerts.filter((a) => a.order_id === o.id);
  assertEquals([row.sent_at, row.send_attempts], [null, 1]);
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

// ---------- spec §13: secondChance closes lapsed chances brief-only ----------

const LAPSED = { stage: 'brief', second_chance_until: ago(1) };

Deno.test('secondChance: an expired hold whose window passed closes brief-only, emails the client once, dismisses the alerts', async () => {
  const s = setup({ stripe: { pi_old: 'canceled' } });
  const o = await seedOrder(s.db, { ...LAPSED, payment_state: 'hold_expired', hold_intent: 'pi_old' });
  await s.db.addOwnerAlert({ orderId: o.id, kind: 'hold_lapsed', dedupeKey: `hold_lapsed:${o.id}`, priority: 1, title: 'Hold lapsed' });
  s.db.ownerAlerts[0].sent_at = T0.toISOString();
  const r = await run(s);
  assertEquals(r.status, 200);
  assertEquals(r.body.steps.secondChance, { due: 1, closed: 1, skipped: 0, failed: 0, deferred: 0 });
  assertEquals([o.stage, o.payment_state], ['declined', 'hold_expired']);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'brief_only').length, 1);
  assertEquals(s.stripeCalls, ['GET pi_old'], 'an intent already cancelled is not cancelled again');
  assertEquals(s.mail, ['Your NinthWindow order is closed']);
  assert(s.mailText[0].includes('Your order is closed. Your brief is yours to keep. You can start a new order any time.'));
  assert(s.mailText[0].includes('https://ninthwindow.app/#order-'));
  assert(s.db.ownerAlerts[0].dismissed_at, 'hold_lapsed dismissed');
  assert(!r.text.includes(o.id) && !r.text.includes('1001'), 'counts only');

  const again = await run(s);
  assertEquals(again.body.steps.secondChance, { due: 0, closed: 0, skipped: 0, failed: 0, deferred: 0 });
  assertEquals(s.mail.length, 1);
});

Deno.test('secondChance: an unconfirmed second hold is cancelled (cancel-<pi>-brief-only) before the close', async () => {
  const s = setup({ stripe: { pi_rehold: 'requires_confirmation' } });
  const o = await seedOrder(s.db, { ...LAPSED, payment_state: 'hold_failed', hold_intent: 'pi_rehold', second_chance_used: true });
  const r = await run(s);
  assertEquals(r.body.steps.secondChance.closed, 1);
  assertEquals(s.stripeCalls, ['GET pi_rehold', 'POST pi_rehold/cancel cancel-pi_rehold-brief-only']);
  assertEquals([o.stage, o.payment_state], ['declined', 'released']);
  assertEquals(s.mail, ['Your NinthWindow order is closed']);
});

Deno.test('secondChance (Review Focus 5): a second hold already requires_capture is never closed or cancelled', async () => {
  for (const status of ['requires_capture', 'processing', 'succeeded']) {
    const s = setup({ stripe: { pi_rehold: status } });
    const o = await seedOrder(s.db, { ...LAPSED, payment_state: 'hold_failed', hold_intent: 'pi_rehold', second_chance_used: true });
    const r = await run(s);
    assertEquals(r.body.steps.secondChance, { due: 1, closed: 0, skipped: 1, failed: 0, deferred: 0 }, status);
    assertEquals(s.stripeCalls, ['GET pi_rehold'], 'read, never cancelled');
    assertEquals([o.stage, o.payment_state], ['brief', 'hold_failed']);
    assertEquals(s.db.orderEvents.filter((e) => e.kind === 'brief_only').length, 0);
    assertEquals(s.mail, []);
  }
});

Deno.test('secondChance (R16): a second hold that also ran out closes brief-only once the window has passed', async () => {
  const s = setup({ stripe: { pi_rehold: 'canceled' } });
  const open = await seedOrder(s.db, { stage: 'brief', payment_state: 'hold_expired', hold_intent: 'pi_rehold', second_chance_used: true,
    second_chance_until: ahead(5) });
  const r1 = await run(s);
  assertEquals(r1.body.steps.secondChance.due, 0, 'not before the window passes');
  s.setClock(new Date(T0.getTime() + 6 * H));
  const r2 = await run(s);
  assertEquals(r2.body.steps.secondChance.closed, 1);
  assertEquals([open.stage, open.payment_state], ['declined', 'hold_expired']);
});

Deno.test('secondChance: a Stripe failure leaves the order for next hour (failed, ok false); open windows and held orders are left alone', async () => {
  const s = setup({ stripe: {} });
  const o = await seedOrder(s.db, { ...LAPSED, payment_state: 'hold_failed', hold_intent: 'pi_unknown', second_chance_used: true });
  await seedOrder(s.db, { stage: 'brief', payment_state: 'hold_expired', second_chance_until: ahead(1), id: crypto.randomUUID(), number: 1002 });
  await seedOrder(s.db, { ...LAPSED, payment_state: 'held', id: crypto.randomUUID(), number: 1003 });
  const r = await run(s);
  assertEquals(r.status, 200);
  assertEquals(r.body.ok, false);
  assertEquals(r.body.steps.secondChance, { due: 1, closed: 0, skipped: 0, failed: 1, deferred: 0 });
  assertEquals([o.stage, o.payment_state], ['brief', 'hold_failed']);
  assert(r.logs.includes('second_chance_failed'), r.logs);
});

// ---------- the brief_only_closed email is claimed, retried and never sent with an empty link ----------

Deno.test('secondChance: a failed brief_only_closed email is retried on a later run, once, with the claim released between', async () => {
  const s = setup({ stripe: { pi_old: 'canceled' }, resend: 'down' });
  const o = await seedOrder(s.db, { ...LAPSED, payment_state: 'hold_expired', hold_intent: 'pi_old' });
  const first = await run(s);
  assertEquals(first.body.steps.secondChance, { due: 1, closed: 1, skipped: 0, failed: 1, deferred: 0 });
  assertEquals(first.body.ok, false);
  assertEquals([o.stage, s.mail.length], ['declined', 0]);
  assert(!s.db.orderEvents.some((e) => e.kind === 'email_brief_only_closed'), 'the claim was released');
  assert(first.logs.includes('brief_only_email_failed'));

  s.setResend('ok');
  const second = await run(s);
  assertEquals(second.body.steps.secondChance, { due: 0, closed: 0, skipped: 0, failed: 0, deferred: 0 });
  assertEquals(s.mail, ['Your NinthWindow order is closed']);
  assert(s.mailText[0].includes('https://ninthwindow.app/#order-'));
  assertEquals(second.body.ok, true);

  const third = await run(s);
  assertEquals(s.mail.length, 1, 'sent once, marked sent, never again');
  assertEquals(third.body.steps.secondChance.failed, 0);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'email_brief_only_closed' && e.detail.sent_at).length, 1);
});

Deno.test('secondChance: the retry gives up quietly for an order with no client email, and an in-flight claim is left alone', async () => {
  const s = setup({ stripe: { pi_old: 'canceled', pi_two: 'canceled' } });
  await seedOrder(s.db, { ...LAPSED, payment_state: 'hold_expired', hold_intent: 'pi_old', client_email: null });
  const flight = await seedOrder(s.db, { ...LAPSED, id: crypto.randomUUID(), number: 1002, payment_state: 'hold_expired', hold_intent: 'pi_two' });
  await s.db.claimOrderEmail(flight.id, 'email_brief_only_closed'); // another run is sending it right now
  const r = await run(s);
  assertEquals(r.body.steps.secondChance, { due: 2, closed: 2, skipped: 0, failed: 0, deferred: 0 });
  assertEquals(s.mail.length, 0);
});

Deno.test('secondChance: with no order link available the email goes out without the button, never with an empty href', async () => {
  const s = setup({ stripe: { pi_old: 'canceled' }, env: { ORDER_TOKEN_SECRET: undefined } });
  await seedOrder(s.db, { ...LAPSED, payment_state: 'hold_expired', hold_intent: 'pi_old' });
  const r = await run(s);
  assertEquals(r.body.steps.secondChance, { due: 1, closed: 1, skipped: 0, failed: 0, deferred: 0 });
  assertEquals(s.mail, ['Your NinthWindow order is closed']);
  assert(!/href=""/.test(s.mailHtml[0]) && !s.mailHtml[0].includes('Read your brief'), 'no button');
  assert(s.mailText[0].includes('Your order is closed.'));
});

const AUTO = (over = {}) => ({ stage: 'approved', payment_state: 'captured', approved_at: ago(30), build_plan: 'Make it blue', app_slug: 'nw-abcdefghij', ...over });

Deno.test('autoBuild: a candidate with a plan is started and dispatched once, with a build_auto alert', async () => {
  const s = setup();
  const o = await seedOrder(s.db, AUTO());
  const r = await run(s);
  assertEquals(r.body.steps.autoBuild, { started: 1, failed: 0, noPlan: 0, skipped: 0 });
  assertEquals([s.ghCalls.length, o.stage, s.db.builds[0].started_by], [1, 'building', 'auto']);
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.title]), [['build_auto', 'build_auto:1', `Auto-build started: #${o.number} ${o.plan}`]]);
  assertEquals((await run(s)).body.steps.autoBuild, { started: 0, failed: 0, noPlan: 0, skipped: 0 });
  assertEquals(s.ghCalls.length, 1);
});

Deno.test('autoBuild: GitHub refuses the dispatch: the stage is back to approved and a build_failed alert is raised', async () => {
  const s = setup({ github: 500 });
  const o = await seedOrder(s.db, AUTO());
  const r = await run(s);
  assertEquals(r.body.steps.autoBuild, { started: 0, failed: 1, noPlan: 0, skipped: 0 });
  assertEquals([o.stage, s.db.builds[0].status, s.db.builds[0].summary], ['approved', 'failed', 'dispatch_failed']);
  assertEquals(keys(s), ['build_failed|build_failed:1']);
});

Deno.test('autoBuild: a candidate with no plan raises one no_plan alert, even run twice, and starts nothing', async () => {
  const s = setup();
  const o = await seedOrder(s.db, AUTO({ build_plan: null }));
  const r = await run(s);
  assertEquals(r.body.steps.autoBuild, { started: 0, failed: 0, noPlan: 1, skipped: 0 });
  await run(s);
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.title]), [['build_failed', `no_plan:${o.id}`, `Can't auto-start #${o.number}: no build plan`]]);
  assertEquals([s.db.builds.length, s.ghCalls.length], [0, 0]);
});

Deno.test('autoBuild: the owner tapping Start first (an open build) is skipped, with no dispatch', async () => {
  const s = setup();
  const o = await seedOrder(s.db, AUTO());
  const real = s.db.autoBuildCandidates.bind(s.db);
  s.db.autoBuildCandidates = async () => {
    const c = await real();
    await s.db.startBuild(o.id, 'build', 'owner', null); // the tap lands after the list was read
    return c;
  };
  const r = await run(s);
  assertEquals(r.body.steps.autoBuild, { started: 0, failed: 0, noPlan: 0, skipped: 1 });
  assertEquals([s.ghCalls.length, s.db.builds.length, s.db.ownerAlerts.length], [0, 1, 0]);
});

Deno.test('staleBuilds: a build with no report after 3 h is failed and alerted once; a newer one is left', async () => {
  const s = setup();
  const old = await seedOrder(s.db, AUTO({ number: 1001 }));
  const fresh = await seedOrder(s.db, AUTO({ number: 1002 }));
  await s.db.startBuild(old.id, 'build', 'owner', null);
  await s.db.startBuild(fresh.id, 'build', 'owner', null);
  s.db.builds[0].started_at = ago(4);
  s.db.builds[1].started_at = ago(1);
  const r = await run(s);
  assertEquals(r.body.steps.staleBuilds, { due: 1, raised: 1, duplicate: 0, failed: 0, deferred: 0 });
  assertEquals([s.db.builds[0].status, s.db.builds[0].summary, s.db.builds[1].status], ['failed', 'no_report', 'starting']);
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.title]), [['build_failed', 'build_failed:1', `Build failed: #1001 ${old.plan} (no report)`]]);
  assertEquals((await run(s)).body.steps.staleBuilds.due, 0);
});

Deno.test('staleBuilds: a stale build whose order moved on (cancelled) is failed quietly: no build_failed alert', async () => {
  const s = setup();
  const o = await seedOrder(s.db, AUTO());
  await s.db.startBuild(o.id, 'build', 'owner', null);
  s.db.builds[0].started_at = ago(4);
  o.stage = 'declined'; // Cancel and refund landed while the build ran
  const r = await run(s);
  assertEquals(r.body.steps.staleBuilds, { due: 0, raised: 0, duplicate: 0, failed: 0, deferred: 0 });
  assertEquals([s.db.builds[0].status, s.db.builds[0].summary], ['failed', 'stage_changed']);
  assertEquals(s.db.ownerAlerts.length, 0);
});

// ---------- Task 15: rounds, handover, promises, clean-ups ----------

let roundSeq = 100;
/** A delivered order (the plan running), as finish_build leaves it after the first delivery. */
const DELIVERED = (over = {}) => ({
  stage: 'delivered', payment_state: 'captured', approved_at: ago(100), build_plan: 'Make it blue', app_slug: 'nw-abcdefghij',
  delivered_at: ago(60), plan_ends_at: ahead(200), rounds_max: 14, ...over,
});
function addRound(s: ReturnType<typeof setup>, orderId: string, over: Partial<RoundRow> = {}): RoundRow {
  const n = s.db.rounds.filter((r) => r.order_id === orderId).length + 1;
  const sent = over.sent_at ?? ago(7);
  const r: RoundRow = {
    id: ++roundSeq, order_id: orderId, number: n, status: 'queued', sent_at: sent,
    due_at: new Date(new Date(sent).getTime() + 24 * H).toISOString(), delivered_at: null, counted: true, raw_words: null, ...over,
  };
  s.db.rounds.push(r);
  return r;
}
function addNote(s: ReturnType<typeof setup>, r: RoundRow, over: Partial<NoteRow> = {}): NoteRow {
  const n: NoteRow = {
    id: s.db.notes.length + 1, round_id: r.id, order_id: r.order_id, position: s.db.notes.filter((x) => x.round_id === r.id).length + 1,
    text: 'Make the button bigger', kind: 'change', tag: 'layout', flagged: false, flag_reason: null, ruling: null, ruling_reason: null,
    photo_path: null, ...over,
  };
  s.db.notes.push(n);
  return n;
}
const alertsOf = (s: ReturnType<typeof setup>, kind: string) => s.db.ownerAlerts.filter((a) => a.kind === kind);

Deno.test('autoRounds: a queued round auto_build_hours old starts a round build (auto), once, with a build_auto alert; round_received settled', async () => {
  const s = setup();
  const o = await seedOrder(s.db, DELIVERED());
  const r1 = addRound(s, o.id, { sent_at: ago(7) });
  const r2 = addRound(s, o.id, { sent_at: ago(1) });
  await s.db.addOwnerAlert({ orderId: o.id, kind: 'round_received', dedupeKey: `round_received:${r1.id}`, priority: 0, title: 'Round received' });
  const r = await run(s);
  assertEquals(r.body.steps.autoRounds, { started: 1, failed: 0, skipped: 0 });
  assertEquals(s.ghDispatches, ['build.yml {"build_id":"1"}']);
  const [b] = s.db.builds;
  assertEquals([b.kind, b.started_by, b.round_ids], ['round', 'auto', [r1.id, r2.id]], 'the queued rounds go together');
  assertEquals([r1.status, r2.status], ['building', 'building']);
  assertEquals(alertsOf(s, 'build_auto').map((a) => [a.dedupe_key, a.title]), [['build_auto:1', `Round auto-build started: #${o.number} ${o.plan}`]]);
  assert(alertsOf(s, 'round_received')[0].dismissed_at, 'the round is being built: round_received settled, as the owner\'s Start does');
  const again = await run(s);
  assertEquals(again.body.steps.autoRounds, { started: 0, failed: 0, skipped: 0 });
  assertEquals(s.ghDispatches.length, 1);
});

Deno.test('autoRounds: not too early, not with auto-build off, not while a round is in testing, not with a flagged note unruled', async () => {
  const s = setup();
  s.db.settings.auto_build_hours = 6; // written for the 6-hour wait (the default is 3 since 0031)
  const young = await seedOrder(s.db, DELIVERED({ id: crypto.randomUUID(), number: 1001 }));
  addRound(s, young.id, { sent_at: ago(5) });
  const checking = await seedOrder(s.db, DELIVERED({ id: crypto.randomUUID(), number: 1002 }));
  const testing = addRound(s, checking.id, { sent_at: ago(20), status: 'testing' });
  addRound(s, checking.id, { sent_at: ago(8) });
  const flagged = await seedOrder(s.db, DELIVERED({ id: crypto.randomUUID(), number: 1003 }));
  const fr = addRound(s, flagged.id, { sent_at: ago(8) });
  addNote(s, fr);
  const note = addNote(s, fr, { flagged: true, flag_reason: 'new feature', tag: 'feature' });
  const r = await run(s);
  assertEquals(r.body.steps.autoRounds, { started: 0, failed: 0, skipped: 0 });
  assertEquals([s.db.builds.length, s.ghDispatches.length, alertsOf(s, 'build_auto').length], [0, 0, 0]);
  assertEquals(testing.status, 'testing', 'the preview the owner is checking is not pulled back');

  note.ruling = 'let_through'; // the owner rules
  testing.status = 'delivered'; // and delivers the checked round
  s.setClock(new Date(T0.getTime() + 1 * H));
  const later = await run(s);
  assertEquals(later.body.steps.autoRounds, { started: 3, failed: 0, skipped: 0 });

  const off = setup();
  off.db.settings.auto_build_hours = null;
  const o = await seedOrder(off.db, DELIVERED());
  addRound(off, o.id, { sent_at: ago(30) });
  assertEquals((await run(off)).body.steps.autoRounds, { started: 0, failed: 0, skipped: 0 });
});

Deno.test('autoRounds: a refused dispatch re-queues the rounds and rings build_failed once; the next hour leaves them to the owner', async () => {
  const s = setup({ github: 500 });
  const o = await seedOrder(s.db, DELIVERED());
  const rd = addRound(s, o.id);
  const r = await run(s);
  assertEquals(r.body.steps.autoRounds, { started: 0, failed: 1, skipped: 0 });
  assertEquals(r.body.ok, false);
  assertEquals([rd.status, s.db.builds[0].status, s.db.builds[0].summary], ['queued', 'failed', 'dispatch_failed']);
  assertEquals(alertsOf(s, 'build_failed').map((a) => [a.dedupe_key, a.title]), [['build_failed:1', `Round build failed: #${o.number} ${o.plan}`]]);
  s.setGithub(204);
  const next = await run(s);
  assertEquals(next.body.steps.autoRounds, { started: 0, failed: 0, skipped: 0 }, 'no hourly retry loop');
  assertEquals(s.db.builds.length, 1);
});

Deno.test('autoRounds: the owner tapping Start first (an open build) is skipped, with no dispatch and no alert', async () => {
  const s = setup();
  const o = await seedOrder(s.db, DELIVERED());
  addRound(s, o.id);
  const real = s.db.autoRoundCandidates.bind(s.db);
  s.db.autoRoundCandidates = async () => {
    const c = await real();
    await s.db.startBuild(o.id, 'round', 'owner', null);
    return c;
  };
  const r = await run(s);
  assertEquals(r.body.steps.autoRounds, { started: 0, failed: 0, skipped: 1 });
  assertEquals([s.ghDispatches.length, alertsOf(s, 'build_auto').length], [0, 0]);
});

Deno.test('handovers: a closing order with no open round starts the handover build (auto) once; one with a queued round waits', async () => {
  const s = setup();
  const closing = await seedOrder(s.db, DELIVERED({ id: crypto.randomUUID(), number: 1001, closing_at: ago(1) }));
  const ended = await seedOrder(s.db, DELIVERED({ id: crypto.randomUUID(), number: 1002, plan_ends_at: ago(1), app_slug: 'nw-bbbbbbbbbb' }));
  const waiting = await seedOrder(s.db, DELIVERED({ id: crypto.randomUUID(), number: 1003, closing_at: ago(1), app_slug: 'nw-cccccccccc' }));
  addRound(s, waiting.id, { sent_at: ago(2) });
  const r = await run(s);
  assertEquals(r.body.steps.handovers, { started: 2, failed: 0, skipped: 0 });
  assertEquals(s.db.builds.filter((b) => b.kind === 'handover').map((b) => [b.order_id, b.started_by]).sort(),
    [[closing.id, 'auto'], [ended.id, 'auto']].sort());
  assertEquals(s.ghDispatches.filter((d) => d.startsWith('ops.yml')).length, 2);
  assert(ended.closing_at, 'the plan\'s end closes the job');
  assertEquals((await run(s)).body.steps.handovers, { started: 0, failed: 0, skipped: 0 }, 'not twice');
});

Deno.test('handovers: a refused dispatch rings build_failed (Handover failed) and is left to the owner', async () => {
  const s = setup({ github: 500 });
  const o = await seedOrder(s.db, DELIVERED({ closing_at: ago(1) }));
  const r = await run(s);
  assertEquals(r.body.steps.handovers, { started: 0, failed: 1, skipped: 0 });
  assertEquals(alertsOf(s, 'build_failed').map((a) => a.title), [`Handover failed: #${o.number} ${o.plan}`]);
  s.setGithub(204);
  assertEquals((await run(s)).body.steps.handovers, { started: 0, failed: 0, skipped: 0 });
});

const READY = (readyHoursAgo: number, over = {}) =>
  DELIVERED({ closing_at: ago(readyHoursAgo + 1), handover_ready_at: ago(readyHoursAgo), handover_zip_path: 'nw-abcdefghij/handover-b9.zip', ...over });

Deno.test('handoverSend: handover_auto_hours after Handover ready, the final deliver starts (auto) with handover_auto_sent; the handover alerts are settled', async () => {
  const s = setup();
  const o = await seedOrder(s.db, READY(6));
  await s.db.addOwnerAlert({ orderId: o.id, kind: 'handover_ready', dedupeKey: `handover_ready:${o.id}`, priority: 0, title: 'Handover ready' });
  await s.db.addOwnerAlert({ orderId: o.id, kind: 'handover_soon', dedupeKey: `handover_soon:${o.id}`, priority: 0, title: 'soon' });
  const r = await run(s);
  assertEquals(r.body.steps.handoverSend, { started: 1, failed: 0, skipped: 0 });
  const [b] = s.db.builds;
  assertEquals([b.kind, b.purpose, b.started_by], ['deliver', 'final', 'auto']);
  assertEquals(s.ghDispatches, ['ops.yml {"build_id":"1"}']);
  assertEquals(alertsOf(s, 'handover_auto_sent').map((a) => [a.dedupe_key, a.title, a.priority]),
    [[`handover_auto_sent:${o.id}`, `Handover sent by itself: #${o.number} ${o.plan}`, 0]]);
  assert(alertsOf(s, 'handover_ready')[0].dismissed_at && alertsOf(s, 'handover_soon')[0].dismissed_at, 'settled as Send to client settles them');
  assertEquals(r.body.steps.handoverRemind.due, 0, 'no reminder after the send');
  await s.db.finishBuild(b.id, { ok: true, previewUrl: null, commit: null, summary: null });
  assertEquals(o.stage, 'complete');
  const again = await run(s);
  assertEquals(again.body.steps.handoverSend, { started: 0, failed: 0, skipped: 0 });
  assertEquals(s.ghDispatches.length, 1);
});

Deno.test('handoverSend: never while a build is open on the order (a handover build re-running), and no reminder then either', async () => {
  const s = setup();
  const o = await seedOrder(s.db, READY(7));
  s.db.builds.push({
    id: 1, order_id: o.id, kind: 'handover', from_stage: 'delivered', started_by: 'owner', status: 'running', run_id: 5, note: null,
    preview_url: null, commit_sha: null, summary: null, started_at: ago(1), finished_at: null, round_ids: [], purpose: null, draft_id: null,
  });
  const r = await run(s);
  assertEquals(r.body.steps.handoverSend, { started: 0, failed: 0, skipped: 0 });
  assertEquals(r.body.steps.handoverRemind.due, 0);
  assertEquals([s.ghDispatches.length, alertsOf(s, 'handover_auto_sent').length, alertsOf(s, 'handover_soon').length], [0, 0, 0]);
  assertEquals(o.stage, 'delivered');

  // a build opened after the list was read (the owner taps Send to client): start_build answers busy, nothing is sent
  const t = setup();
  const p = await seedOrder(t.db, READY(7));
  const real = t.db.handoverSendDue.bind(t.db);
  t.db.handoverSendDue = async () => {
    const c = await real();
    await t.db.startBuild(p.id, 'deliver', 'owner', null);
    return c;
  };
  const raced = await run(t);
  assertEquals(raced.body.steps.handoverSend, { started: 0, failed: 0, skipped: 1 });
  assertEquals([t.ghDispatches.length, alertsOf(t, 'handover_auto_sent').length], [0, 0]);
});

Deno.test('handoverSend: a refused dispatch rings build_failed (Deliver failed) and is not auto-sent again', async () => {
  const s = setup({ github: 500 });
  const o = await seedOrder(s.db, READY(6));
  const r = await run(s);
  assertEquals(r.body.steps.handoverSend, { started: 0, failed: 1, skipped: 0 });
  assertEquals(alertsOf(s, 'build_failed').map((a) => a.title), [`Deliver failed: #${o.number} ${o.plan}`]);
  assertEquals(alertsOf(s, 'handover_auto_sent').length, 0);
  s.setGithub(204);
  s.setClock(new Date(T0.getTime() + H));
  const next = await run(s);
  assertEquals(next.body.steps.handoverSend, { started: 0, failed: 0, skipped: 0 }, 'a failed Send to client is the owner\'s');
  assertEquals(next.body.steps.handoverRemind.due, 0);
});

Deno.test('handoverSend: an owner Send to client that failed after the list was read is not retried by the hourly job', async () => {
  const s = setup();
  const o = await seedOrder(s.db, READY(7));
  const real = s.db.handoverSendDue.bind(s.db);
  s.db.handoverSendDue = async () => {
    const c = await real();
    // the owner taps Send to client and it fails, between the list and the start
    const { buildId } = await s.db.startBuild(o.id, 'deliver', 'owner', null);
    await s.db.finishBuild(buildId!, { ok: false, previewUrl: null, commit: null, summary: 'boom' });
    return c;
  };
  const r = await run(s);
  assertEquals(r.body.steps.handoverSend, { started: 0, failed: 0, skipped: 1 });
  assertEquals(s.db.builds.map((b) => [b.kind, b.purpose, b.started_by, b.status]), [['deliver', 'final', 'owner', 'failed']]);
  assertEquals([s.ghDispatches.length, alertsOf(s, 'handover_auto_sent').length, o.stage], [0, 0, 'delivered']);
});

Deno.test('handoverRemind: one hour before the auto-send, "Handover sends in 1 h" is raised once', async () => {
  const s = setup();
  s.db.settings.handover_auto_hours = 6; // written for the 6-hour wait (the default is 3 since 0031)
  const o = await seedOrder(s.db, READY(5));
  await seedOrder(s.db, READY(4, { id: crypto.randomUUID(), number: 1002 })); // not yet
  const r = await run(s);
  assertEquals(r.body.steps.handoverRemind, { due: 1, raised: 1, duplicate: 0, failed: 0, deferred: 0 });
  assertEquals(alertsOf(s, 'handover_soon').map((a) => [a.order_id, a.dedupe_key, a.title, a.priority]),
    [[o.id, `handover_soon:${o.id}`, `Handover sends in 1 h: #${o.number} ${o.plan}`, 0]]);
  assertEquals(r.body.steps.handoverSend.started, 0);
  const pushes = s.pushes.length;
  s.setClock(new Date(T0.getTime() + 20 * 60_000)); // the next run, still inside the hour
  const again = await run(s);
  assertEquals(again.body.steps.handoverRemind, { due: 1, raised: 0, duplicate: 1, failed: 0, deferred: 0 });
  assertEquals([alertsOf(s, 'handover_soon').length, s.pushes.length], [1, pushes], 'raised once, rung once');
});

Deno.test('handoverRemind: follows settings.handover_auto_hours', async () => {
  const s = setup();
  s.db.settings.handover_auto_hours = 2;
  const o = await seedOrder(s.db, READY(1));
  const r = await run(s);
  assertEquals(r.body.steps.handoverRemind.raised, 1);
  s.setClock(new Date(T0.getTime() + H));
  const send = await run(s);
  assertEquals(send.body.steps.handoverSend.started, 1);
  assertEquals(alertsOf(s, 'handover_soon').map((a) => a.order_id), [o.id]);
});

Deno.test('promises: a first build past build_due_at and a round past due_at, not delivered, each raise one emergency promise_missed', async () => {
  const s = setup();
  const late = await seedOrder(s.db, AUTO({ id: crypto.randomUUID(), number: 1001, approved_at: ago(50), build_plan: null }));
  await seedOrder(s.db, AUTO({ id: crypto.randomUUID(), number: 1002, approved_at: ago(10), build_plan: null })); // within 48 h
  await seedOrder(s.db, DELIVERED({ id: crypto.randomUUID(), number: 1003, approved_at: ago(100), delivered_at: ago(40) })); // delivered late
  await seedOrder(s.db, AUTO({ id: crypto.randomUUID(), number: 1004, approved_at: ago(50), payment_state: 'refunding', build_plan: null }));
  const d = await seedOrder(s.db, DELIVERED({ id: crypto.randomUUID(), number: 1005, app_slug: 'nw-dddddddddd' }));
  addRound(s, d.id, { sent_at: ago(30), status: 'delivered', delivered_at: ago(10) }); // delivered past due: not open
  const r2 = addRound(s, d.id, { sent_at: ago(25), status: 'testing' });
  addRound(s, d.id, { sent_at: ago(3) });
  const r = await run(s);
  assertEquals(r.body.steps.promises, { due: 2, raised: 2, duplicate: 0, failed: 0, deferred: 0 });
  assertEquals(alertsOf(s, 'promise_missed').map((a) => [a.order_id, a.dedupe_key, a.title, String(a.priority)]).sort(), [
    [late.id, `promise_missed:${late.id}`, 'Promise missed: #1001 two_weeks (first build)', '2'],
    [d.id, `promise_missed:round:${r2.id}`, 'Promise missed: #1005 two_weeks (round 2)', '2'],
  ].sort());
  assert(s.pushes.every((p) => p.get('priority') === '2' || !p.get('message')!.startsWith('Promise')));
  const n = s.pushes.length;
  const again = await run(s);
  assertEquals(again.body.steps.promises, { due: 2, raised: 0, duplicate: 2, failed: 0, deferred: 0 });
  assertEquals(s.pushes.length, n, 'one siren per missed promise');
});

const CLEAN = (over: Partial<CleanupRow> = {}): CleanupRow => ({
  id: 1, slug: 'nw-zzzzzzzzzz', reason: 'expired', status: 'pending', attempts: 0, created_at: ago(1), tried_at: null, ...over,
});

Deno.test('cleanups: a pending clean-up is claimed and dispatched (ops.yml cleanup_id) and left running for the robot to finish', async () => {
  const s = setup();
  s.db.cleanups.push(CLEAN());
  const r = await run(s);
  assertEquals(r.body.steps.cleanups, { due: 1, dispatched: 1, skipped: 0, failed: 0, gaveUp: 0, deferred: 0 });
  assertEquals(s.ghDispatches, ['ops.yml {"cleanup_id":"1"}']);
  assertEquals([s.db.cleanups[0].status, s.db.cleanups[0].attempts], ['running', 1]);
  assertEquals((await run(s)).body.steps.cleanups.due, 0, 'running: not dispatched again within the hour');
  assert(!r.text.includes('nw-zzzzzzzzzz'), 'counts only');
});

Deno.test('cleanups: a refused dispatch finishes the try as failed; the fifth failed try raises cleanup_failed once', async () => {
  const s = setup({ github: 500 });
  s.db.cleanups.push(CLEAN({ status: 'failed', attempts: 3, tried_at: ago(2) }));
  const r = await run(s);
  assertEquals(r.body.steps.cleanups, { due: 1, dispatched: 0, skipped: 0, failed: 1, gaveUp: 0, deferred: 0 });
  assertEquals(r.body.ok, false);
  assertEquals([s.db.cleanups[0].status, s.db.cleanups[0].attempts], ['failed', 4]);
  s.setClock(new Date(T0.getTime() + 2 * H));
  const fifth = await run(s);
  assertEquals(fifth.body.steps.cleanups, { due: 1, dispatched: 0, skipped: 0, failed: 1, gaveUp: 1, deferred: 0 });
  assertEquals([s.db.cleanups[0].status, s.db.cleanups[0].attempts], ['failed', 5]);
  assertEquals(alertsOf(s, 'cleanup_failed').map((a) => [a.order_id, a.dedupe_key, a.title, a.priority]),
    [[null, `cleanup_failed:1:${Math.floor(new Date(ago(1)).getTime() / 1000)}`, 'Clean-up failed: nw-zzzzzzzzzz (expired, 5 tries)', 1]]);
  s.setClock(new Date(T0.getTime() + 4 * H));
  const after = await run(s);
  assertEquals(after.body.steps.cleanups, { due: 0, dispatched: 0, skipped: 0, failed: 0, gaveUp: 0, deferred: 0 });
  assertEquals(alertsOf(s, 'cleanup_failed').length, 1, 'once');
});

Deno.test('cleanups: a slug queued again after giving up can ring cleanup_failed again (the key carries the row\'s created time)', async () => {
  const s = setup();
  s.db.cleanups.push(CLEAN({ status: 'failed', attempts: 5, tried_at: ago(2) }));
  const epoch = Math.floor(new Date(ago(1)).getTime() / 1000);
  await run(s);
  assertEquals(alertsOf(s, 'cleanup_failed').map((a) => a.dedupe_key), [`cleanup_failed:1:${epoch}`]);
  assertEquals((await run(s)).body.steps.cleanups.gaveUp, 0, 'once per queueing');
  // a test order with that slug is deleted a day later: queue_cleanup opens the row again (tries and created time reset)
  s.setClock(new Date(T0.getTime() + 24 * H));
  const o = await seedOrder(s.db, { test: true, app_slug: 'nw-zzzzzzzzzz', stage: 'declined', payment_state: 'released' });
  assertEquals((await s.db.deleteTestOrder(o.id)).outcome, 'deleted');
  assertEquals([s.db.cleanups[0].status, s.db.cleanups[0].attempts], ['pending', 0]);
  Object.assign(s.db.cleanups[0], { status: 'failed', attempts: 5, tried_at: new Date(T0.getTime() + 22 * H).toISOString() });
  const r = await run(s);
  assertEquals(r.body.steps.cleanups.gaveUp, 1);
  assertEquals(alertsOf(s, 'cleanup_failed').map((a) => a.dedupe_key),
    [`cleanup_failed:1:${epoch}`, `cleanup_failed:1:${Math.floor((T0.getTime() + 24 * H) / 1000)}`]);
});

Deno.test('cleanups: a fifth try the robot reported failed, or one stuck running, raises cleanup_failed', async () => {
  const s = setup();
  s.db.cleanups.push(CLEAN({ id: 1, status: 'failed', attempts: 5, tried_at: ago(2) }));
  s.db.cleanups.push(CLEAN({ id: 2, slug: 'nw-yyyyyyyyyy', reason: 'deleted', status: 'running', attempts: 5, tried_at: ago(2) }));
  s.db.cleanups.push(CLEAN({ id: 3, slug: 'nw-xxxxxxxxxx', status: 'running', attempts: 5, tried_at: ago(0.5) }));
  const r = await run(s);
  assertEquals(r.body.steps.cleanups, { due: 0, dispatched: 0, skipped: 0, failed: 0, gaveUp: 2, deferred: 0 });
  const e = Math.floor(new Date(ago(1)).getTime() / 1000);
  assertEquals(alertsOf(s, 'cleanup_failed').map((a) => a.dedupe_key), [`cleanup_failed:1:${e}`, `cleanup_failed:2:${e}`]);
  assertEquals(s.ghDispatches.length, 0);
});

Deno.test('drafts: a stale draft is re-kicked once; the next sighting fails it and rings draft_failed, no third kick', async () => {
  const s = setup();
  const o = await seedOrder(s.db, { number: 1001, stage: 'submitted', payment_state: 'held' });
  const { draftId } = await s.db.queueBriefDraft(o.id, null);
  s.setClock(new Date(T0.getTime() + 20 * 60_000));
  let r = await run(s);
  assertEquals(r.body.steps.drafts, { due: 1, kicked: 1, failed: 0 });
  assertEquals(s.kicks, [{ secret: CRON, body: { draftId } }]);
  assertEquals(keys(s).filter((k) => k.startsWith('draft_')), []);
  s.setClock(new Date(T0.getTime() + 40 * 60_000));
  r = await run(s);
  assertEquals(r.body.steps.drafts, { due: 1, kicked: 0, failed: 1 });
  assertEquals(s.kicks.length, 1);
  assertEquals(keys(s).filter((k) => k.startsWith('draft_')), [`draft_failed|draft_failed:${draftId}`]);
  assertEquals(s.db.ownerAlerts.find((a) => a.kind === 'draft_failed')!.title, 'Draft failed: write it in the Claude app: #1001');
  r = await run(s);
  assertEquals(r.body.steps.drafts, { due: 0, kicked: 0, failed: 0 });
});

Deno.test('drafts: a failed draft rings only while the order still waits for a brief (submitted or brief), not after a decline', async () => {
  const s = setup();
  const waiting = await seedOrder(s.db, { number: 1002, stage: 'submitted', payment_state: 'held' });
  const declined = await seedOrder(s.db, { number: 1003, stage: 'submitted', payment_state: 'held' });
  const dW = (await s.db.queueBriefDraft(waiting.id, null)).draftId;
  await s.db.queueBriefDraft(declined.id, null);
  s.db.orders.find((x) => x.id === declined.id)!.stage = 'declined';
  s.setClock(new Date(T0.getTime() + 20 * 60_000));
  // the declined order's draft is not needed: failed at once, not re-kicked
  assertEquals((await run(s)).body.steps.drafts, { due: 2, kicked: 1, failed: 1 });
  s.setClock(new Date(T0.getTime() + 40 * 60_000));
  const r = await run(s);
  assertEquals(r.body.steps.drafts, { due: 1, kicked: 0, failed: 1 });
  assertEquals(keys(s).filter((k) => k.startsWith('draft_')), [`draft_failed|draft_failed:${dW}`]);
});

Deno.test('drafts: a brief sent since the draft was created, order left at brief: the stale draft fails not_needed, rings no draft_failed', async () => {
  const s = setup();
  const o = await seedOrder(s.db, { number: 1004, stage: 'brief', payment_state: 'held' });
  const { draftId } = await s.db.queueBriefDraft(o.id, null);
  s.setClock(new Date(T0.getTime() + 5 * 60_000));
  s.db.briefs.push({ order_id: o.id, version: 1, created_at: s.deps.now().toISOString() } as never);
  s.setClock(new Date(T0.getTime() + 20 * 60_000));
  // not needed any more: failed on the first stale sighting, never re-kicked
  const r = await run(s);
  assertEquals(r.body.steps.drafts, { due: 1, kicked: 0, failed: 1 });
  assertEquals([(await s.db.getBriefDraft(draftId!))!.status, (await s.db.getBriefDraft(draftId!))!.error_code], ['failed', 'not_needed']);
  s.setClock(new Date(T0.getTime() + 40 * 60_000));
  assertEquals((await run(s)).body.steps.drafts, { due: 0, kicked: 0, failed: 0 });
  assertEquals(keys(s).filter((k) => k.startsWith('draft_')), []);
});

// ---- Plan 3a-3 Task 7: sketches are not builds ----
Deno.test('staleBuilds: a sketch with no report after 3 h rings "Preview failed: #<n> (no report)"; the stage stays', async () => {
  const s = setup();
  const o = await seedOrder(s.db, { stage: 'submitted', payment_state: 'fee_paid', add_preview: true, build_plan: 'p', number: 1006 });
  await s.db.startBuild(o.id, 'sketch', 'owner', null);
  s.db.builds[0].started_at = ago(4);
  const r = await run(s);
  assertEquals(r.body.steps.staleBuilds.raised, 1);
  assertEquals([o.stage, s.db.builds[0].status], ['submitted', 'failed']);
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.title]), [['build_failed', 'build_failed:1', 'Preview failed: #1006 (no report)']]);
});

Deno.test('staleBuilds: a mockup with no report after 3 h rings "Mockup failed: #<n> (no report)"; the stage stays', async () => {
  const s = setup();
  const o = await seedOrder(s.db, { plan: 'basic', stage: 'submitted', payment_state: 'held', number: 1008 });
  const draftId = (await s.db.queueBriefDraft(o.id, null)).draftId!;
  await s.db.claimBriefDraft(draftId);
  await s.db.finishBriefDraft(draftId, {
    brief: '# Plant app', buildPlan: '## Screens', fit: 'fits', fitNote: 'Fits', title: 'Plant pal', model: 'claude-opus-5-5',
    estimateHours: 8, suggestions: [], deck: {
      headline: 'h', pitch: 'p', why: 'w', success: ['s'], goals: ['g'], notNow: [], failure: ['f'], steps: [{ title: 't', text: 'x' }],
      screens: ['Today', 'Plants'],
    },
  });
  assertEquals((await s.db.startBuild(o.id, 'mockup', 'auto', null, draftId)).outcome, 'started');
  s.db.builds[0].started_at = ago(4);
  const r = await run(s);
  assertEquals(r.body.steps.staleBuilds.raised, 1);
  assertEquals([o.stage, s.db.builds[0].status], ['submitted', 'failed']);
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'build_failed').map((a) => [a.dedupe_key, a.title]),
    [['build_failed:1', 'Mockup failed: #1008 (no report)']]);
});

Deno.test('autoBuild: an approved order whose only builds are sketches is still auto-built', async () => {
  const s = setup();
  const o = await seedOrder(s.db, AUTO({ add_preview: true, stage: 'submitted' }));
  await s.db.startBuild(o.id, 'sketch', 'owner', null);
  await s.db.finishBuild(1, { ok: true, previewUrl: 'https://sketch.nw-abcdefghij.pages.dev', commit: null, summary: null });
  o.stage = 'approved';
  const r = await run(s);
  assertEquals(r.body.steps.autoBuild, { started: 1, failed: 0, noPlan: 0, skipped: 0 });
  assertEquals([o.stage, s.db.builds[1].kind, s.db.builds[1].started_by], ['building', 'build', 'auto']);
});

// ---- brief auto-send (Plan 4a Task 6b): the 10-minute cron posts { job: 'brief-auto' } to this function ----

const M = 60_000;
const briefAutoReq = () => new Request('https://x/hourly', {
  method: 'POST', headers: { 'x-cron-secret': CRON, 'content-type': 'application/json' }, body: JSON.stringify({ job: 'brief-auto' }),
});
async function runBriefAuto(s: ReturnType<typeof setup>) {
  let res!: Response;
  const logs = await captureLogs(async () => void (res = await hourly(s.deps)(briefAutoReq())));
  return { status: res.status, body: await res.json(), logs };
}
const TRIMMED_MD = '# Plant pal\n\nIt reminds you to water.\n\n## Later, if you want it\n\n- **Sharing** with friends\n- Sync across phones';
/** A paid order waiting for its first brief, with draft 1 finished at `finished` (ready unless status says otherwise). */
async function autoOrder(s: ReturnType<typeof setup>, finished: Date, over: Record<string, unknown> = {}) {
  const o = await seedOrder(s.db, {
    number: 1010, plan: 'basic', stage: 'submitted', payment_state: 'held', brief_version: 0, brief_changes: 0, created_at: ago(2),
  });
  s.db.briefDrafts.push({
    id: s.db.briefDrafts.length + 1, order_id: o.id, n: 1, status: 'ready', brief_md: TRIMMED_MD, build_plan: 'Look: calm\n\n## Screens',
    fit: 'trimmed', fit_note: 'Trimmed', title: 'Plant pal', owner_note: null, model: 'claude-opus-5-5', error_code: null, attempts: 1,
    created_at: new Date(finished.getTime() - 5 * M).toISOString(), started_at: new Date(finished.getTime() - 4 * M).toISOString(),
    finished_at: finished.toISOString(), estimate_hours: 5, suggestions: [], deck: null,
    mockup_status: 'none', mockup_build_id: null, mockup_pdf_path: null, mockup_shots: null, mockup_theme: null, ...over,
  });
  return o;
}
const autoAlerts = (s: ReturnType<typeof setup>) =>
  s.db.ownerAlerts.filter((a) => a.kind === 'brief_auto_soon' || a.kind === 'brief_auto_sent').map((a) => [a.kind, a.dedupe_key, a.title]);

Deno.test('briefAuto: a draft finished at 12:00 rings at 14:00 and 14:30 and sends at 15:00, once each (10-minute runs)', async () => {
  const s = setup();
  const F = T0; // "12:00"
  const o = await autoOrder(s, F);
  const at = (min: number) => s.setClock(new Date(F.getTime() + min * M));
  const seen: string[] = [];
  for (let min = 0; min <= 200; min += 10) {
    at(min);
    const before = autoAlerts(s).length;
    const r = await runBriefAuto(s);
    assertEquals(r.status, 200, `run at +${min}m`);
    assert(!('briefDue' in r.body.steps), 'the 10-minute run is the mockup kick and the brief auto-send only');
    assertEquals(Object.keys(r.body.steps), ['briefAuto', 'mockupKick'], 'the auto-send first, then the mockup kick');
    for (const a of autoAlerts(s).slice(before)) seen.push(`+${min}m ${a[2]}`);
  }
  assertEquals(seen, [
    `+120m Brief goes out in 1 hour: #${o.number} · no mockup yet`,
    `+150m Brief goes out in 30 minutes: #${o.number} · no mockup yet`,
    `+180m Brief sent by itself: #${o.number}`,
  ]);
  assertEquals(autoAlerts(s).map((a) => a[1]), ['brief_auto_soon:1h:1', 'brief_auto_soon:30m:1', 'brief_auto_sent:1']);
  // one brief, the draft's Markdown, from the draft, and the build plan saved; the event says auto
  assertEquals(s.db.briefs.map((b) => [b.version, b.markdown, b.draft_id]), [[1, TRIMMED_MD, 1]]);
  assertEquals(o.stage, 'brief');
  assertEquals(o.build_plan, 'Look: calm\n\n## Screens');
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'brief_sent').map((e) => e.detail.auto), [true]);
  // the quote: estimateHours, $15 Claude use, no hosting; a trimmed draft offers the full version with its Later bullets
  const job = (await s.db.path2Job(o.id))!;
  assertEquals([job.state, job.quote.hours, job.quote.claudeCents, job.quote.hostingCents, job.quote.kind, job.quote.items],
    ['offered', 5, 1500, 0, 'full', ['**Sharing** with friends', 'Sync across phones']]);
  // the full version's $150 base covers the 5 hours: (15000 + 1500) x 1.05 - 2400 = 14925 -> $149
  assertEquals(job.quote.totalCents, 14900);
  const clientMail = s.mailText.filter((t) => t.includes('Total:'));
  assertEquals(clientMail.length, 1, 'the client email carries the card');
  assert(clientMail[0].includes('The full version'));
});

Deno.test('briefAuto: a full version with more than 10 Later bullets quotes the first 10, as an owner quote', async () => {
  const s = setup();
  const bullets = Array.from({ length: 14 }, (_, i) => `- Idea ${i + 1}`).join('\n');
  const o = await autoOrder(s, T0, { brief_md: `# Plant pal\n\nIt reminds you to water.\n\n## Later, if you want it\n\n${bullets}` });
  s.setClock(new Date(T0.getTime() + 180 * M));
  assertEquals((await runBriefAuto(s)).body.steps.briefAuto.sent, 1);
  const job = (await s.db.path2Job(o.id))!;
  assertEquals(job.quote.items, Array.from({ length: 10 }, (_, i) => `Idea ${i + 1}`));
});

Deno.test('briefAuto: an owner send at 14:15 stops the 14:30 reminder and the auto-send', async () => {
  const s = setup();
  const F = T0;
  const o = await autoOrder(s, F);
  s.setClock(new Date(F.getTime() + 120 * M));
  await runBriefAuto(s);
  s.setClock(new Date(F.getTime() + 135 * M));
  await s.db.sendBrief({ orderId: o.id, expectedVersion: 0, markdown: '# By hand', pdfPath: `${o.id}/v1-x.pdf`, force: false, draftId: 1 });
  for (const min of [150, 180, 240]) {
    s.setClock(new Date(F.getTime() + min * M));
    const r = await runBriefAuto(s);
    assertEquals(r.body.steps.briefAuto.due, 0);
  }
  assertEquals(autoAlerts(s).map((a) => a[1]), ['brief_auto_soon:1h:1']);
  assertEquals(s.db.briefs.length, 1);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'brief_sent').map((e) => e.detail.auto), [false]);
});

Deno.test('briefAuto: the owner sends after briefAutoDue was read: skipped, one brief, no "sent by itself" alert', async () => {
  const s = setup();
  const o = await autoOrder(s, T0);
  s.setClock(new Date(T0.getTime() + 180 * M));
  const real = s.db.getOrder.bind(s.db);
  let sent = false;
  s.db.getOrder = async (id: string) => {
    if (!sent) {
      sent = true;
      await s.db.sendBrief({ orderId: o.id, expectedVersion: 0, markdown: '# By hand', pdfPath: `${o.id}/v1-x.pdf`, force: false, draftId: 1 });
    }
    return real(id);
  };
  const r = await runBriefAuto(s);
  assertEquals([r.body.steps.briefAuto.due, r.body.steps.briefAuto.sent, r.body.steps.briefAuto.skipped], [1, 0, 1]);
  assertEquals(s.db.briefs.length, 1);
  assertEquals(s.db.briefs[0].markdown, '# By hand');
  assertEquals(autoAlerts(s).filter((a) => a[0] === 'brief_auto_sent'), []);
});

Deno.test('briefAuto: a 40-hour estimate sends with no Path 2 card and rings "past our line"', async () => {
  const s = setup();
  const F = T0;
  const o = await autoOrder(s, F, { estimate_hours: 40 });
  s.setClock(new Date(F.getTime() + 180 * M));
  const r = await runBriefAuto(s);
  assertEquals(r.body.steps.briefAuto.sent, 1);
  assertEquals(s.db.briefs.length, 1);
  assertEquals(s.db.path2Jobs.length, 0, 'no quote frozen');
  assert(!s.mailText.some((t) => /full version|Total:|Estimated finish/.test(t)), 'no card in the client email');
  assertEquals(autoAlerts(s).map((a) => a[2]), [`Sent without the full version (past our line): #${o.number}`]);
});

Deno.test('briefAuto: a quote we would call invalid sends without the offer: "Sent without the offer (quote invalid)"', async () => {
  const s = setup();
  Object.assign(s.db.ownerSettings.path2, { rateCents: 0, baseCents: 0, baseHours: 0 });
  const o = await autoOrder(s, T0, { estimate_hours: 1 });
  s.setClock(new Date(T0.getTime() + 180 * M));
  await runBriefAuto(s);
  assertEquals(s.db.path2Jobs.length, 0);
  assertEquals(autoAlerts(s).map((a) => a[2]), [`Sent without the offer (quote invalid): #${o.number}`]);
});

Deno.test('briefAuto: an idea that fits offers the recommended version with the draft suggestions; paused sends with no card', async () => {
  const s = setup();
  const tips = ['**Streaks**: a flame for each day', '**Photos**: see it grow'];
  const o = await autoOrder(s, T0, { fit: 'fits', brief_md: '# Plant pal', suggestions: tips });
  s.setClock(new Date(T0.getTime() + 180 * M));
  await runBriefAuto(s);
  const job = (await s.db.path2Job(o.id))!;
  assertEquals([job.quote.kind, job.quote.items], ['recommended', tips]);
  assertEquals(autoAlerts(s).map((a) => a[2]), [`Brief sent by itself: #${o.number}`]);

  const t = setup();
  t.db.ownerSettings.path2.paused = true;
  const p = await autoOrder(t, T0);
  t.setClock(new Date(T0.getTime() + 180 * M));
  await runBriefAuto(t);
  assertEquals([t.db.briefs.length, t.db.path2Jobs.length], [1, 0]);
  assertEquals(autoAlerts(t).map((a) => a[2]), [`Brief sent by itself: #${p.number}`]);
});

Deno.test('briefAuto: an order on an old plan gets its brief with no Path 2 quote', async () => {
  const s = setup();
  const o = await autoOrder(s, T0);
  o.plan = 'two_weeks';
  s.setClock(new Date(T0.getTime() + 180 * M));
  const r = await runBriefAuto(s);
  assertEquals(r.body.steps.briefAuto.sent, 1);
  assertEquals([s.db.briefs.length, s.db.path2Jobs.length], [1, 0]);
  assert(!s.mailText.some((t) => /full version|Total:|Estimated finish/.test(t)), 'no card in the client email');
});

Deno.test('briefAuto: a draft that was ready before settings brief_auto_since (the deploy) is never auto-sent or reminded', async () => {
  const s = setup();
  await autoOrder(s, T0);
  s.db.settings.brief_auto_since = new Date(T0.getTime() + M).toISOString(); // deployed a minute after the draft was ready
  for (const min of [60, 150, 180, 600]) {
    s.setClock(new Date(T0.getTime() + min * M));
    assertEquals((await runBriefAuto(s)).body.steps.briefAuto.due, 0, `+${min}m`);
  }
  assertEquals([s.db.briefs.length, autoAlerts(s).length], [0, 0]);
  // a draft finished at the cutoff counts
  s.db.settings.brief_auto_since = T0.toISOString();
  assertEquals((await runBriefAuto(s)).body.steps.briefAuto.sent, 1);
});

Deno.test('briefAuto: a failed or running draft sends nothing and rings nothing', async () => {
  for (const status of ['failed', 'running'] as const) {
    const s = setup();
    await autoOrder(s, T0, { status, brief_md: status === 'failed' ? null : TRIMMED_MD });
    for (const min of [60, 150, 180, 600]) {
      s.setClock(new Date(T0.getTime() + min * M));
      const r = await runBriefAuto(s);
      assertEquals(r.body.steps.briefAuto.due, 0, status);
    }
    assertEquals([s.db.briefs.length, autoAlerts(s).length], [0, 0], status);
  }
  // a Redraft running over a ready draft 1: the newest draft decides, so nothing goes out either
  const s = setup();
  const o = await autoOrder(s, T0);
  s.db.briefDrafts.push({ ...s.db.briefDrafts[0], id: 2, n: 2, status: 'running', owner_note: 'shorter', finished_at: null, order_id: o.id });
  s.setClock(new Date(T0.getTime() + 180 * M));
  assertEquals((await runBriefAuto(s)).body.steps.briefAuto.due, 0);
  assertEquals(s.db.briefs.length, 0);
});

Deno.test('briefAuto: follows settings.briefAutoHours; at 1 hour the 1-hour reminder rings as the draft is ready, then the 30-minute one', async () => {
  const s = setup();
  s.db.ownerSettings.briefAutoHours = 1;
  const o = await autoOrder(s, T0);
  const seen: string[] = [];
  for (let min = 0; min <= 70; min += 10) {
    s.setClock(new Date(T0.getTime() + min * M));
    const before = autoAlerts(s).length;
    await runBriefAuto(s);
    for (const a of autoAlerts(s).slice(before)) seen.push(`+${min}m ${a[2]}`);
  }
  assertEquals(seen, [`+0m Brief goes out in 1 hour: #${o.number} · no mockup yet`, `+30m Brief goes out in 30 minutes: #${o.number} · no mockup yet`,
    `+60m Brief sent by itself: #${o.number}`]);
});

Deno.test('briefAuto: a send that throws is counted failed, rings stuck once, and is tried again on the next run', async () => {
  const s = setup();
  const o = await autoOrder(s, T0);
  const upload = s.db.uploadBriefPdf;
  s.db.uploadBriefPdf = () => Promise.reject(new Error('db_error'));
  s.setClock(new Date(T0.getTime() + 180 * M));
  const r = await runBriefAuto(s);
  assertEquals(r.status, 200);
  assertEquals([r.body.ok, r.body.steps.briefAuto.failed], [false, 1]);
  assert(r.logs.includes('brief_auto_failed'));
  s.setClock(new Date(T0.getTime() + 190 * M));
  await runBriefAuto(s);
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'stuck').map((a) => a.title),
    [`Order stuck · #${o.number} · basic · brief auto-send failed`]);
  s.db.uploadBriefPdf = upload;
  s.setClock(new Date(T0.getTime() + 200 * M));
  assertEquals((await runBriefAuto(s)).body.steps.briefAuto.sent, 1);
  assertEquals(s.db.briefs.length, 1);
});

Deno.test('briefAuto: the full hourly run does not auto-send briefs (the 10-minute job does)', async () => {
  const s = setup();
  await autoOrder(s, T0);
  s.setClock(new Date(T0.getTime() + 180 * M));
  const r = await run(s);
  assert(!('briefAuto' in r.body.steps));
  assertEquals(s.db.briefs.length, 0);
});

// ---- mockups (M4): the 10-minute job's mockupKick step, and the reminder words ----
const DECK_STUB = { headline: 'h', pitch: 'p', why: 'w', success: [], goals: [], notNow: [], failure: [], steps: [], screens: [] } as unknown as never;

Deno.test('mockupKick: a ready draft with a deck and no mockup starts one, once, after the auto-send step', async () => {
  const s = setup();
  const o = await autoOrder(s, T0, { deck: DECK_STUB });
  const r = await runBriefAuto(s);
  assertEquals(r.body.steps.mockupKick, { due: 1, started: 1, skipped: 0, failed: 0 });
  assertEquals(s.db.builds.map((b) => [b.kind, b.order_id, b.draft_id, b.started_by]), [['mockup', o.id, 1, 'auto']]);
  assertEquals(s.ghDispatches, ['build.yml {"build_id":"1"}']);
  assertEquals((await runBriefAuto(s)).body.steps.mockupKick, { due: 0, started: 0, skipped: 0, failed: 0 });
  assertEquals(s.db.builds.length, 1);
});

Deno.test('a busy order starts none and the kick starts it after the running build ends', async () => {
  const s = setup();
  const o = await autoOrder(s, T0, { deck: DECK_STUB });
  s.db.builds.push({ id: 50, order_id: o.id, kind: 'sketch', status: 'running' } as unknown as (typeof s.db.builds)[number]);
  assertEquals((await runBriefAuto(s)).body.steps.mockupKick, { due: 0, started: 0, skipped: 0, failed: 0 }); // not due while a build is open
  assertEquals(s.db.builds.filter((b) => b.kind === 'mockup').length, 0);
  s.db.builds[0].status = 'ok';
  assertEquals((await runBriefAuto(s)).body.steps.mockupKick, { due: 1, started: 1, skipped: 0, failed: 0 });
  assertEquals(s.db.builds.filter((b) => b.kind === 'mockup').map((b) => b.draft_id), [1]);
});

Deno.test('after a Redraft the kick starts the new draft\'s mockup, and the old run stays with the old draft', async () => {
  const s = setup();
  const o = await autoOrder(s, T0, { deck: DECK_STUB });
  assertEquals((await runBriefAuto(s)).body.steps.mockupKick.started, 1); // draft 1's mockup is running
  s.db.briefDrafts.push({ ...s.db.briefDrafts[0], id: 2, n: 2, owner_note: 'shorter', deck: DECK_STUB, mockup_status: 'none', mockup_build_id: null });
  assertEquals((await runBriefAuto(s)).body.steps.mockupKick, { due: 0, started: 0, skipped: 0, failed: 0 }); // order busy: not due yet
  s.db.builds[0].status = 'ok'; // the old run ends
  s.db.briefDrafts[0].mockup_status = 'ready';
  assertEquals((await runBriefAuto(s)).body.steps.mockupKick, { due: 1, started: 1, skipped: 0, failed: 0 });
  assertEquals(s.db.builds.map((b) => [b.draft_id, o.id === b.order_id]), [[1, true], [2, true]]);
  assertEquals([s.db.briefDrafts[0].mockup_status, s.db.briefDrafts[1].mockup_status], ['ready', 'running']);
});

Deno.test('mockupKick: a failed mockup is never started again (only the owner\'s Try again)', async () => {
  const s = setup();
  await autoOrder(s, T0, { deck: DECK_STUB, mockup_status: 'failed', mockup_build_id: 9 });
  assertEquals((await runBriefAuto(s)).body.steps.mockupKick, { due: 0, started: 0, skipped: 0, failed: 0 });
  assertEquals([s.db.builds.length, s.ghDispatches], [0, []]);
});

Deno.test('mockupKick: a draft whose auto-send is under 25 minutes away is skipped; 25 minutes or more starts one', async () => {
  const s = setup();
  await autoOrder(s, T0, { deck: DECK_STUB }); // due at T0 + 3 h
  s.setClock(new Date(T0.getTime() + 156 * M)); // 24 minutes left
  assertEquals((await runBriefAuto(s)).body.steps.mockupKick, { due: 1, started: 0, skipped: 1, failed: 0 });
  assertEquals(s.db.builds.length, 0);
  const s2 = setup();
  await autoOrder(s2, T0, { deck: DECK_STUB });
  s2.setClock(new Date(T0.getTime() + 155 * M)); // 25 minutes left
  assertEquals((await runBriefAuto(s2)).body.steps.mockupKick, { due: 1, started: 1, skipped: 0, failed: 0 });
});

Deno.test('the 10-minute run sends a due brief first: the order it sent gets no mockup', async () => {
  const s = setup();
  const o = await autoOrder(s, T0, { deck: DECK_STUB });
  s.setClock(new Date(T0.getTime() + 180 * M));
  const r = await runBriefAuto(s);
  assertEquals(r.body.steps.briefAuto.sent, 1);
  assertEquals(r.body.steps.mockupKick, { due: 0, started: 0, skipped: 0, failed: 0 });
  assertEquals([o.stage, s.db.builds.length], ['brief', 0]);
});

Deno.test('mockupKick: an order on an old plan is never due (mockups are only for $39 orders)', async () => {
  const s = setup();
  const o = await autoOrder(s, T0, { deck: DECK_STUB });
  o.plan = 'two_weeks';
  assertEquals((await runBriefAuto(s)).body.steps.mockupKick, { due: 0, started: 0, skipped: 0, failed: 0 });
});

Deno.test('mockupKick: a refused dispatch is failed and rings build_failed; the budget defers the rest', async () => {
  const s = setup({ github: 500 });
  await autoOrder(s, T0, { deck: DECK_STUB });
  const r = await runBriefAuto(s);
  assertEquals(r.body.steps.mockupKick, { due: 1, started: 0, skipped: 0, failed: 1 });
  assert(s.db.ownerAlerts.some((a) => a.kind === 'build_failed'));
});

Deno.test('reminder says mockup ready', async () => {
  const s = setup();
  const o = await autoOrder(s, T0, { deck: DECK_STUB, mockup_status: 'ready' });
  s.setClock(new Date(T0.getTime() + 120 * M));
  await runBriefAuto(s);
  s.setClock(new Date(T0.getTime() + 150 * M));
  await runBriefAuto(s);
  assertEquals(autoAlerts(s).map((a) => a[2]),
    [`Brief goes out in 1 hour: #${o.number} · mockup ready`, `Brief goes out in 30 minutes: #${o.number} · mockup ready`]);
});

Deno.test('reminder says no mockup yet', async () => {
  const s = setup();
  const o = await autoOrder(s, T0, { deck: DECK_STUB, mockup_status: 'running' });
  s.setClock(new Date(T0.getTime() + 120 * M));
  await runBriefAuto(s);
  assertEquals(autoAlerts(s).map((a) => a[2]), [`Brief goes out in 1 hour: #${o.number} · no mockup yet`]);
});

Deno.test('the auto-send uses the designed PDF', async () => {
  const s = setup();
  const theme = { bg: '#f3efe6', surface: '#ffffff', text: '#1f2a22', muted: '#6b756d', accent: '#2f8f5b', font: 'system-sans' as const };
  const o = await autoOrder(s, T0, {
    deck: DECK_STUB, mockup_status: 'ready', mockup_build_id: 9, mockup_pdf_path: `ord/d1-b9/brief.pdf`,
    mockup_shots: [`ord/d1-b9/shot-1.png`, `ord/d1-b9/shot-2.png`], mockup_theme: theme,
  });
  const robot = await PDFDocument.create();
  for (let i = 0; i < 5; i++) robot.addPage([612, 792]);
  s.db.mockupObjects.set(`ord/d1-b9/brief.pdf`, await robot.save());
  s.setClock(new Date(T0.getTime() + 180 * M));
  await runBriefAuto(s);
  assertEquals(s.db.briefs.map((b) => [b.version, b.markdown, b.draft_id, b.designed, b.mockup_shots]),
    [[1, TRIMMED_MD, 1, true, [`ord/d1-b9/shot-1.png`, `ord/d1-b9/shot-2.png`]]]);
  const pdf = await PDFDocument.load(s.db.briefObjects.get(s.db.briefs[0].pdf_path)!);
  assertEquals(pdf.getPageCount(), 6, "the robot's pages 1-5 and the options page");
  assertEquals(o.stage, 'brief');
  assert(autoAlerts(s).some((a) => a[2] === `Brief sent by itself: #${o.number}`));
});

// ---- the advance AI spend warning (2026-12-18) ----

const spendAlerts = (s: ReturnType<typeof setup>) => s.db.ownerAlerts.filter((a) => a.kind === 'ai_spend');
const NONE = { due: 0, raised: 0, duplicate: 0, failed: 0, deferred: 0 };

Deno.test('aiSpend: off while no limit is set, quiet under 75%', async () => {
  const s = setup();
  s.db.aiSpend.push({ source: 'robot', ref: '1', model: null, costUsd: 39, at: ago(1) });
  assertEquals((await run(s)).body.steps.aiSpend, NONE);
  s.db.ownerSettings.aiMonthlyLimitUsd = 100;
  assertEquals((await run(s)).body.steps.aiSpend, NONE);
  assertEquals(spendAlerts(s).length, 0);
});

Deno.test('aiSpend: 75% then 90% of the limit ring once each this month (climb, high); last month is not counted', async () => {
  const s = setup();
  s.db.ownerSettings.aiMonthlyLimitUsd = 40;
  s.db.aiSpend.push({ source: 'robot', ref: '0', model: null, costUsd: 30, at: '2026-11-30T23:59:59.000Z' }); // last month
  s.db.aiSpend.push({ source: 'robot', ref: '1', model: null, costUsd: 29.5, at: ago(2) });
  s.db.aiSpend.push({ source: 'draft', ref: '2', model: null, costUsd: 0.5, at: ago(1) }); // 30 of 40: 75%
  const first = await run(s);
  assertEquals(first.body.steps.aiSpend, { ...NONE, due: 1, raised: 1 });
  assertEquals(spendAlerts(s).map((a) => [a.dedupe_key, a.priority, a.title, a.order_id]),
    [['ai_spend:75:2026-12', 1, 'AI spend at 75%: $30 of $40 this month', null]]);
  assertEquals(s.pushes.at(-1)?.get('sound'), 'climb');
  assertEquals((await run(s)).body.steps.aiSpend, { ...NONE, due: 1, duplicate: 1 }); // once a month
  s.db.aiSpend.push({ source: 'robot', ref: '3', model: null, costUsd: 6.123, at: ago(0) }); // 36.123 of 40: 90.3%
  await run(s);
  assertEquals(spendAlerts(s).map((a) => [a.dedupe_key, a.title]), [
    ['ai_spend:75:2026-12', 'AI spend at 75%: $30 of $40 this month'],
    ['ai_spend:90:2026-12', 'AI spend at 90%: $36.12 of $40 this month'],
  ]);
});

Deno.test('aiSpend: crossing 90% at once rings only the 90% warning; a new month starts again', async () => {
  const s = setup();
  s.db.ownerSettings.aiMonthlyLimitUsd = 10;
  s.db.aiSpend.push({ source: 'robot', ref: '1', model: null, costUsd: 9.5, at: ago(1) });
  await run(s);
  assertEquals(spendAlerts(s).map((a) => a.dedupe_key), ['ai_spend:90:2026-12']);
  s.setClock(new Date('2027-01-01T00:41:00Z'));
  s.db.aiSpend.push({ source: 'robot', ref: '2', model: null, costUsd: 8, at: '2027-01-01T00:30:00.000Z' });
  await run(s);
  assertEquals(spendAlerts(s).map((a) => a.dedupe_key), ['ai_spend:90:2026-12', 'ai_spend:75:2027-01']);
});

// ---- 0043: the robot's head start on the full version ----
Deno.test('hourly: a head start with no report after 3 h rings "Full build head start failed: #<n> (no report)"; nothing else starts or sends', async () => {
  const s = setup();
  const o = await seedOrder(s.db, { plan: 'basic', stage: 'full_build', payment_state: 'released', build_plan: 'p', number: 1009 });
  await s.db.offerPath2(o.id, 1, { totalCents: 26900, halfCents: 13500, kind: 'full', items: [] } as never, '2026-12-19');
  s.db.path2Jobs.find((j) => j.order_id === o.id)!.state = 'in_progress';
  assertEquals((await s.db.startBuild(o.id, 'build', 'auto', null)).outcome, 'started');
  s.db.builds[0].started_at = ago(4);
  const r = await run(s);
  assertEquals(r.body.steps.staleBuilds.raised, 1);
  assertEquals([o.stage, s.db.builds[0].status], ['full_build', 'failed']);
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.title]), [['build_failed', 'Full build head start failed: #1009 (no report)']]);
  // a finished head start is never auto-built again, delivered or handed over
  const again = await s.db.startBuild(o.id, 'build', 'owner', null);
  await s.db.finishBuild(again.buildId!, { ok: true, previewUrl: 'https://b2.x.pages.dev', commit: null, summary: null });
  await run(s);
  assertEquals(s.db.builds.length, 2);
  assertEquals(o.stage, 'full_build');
});
