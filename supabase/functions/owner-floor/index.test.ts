import { assertEquals } from 'jsr:@std/assert@1';
import { ownerReq, seedOrder, setupOwner, T0 } from '../_shared/orderTestKit.ts';
import { makeHandler } from './index.ts';

const DAY = 86_400_000;
const get = (s: ReturnType<typeof setupOwner>) => makeHandler(s.deps)(ownerReq(undefined, 'GET'));
const addAlert = (s: ReturnType<typeof setupOwner>, a: { id: number; order?: string | null; kind?: string; priority: -1 | 0 | 1 | 2; at: string; dismissed?: boolean }) =>
  s.db.ownerAlerts.push({
    id: a.id, order_id: a.order ?? null, kind: (a.kind ?? 'new_order') as 'new_order', dedupe_key: `k${a.id}`, priority: a.priority,
    title: `alert ${a.id}`, created_at: a.at, sent_at: null, send_attempts: 0, dismissed_at: a.dismissed ? T0.toISOString() : null,
  });

Deno.test('owner-floor: 401 without a session, 403 for another account', async () => {
  assertEquals((await get(setupOwner({ user: null }))).status, 401);
  assertEquals((await get(setupOwner({ user: 'someone-else' }))).status, 403);
  const r = await makeHandler(setupOwner().deps)(new Request('https://x/fn', { method: 'GET', headers: { origin: 'https://ninthwindow.app' } }));
  assertEquals(r.status, 401);
});

Deno.test('owner-floor: briefs owed, next due, and the line counts', async () => {
  const s = setupOwner();
  s.db.ownerSettings.briefHours = 72;
  // two paid submitted orders (the earlier one is due first), one unpaid submitted, then brief/approved/declined
  await seedOrder(s.db, { number: 11, first_name: 'Later', stage: 'submitted', created_at: '2026-12-05T10:00:00Z' });
  const first = await seedOrder(s.db, { number: 10, first_name: 'Early', stage: 'submitted', created_at: '2026-12-04T10:00:00Z' });
  await seedOrder(s.db, { number: 12, stage: 'submitted', payment_state: null, created_at: '2026-12-01T10:00:00Z' });
  await seedOrder(s.db, { number: 13, stage: 'brief' });
  await seedOrder(s.db, { number: 14, stage: 'brief' });
  await seedOrder(s.db, { number: 15, stage: 'approved', payment_state: 'captured' });
  await seedOrder(s.db, { number: 16, stage: 'declined', payment_state: 'released' });
  await seedOrder(s.db, { number: 17, stage: 'testing', payment_state: 'captured' });
  const body = await (await get(s)).json();
  assertEquals(body.briefsOwed, 2);
  assertEquals(body.nextDue, { orderId: first.id, number: 10, firstName: 'Early', dueAt: '2026-12-07T10:00:00.000Z' });
  assertEquals(body.line, { submitted: 3, brief: 2, approved: 1, full_build: 0, building: 0, testing: 1, delivered: 0, complete: 0, declined: 1 });
  assertEquals(Object.keys(body.line).length, 9);
});

Deno.test('owner-floor: nothing owed gives nextDue null and zero counts', async () => {
  const body = await (await get(setupOwner())).json();
  assertEquals([body.briefsOwed, body.nextDue, body.line, body.needsYou], [0, null, { submitted: 0, brief: 0, approved: 0, full_build: 0, building: 0, testing: 0, delivered: 0, complete: 0, declined: 0 }, []]);
});

Deno.test('owner-floor: needsYou is the undismissed alerts, priority desc then newest, with the order number', async () => {
  const s = setupOwner();
  const o = await seedOrder(s.db, { number: 42 });
  addAlert(s, { id: 1, order: o.id, priority: 0, at: '2026-12-06T08:00:00Z' });
  addAlert(s, { id: 2, priority: 2, kind: 'stuck', at: '2026-12-06T07:00:00Z' });
  addAlert(s, { id: 3, order: o.id, priority: 0, at: '2026-12-06T09:00:00Z' });
  addAlert(s, { id: 4, order: o.id, priority: 1, kind: 'brief_due', at: '2026-12-06T06:00:00Z' });
  addAlert(s, { id: 5, order: o.id, priority: 2, at: '2026-12-06T09:30:00Z', dismissed: true });
  const body = await (await get(s)).json();
  assertEquals(body.needsYou.map((a: { id: number }) => a.id), [2, 4, 3, 1]);
  assertEquals(body.needsYou[0], { id: 2, kind: 'stuck', orderId: null, number: null, title: 'alert 2', createdAt: '2026-12-06T07:00:00Z', priority: 2 });
  assertEquals(body.needsYou[1].number, 42);
  assertEquals(body.needsYou[1].orderId, o.id);
});

Deno.test('owner-floor (spec §3): approved, declined and test alerts are push-only and never sit in needsYou', async () => {
  const s = setupOwner();
  const o = await seedOrder(s.db, { number: 42 });
  addAlert(s, { id: 1, order: o.id, kind: 'approved', priority: 0, at: '2026-12-06T08:00:00Z' });
  addAlert(s, { id: 2, order: o.id, kind: 'declined', priority: 0, at: '2026-12-06T08:10:00Z' });
  addAlert(s, { id: 3, kind: 'test', priority: 0, at: '2026-12-06T08:20:00Z' });
  addAlert(s, { id: 4, order: o.id, kind: 'new_order', priority: 0, at: '2026-12-06T08:30:00Z' });
  addAlert(s, { id: 5, order: o.id, kind: 'hold_lapsed', priority: 1, at: '2026-12-06T08:40:00Z' });
  addAlert(s, { id: 6, order: o.id, kind: 'refund_needed', priority: 2, at: '2026-12-06T08:50:00Z' });
  const body = await (await get(s)).json();
  assertEquals(body.needsYou.map((a: { kind: string }) => a.kind), ['refund_needed', 'hold_lapsed', 'new_order']);
});

Deno.test('owner-floor: keys appear only within 5 days of expiring, or past, soonest first', async () => {
  const s = setupOwner(); // today (Eastern) is 2026-12-06
  const day = (n: number) => new Date(T0.getTime() + n * DAY).toISOString().slice(0, 10);
  s.db.ownerSettings.keyDates = [
    { key: 'far', label: 'Far', expires: day(6), doc: 'd' },
    { key: 'edge', label: 'Edge', expires: day(5), doc: 'd' },
    { key: 'past', label: 'Past', expires: day(-3), doc: 'd' },
    { key: 'today', label: 'Today', expires: day(0), doc: 'd' },
  ];
  const body = await (await get(s)).json();
  assertEquals(body.keys.map((k: { key: string; daysLeft: number }) => [k.key, k.daysLeft]), [['past', -3], ['today', 0], ['edge', 5]]);
  assertEquals(Object.keys(body.keys[0]).sort(), ['daysLeft', 'doc', 'expires', 'key', 'label']);
});

Deno.test("owner-floor: a key's days left count from the owner's day (Eastern), not UTC's", async () => {
  const s = setupOwner();
  s.db.ownerSettings.keyDates = [{ key: 'k', label: 'K', expires: '2026-12-11', doc: 'd' }];
  // 11:30 pm ET on 10 Dec is already 11 Dec in UTC: the key expires tomorrow, not today
  const late = makeHandler({ ...s.deps, now: () => new Date('2026-12-11T04:30:00Z') })(ownerReq(undefined, 'GET'));
  assertEquals((await (await late).json()).keys.map((k: { daysLeft: number }) => k.daysLeft), [1]);
  const midnight = makeHandler({ ...s.deps, now: () => new Date('2026-12-11T05:00:00Z') })(ownerReq(undefined, 'GET'));
  assertEquals((await (await midnight).json()).keys.map((k: { daysLeft: number }) => k.daysLeft), [0]);
});

Deno.test('owner-floor: the Builds queue lists approved orders by promise, with auto-start times; a build that has run clears it', async () => {
  const s = setupOwner();
  s.db.settings.auto_build_hours = 6;
  const a = await seedOrder(s.db, { number: 21, first_name: 'Late', stage: 'approved', payment_state: 'captured', build_plan: 'p', approved_at: '2026-12-05T10:00:00.000Z', build_due_at: '2026-12-07T10:00:00.000Z' });
  const b = await seedOrder(s.db, { number: 22, first_name: 'Soon', stage: 'approved', payment_state: 'captured', build_plan: 'p', approved_at: '2026-12-04T10:00:00.000Z', build_due_at: '2026-12-06T10:00:00.000Z' });
  await seedOrder(s.db, { number: 23, stage: 'testing', payment_state: 'captured' });
  let body = await (await get(s)).json();
  assertEquals(body.queues.builds, [
    { orderId: b.id, number: 22, firstName: 'Soon', dueAt: '2026-12-06T10:00:00.000Z', autoStartsAt: '2026-12-04T16:00:00.000Z' },
    { orderId: a.id, number: 21, firstName: 'Late', dueAt: '2026-12-07T10:00:00.000Z', autoStartsAt: '2026-12-05T16:00:00.000Z' },
  ]);
  assertEquals(body.queues.changes, []);
  // a build that failed (the order is back at approved) never auto-starts again; with auto-start off, none does
  const started = await s.db.startBuild(b.id, 'build', 'owner', null);
  assertEquals(started.outcome, 'started');
  await s.db.finishBuild(started.buildId!, { ok: false, previewUrl: null, commit: null, summary: 'x' });
  body = await (await get(s)).json();
  assertEquals(body.queues.builds.map((x: { number: number; autoStartsAt: string | null }) => [x.number, x.autoStartsAt === null]), [[22, true], [21, false]]);
  s.db.settings.auto_build_hours = null;
  body = await (await get(s)).json();
  assertEquals(body.queues.builds.map((x: { autoStartsAt: string | null }) => x.autoStartsAt), [null, null]);
});

Deno.test('owner-floor: the Changes queue lists open rounds of delivered orders, oldest due first; only queued ones auto-start', async () => {
  const s = setupOwner();
  s.db.settings.auto_build_hours = 3;
  const o1 = await seedOrder(s.db, { number: 31, first_name: 'Ann', stage: 'delivered', payment_state: 'captured' });
  const o2 = await seedOrder(s.db, { number: 32, first_name: 'Bo', stage: 'delivered', payment_state: 'captured' });
  const round = (id: number, order: string, number: number, status: 'queued' | 'building' | 'testing' | 'delivered' | 'returned', sent: string, due: string) =>
    s.db.rounds.push({ id, order_id: order, number, status, sent_at: sent, due_at: due, delivered_at: null, counted: true, raw_words: null });
  round(1, o1.id, 1, 'delivered', '2026-12-01T10:00:00.000Z', '2026-12-02T10:00:00.000Z');
  round(2, o1.id, 2, 'queued', '2026-12-06T12:00:00.000Z', '2026-12-07T12:00:00.000Z');
  round(3, o2.id, 1, 'testing', '2026-12-05T09:00:00.000Z', '2026-12-06T09:00:00.000Z');
  const body = await (await get(s)).json();
  assertEquals(body.queues.changes, [
    { orderId: o2.id, number: 32, firstName: 'Bo', round: 1, status: 'testing', dueAt: '2026-12-06T09:00:00.000Z', autoStartsAt: null },
    { orderId: o1.id, number: 31, firstName: 'Ann', round: 2, status: 'queued', dueAt: '2026-12-07T12:00:00.000Z', autoStartsAt: '2026-12-06T15:00:00.000Z' },
  ]);
});

Deno.test('owner-floor (3a-3): a sketch made before approval does not clear the Builds queue\'s auto-start time', async () => {
  const s = setupOwner();
  s.db.settings.auto_build_hours = 6;
  const o = await seedOrder(s.db, { number: 24, stage: 'submitted', payment_state: 'fee_paid', add_preview: true, build_plan: 'p' });
  await s.db.startBuild(o.id, 'sketch', 'owner', null);
  await s.db.finishBuild(1, { ok: true, previewUrl: 'https://sketch.nw-abcdefghij.pages.dev', commit: null, summary: null });
  Object.assign(o, { stage: 'approved', payment_state: 'captured', approved_at: '2026-12-05T10:00:00.000Z', build_due_at: '2026-12-07T10:00:00.000Z' });
  const body = await (await get(s)).json();
  assertEquals(body.queues.builds.map((x: { autoStartsAt: string | null }) => x.autoStartsAt), ['2026-12-05T16:00:00.000Z']);
});

Deno.test('owner-floor (0040): a mockup made before approval does not clear the Builds queue\'s auto-start time either', async () => {
  const s = setupOwner();
  s.db.settings.auto_build_hours = 6;
  const o = await seedOrder(s.db, { number: 25, stage: 'approved', payment_state: 'captured', approved_at: '2026-12-05T10:00:00.000Z',
    build_due_at: '2026-12-07T10:00:00.000Z' });
  s.db.builds.push({
    id: 1, order_id: o.id, kind: 'mockup', from_stage: 'submitted', started_by: 'auto', status: 'ok', run_id: 3, note: null, preview_url: null,
    commit_sha: null, summary: null, started_at: '2026-12-05T08:00:00.000Z', finished_at: '2026-12-05T08:20:00.000Z', round_ids: [], purpose: null,
    draft_id: 1,
  });
  const body = await (await get(s)).json();
  assertEquals(body.queues.builds.map((x: { autoStartsAt: string | null }) => x.autoStartsAt), ['2026-12-05T16:00:00.000Z']);
});
