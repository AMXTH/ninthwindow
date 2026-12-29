import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createDb, createFakeDb, type RoundRow } from './db.ts';
import { seedOrder } from './orderTestKit.ts';

async function setup(over = {}) {
  const db = createFakeDb(() => new Date('2026-12-09T10:00:00Z'));
  const o = await seedOrder(db, { stage: 'approved', approved_at: '2026-12-09T00:00:00.000Z', build_plan: 'Make it.', ...over });
  return { db, o };
}

Deno.test('startBuild: not_found, wrong_stage, no_plan, started (slug set once), busy', async () => {
  const { db, o } = await setup();
  assertEquals(await db.startBuild(crypto.randomUUID(), 'build', 'owner', null), { outcome: 'not_found', buildId: null });
  o.stage = 'brief';
  assertEquals((await db.startBuild(o.id, 'build', 'owner', null)).outcome, 'wrong_stage');
  o.stage = 'approved';
  o.build_plan = '  ';
  assertEquals((await db.startBuild(o.id, 'build', 'owner', null)).outcome, 'no_plan');
  o.build_plan = 'Make it.';
  const r = await db.startBuild(o.id, 'build', 'auto', 'hi');
  assertEquals(r.outcome, 'started');
  assertEquals(o.stage, 'building');
  assert(/^nw-[a-z]{10}$/.test(o.app_slug!));
  const b = (await db.getBuild(r.buildId!))!;
  assertEquals([b.status, b.from_stage, b.started_by, b.note, b.kind], ['starting', 'approved', 'auto', 'hi', 'build']);
  assertEquals((await db.startBuild(o.id, 'build', 'owner', null)).outcome, 'busy');
  assert(db.orderEvents.some((e) => e.kind === 'build_started'));
});

Deno.test('run started, finish ok, already, send back keeps the slug', async () => {
  const { db, o } = await setup();
  const id = (await db.startBuild(o.id, 'build', 'owner', null)).buildId!;
  assertEquals(await db.buildRunStarted(id, 55), true);
  assertEquals(await db.buildRunStarted(id, 56), false);
  assertEquals(await db.finishBuild(id, { ok: true, previewUrl: 'https://x.pages.dev', commit: 'abc', summary: 's' }), 'testing');
  assertEquals([o.stage, o.preview_url], ['testing', 'https://x.pages.dev']);
  assertEquals(await db.finishBuild(id, { ok: false, previewUrl: null, commit: null, summary: null }), 'already');
  assertEquals(await db.hadOkBuild(o.id, id + 1), true);
  assertEquals(await db.hadOkBuild(o.id, id), false);
  const slug = o.app_slug;
  const again = await db.startBuild(o.id, 'build', 'owner', 'send back');
  assertEquals(again.outcome, 'started');
  assertEquals(o.app_slug, slug);
  assertEquals((await db.getBuild(again.buildId!))!.from_stage, 'testing');
  assertEquals((await db.latestBuild(o.id))!.id, again.buildId);
  assertEquals(await db.finishBuild(again.buildId!, { ok: false, previewUrl: null, commit: null, summary: 'boom' }), 'reverted');
  assertEquals(o.stage, 'testing');
  assertEquals(await db.finishBuild(9999, { ok: true, previewUrl: null, commit: null, summary: null }), 'already');
});

Deno.test('stopBuild reverts the stage and returns the run id', async () => {
  const { db, o } = await setup();
  assertEquals(await db.stopBuild(o.id), { outcome: 'none', runId: null });
  const id = (await db.startBuild(o.id, 'build', 'owner', null)).buildId!;
  await db.buildRunStarted(id, 77);
  assertEquals(await db.stopBuild(o.id), { outcome: 'stopped', runId: 77 });
  assertEquals(o.stage, 'approved');
  assertEquals((await db.getBuild(id))!.status, 'stopped');
});

Deno.test('failStaleBuilds, autoBuildCandidates, setBuildPlan', async () => {
  let t = new Date('2026-12-09T10:00:00Z');
  const db = createFakeDb(() => t);
  const o = await seedOrder(db, { stage: 'approved', approved_at: '2026-12-09T00:00:00.000Z', build_plan: null });
  assertEquals(await db.autoBuildCandidates(), [{ orderId: o.id, number: o.number, plan: o.plan, hasPlan: false }]);
  assertEquals(await db.setBuildPlan(o.id, 'Plan'), true);
  assertEquals((await db.autoBuildCandidates())[0].hasPlan, true);
  db.settings.auto_build_hours = 12;
  assertEquals(await db.autoBuildCandidates(), []);
  db.settings.auto_build_hours = 6;
  const id = (await db.startBuild(o.id, 'build', 'auto', null)).buildId!;
  assertEquals(await db.autoBuildCandidates(), []);
  assertEquals(await db.failStaleBuilds(2), []);
  t = new Date('2026-12-09T13:00:00Z');
  assertEquals(await db.failStaleBuilds(2), [{ orderId: o.id, buildId: id, number: o.number, plan: o.plan }]);
  const b = (await db.getBuild(id))!;
  assertEquals([b.status, b.summary, o.stage], ['failed', 'no_report', 'approved']);
  o.stage = 'shipped';
  assertEquals(await db.setBuildPlan(o.id, 'x'), false);
});

// 0023: the order path past Approved (fake mirrors the SQL; the pgTAP test is the source of truth)
const H = 3_600_000;
function addRound(db: ReturnType<typeof createFakeDb>, orderId: string, number: number, status: RoundRow['status'] = 'queued') {
  const r: RoundRow = {
    id: db.rounds.length + 1, order_id: orderId, number, status, sent_at: '2026-12-09T09:00:00.000Z', due_at: '2026-12-10T09:00:00.000Z',
    delivered_at: null, counted: true, raw_words: null,
  };
  db.rounds.push(r);
  return r;
}
const OK = { ok: true, previewUrl: 'https://nw-abcdefghij.pages.dev', commit: 'c', summary: 's' };
const FAIL = { ok: false, previewUrl: null, commit: null, summary: 'boom' };

Deno.test('deliver first: delivered, app_url and the plan rules for each plan', async () => {
  for (const [plan, hours, max, perDay] of [['starter', 72, 3, null], ['two_weeks', 336, 14, null], ['thirty_days', 720, null, 3]] as const) {
    const { db, o } = await setup({ plan, stage: 'testing', app_slug: 'nw-abcdefghij' });
    const d = await db.startBuild(o.id, 'deliver', 'owner', null);
    assertEquals((await db.getBuild(d.buildId!))!.purpose, 'first');
    assertEquals(o.stage, 'testing');
    assertEquals(await db.finishBuild(d.buildId!, OK), 'delivered');
    assertEquals([o.stage, o.app_url, o.delivered_at], ['delivered', 'https://nw-abcdefghij.pages.dev', '2026-12-09T10:00:00.000Z']);
    assertEquals([o.rounds_max, o.rounds_per_day, o.plan_ends_at], [max, perDay, new Date(Date.parse('2026-12-09T10:00:00Z') + hours * H).toISOString()]);
    assertEquals((await db.startBuild(o.id, 'deliver', 'owner', null)).outcome, 'nothing_to_deliver');
    assertEquals((await db.startBuild(o.id, 'build', 'owner', null)).outcome, 'wrong_stage');
    assertEquals((await db.startBuild(o.id, 'sketch', 'owner', null)).outcome, 'wrong_stage');
  }
});

Deno.test('rounds: a round sent during a build waits; the clock stays paused until all are delivered (Review Focus 3)', async () => {
  let t = new Date('2026-12-09T10:00:00Z');
  const db = createFakeDb(() => t);
  const o = await seedOrder(db, { stage: 'delivered', app_slug: 'nw-abcdefghij', plan_ends_at: '2026-12-11T10:00:00.000Z', paused_at: '2026-12-09T00:00:00.000Z' });
  assertEquals((await db.startBuild(o.id, 'round', 'owner', null)).outcome, 'no_rounds');
  const r1 = addRound(db, o.id, 1), r2 = addRound(db, o.id, 2);
  const b1 = await db.startBuild(o.id, 'round', 'auto', null);
  assertEquals([r1.status, r2.status, o.stage], ['building', 'building', 'delivered']);
  assertEquals((await db.getBuild(b1.buildId!))!.round_ids, [r1.id, r2.id]);
  const r3 = addRound(db, o.id, 3);
  assertEquals((await db.startBuild(o.id, 'deliver', 'owner', null)).outcome, 'busy');
  assertEquals(await db.finishBuild(b1.buildId!, OK), 'round_testing');
  assertEquals([r1.status, r2.status, r3.status], ['testing', 'testing', 'queued']);
  const d1 = await db.startBuild(o.id, 'deliver', 'owner', null);
  assertEquals((await db.getBuild(d1.buildId!))!.purpose, 'rounds');
  assertEquals(await db.finishBuild(d1.buildId!, OK), 'round_delivered');
  assertEquals([r1.status, r2.status, r3.status, o.paused_at], ['delivered', 'delivered', 'queued', '2026-12-09T00:00:00.000Z']);
  assertEquals((await db.startBuild(o.id, 'handover', 'owner', null)).outcome, 'rounds_open');
  const b2 = await db.startBuild(o.id, 'round', 'auto', null);
  assertEquals((await db.getBuild(b2.buildId!))!.round_ids, [r3.id]);
  assertEquals(await db.finishBuild(b2.buildId!, FAIL), 'reverted');
  assertEquals([r3.status, o.stage], ['queued', 'delivered']);
  const b3 = await db.startBuild(o.id, 'round', 'auto', null);
  assertEquals(await db.stopBuild(o.id), { outcome: 'stopped', runId: null });
  assertEquals((await db.getBuild(b3.buildId!))!.status, 'stopped');
  assertEquals(r3.status, 'queued');
  await db.finishBuild((await db.startBuild(o.id, 'round', 'auto', null)).buildId!, OK);
  t = new Date('2026-12-09T12:00:00Z');
  await db.finishBuild((await db.startBuild(o.id, 'deliver', 'owner', null)).buildId!, OK);
  // paused 12 hours (00:00 -> 12:00): the plan ends 12 hours later and the clock runs again
  assertEquals([o.paused_at, o.plan_ends_at], [null, '2026-12-11T22:00:00.000Z']);
  assertEquals((await db.listRounds(o.id)).map((r) => r.number), [1, 2, 3]);
});

Deno.test('a round in testing can be sent back', async () => {
  const { db, o } = await setup({ stage: 'delivered', app_slug: 'nw-abcdefghij' });
  const r1 = addRound(db, o.id, 1, 'testing');
  const b = await db.startBuild(o.id, 'round', 'owner', 'bigger');
  assertEquals([r1.status, (await db.getBuild(b.buildId!))!.note], ['building', 'bigger']);
});

Deno.test('closeJob, handover candidates, ready, reminders, auto-send, final deliver', async () => {
  let t = new Date('2026-12-09T10:00:00Z');
  const db = createFakeDb(() => t);
  db.settings.handover_auto_hours = 6; // written for the 6-hour wait (the default is 3 since 0031)
  const o = await seedOrder(db, { stage: 'delivered', app_slug: 'nw-abcdefghij', plan_ends_at: '2026-12-12T10:00:00.000Z' });
  assertEquals(await db.closeJob(crypto.randomUUID(), 'owner'), 'wrong_stage');
  assertEquals(await db.handoverCandidates(), []);
  const r1 = addRound(db, o.id, 1);
  assertEquals(await db.closeJob(o.id, 'client'), 'closing');
  assertEquals(await db.closeJob(o.id, 'owner'), 'already');
  assert(db.orderEvents.some((e) => e.kind === 'job_closing' && e.detail.by === 'client'));
  assertEquals(await db.handoverCandidates(), []); // a round is still queued
  assertEquals((await db.startBuild(o.id, 'round', 'auto', null)).outcome, 'started'); // rounds sent before closing still build
  r1.status = 'delivered';
  db.builds.at(-1)!.status = 'ok';
  assertEquals(await db.handoverCandidates(), [{ orderId: o.id, number: o.number, plan: o.plan }]);
  const h = await db.startBuild(o.id, 'handover', 'auto', null);
  assertEquals(await db.handoverCandidates(), []);
  assertEquals(await db.finishBuild(h.buildId!, { ...OK, previewUrl: 'https://handover.nw-abcdefghij.pages.dev' }), 'handover_ready');
  assertEquals([o.stage, o.handover_ready_at, o.handover_zip_path], ['delivered', t.toISOString(), `nw-abcdefghij/handover-b${h.buildId}.zip`]);
  assertEquals((await db.startBuild(o.id, 'round', 'owner', null)).outcome, 'wrong_stage');
  assertEquals((await db.startBuild(o.id, 'handover', 'owner', null)).outcome, 'wrong_stage'); // not rebuilt once ready
  assertEquals(await db.handoverRemindDue(), []);
  t = new Date('2026-12-09T15:00:00Z');
  assertEquals((await db.handoverRemindDue()).length, 1);
  assertEquals(await db.handoverSendDue(), []);
  t = new Date('2026-12-09T16:00:00Z');
  assertEquals((await db.handoverSendDue()).map((x) => x.orderId), [o.id]);
  const f = await db.startBuild(o.id, 'deliver', 'auto', null);
  assertEquals((await db.getBuild(f.buildId!))!.purpose, 'final');
  assertEquals(await db.handoverSendDue(), []);
  assertEquals(await db.finishBuild(f.buildId!, OK), 'complete');
  assertEquals([o.stage, o.handover_sent_at, o.hosted_until], ['complete', t.toISOString(), '2027-01-08T16:00:00.000Z']);
});

Deno.test('a failed handover keeps closing and is left to the owner; plan end makes a candidate', async () => {
  let t = new Date('2026-12-09T10:00:00Z');
  const db = createFakeDb(() => t);
  const o = await seedOrder(db, { stage: 'delivered', app_slug: 'nw-abcdefghij', plan_ends_at: '2026-12-09T12:00:00.000Z' });
  assertEquals(await db.handoverCandidates(), []);
  t = new Date('2026-12-09T12:00:00Z');
  assertEquals((await db.handoverCandidates()).length, 1);
  const h = await db.startBuild(o.id, 'handover', 'auto', null);
  assertEquals(o.closing_at, t.toISOString());
  assertEquals(await db.finishBuild(h.buildId!, FAIL), 'reverted');
  assertEquals([o.stage, o.handover_ready_at ?? null], ['delivered', null]);
  assertEquals(await db.handoverCandidates(), []);
});

Deno.test('stage guard: a report after the order was cancelled changes nothing (Review Focus 4)', async () => {
  const { db, o } = await setup();
  const b = await db.startBuild(o.id, 'build', 'owner', null);
  o.stage = 'declined';
  assertEquals(await db.finishBuild(b.buildId!, OK), 'already');
  const row = (await db.getBuild(b.buildId!))!;
  assertEquals([row.status, row.summary, o.stage, o.preview_url ?? null], ['failed', 'stage_changed', 'declined', null]);
  assert(!db.orderEvents.some((e) => e.kind === 'build_ok' || e.kind === 'build_failed'));
});

Deno.test('setBuildPlan: blank or null clears the plan', async () => {
  const { db, o } = await setup();
  assertEquals(await db.setBuildPlan(o.id, '  '), true);
  assertEquals(o.build_plan, null);
  assertEquals(await db.setBuildPlan(o.id, null), true);
});

Deno.test('a failed final deliver is not retried by the hourly lists; a stale build of a cancelled order is not returned', async () => {
  let t = new Date('2026-12-09T10:00:00Z');
  const db = createFakeDb(() => t);
  const o = await seedOrder(db, { stage: 'delivered', app_slug: 'nw-abcdefghij', handover_ready_at: '2026-12-09T03:00:00.000Z' });
  assertEquals((await db.handoverSendDue()).length, 1);
  const f = await db.startBuild(o.id, 'deliver', 'auto', null);
  assertEquals(await db.finishBuild(f.buildId!, FAIL), 'reverted');
  assertEquals(await db.handoverSendDue(), []);
  assertEquals(await db.handoverRemindDue(), []);
  // first deliver cancelled mid-build
  const p = await seedOrder(db, { stage: 'testing', app_slug: 'nw-klmnopqrst' });
  const d = await db.startBuild(p.id, 'deliver', 'owner', null);
  p.stage = 'declined';
  assertEquals(await db.finishBuild(d.buildId!, OK), 'already');
  assertEquals([p.stage, p.delivered_at ?? null], ['declined', null]);
  // stale build of a cancelled order: failed, not returned
  const q = await seedOrder(db, { stage: 'approved', build_plan: 'Make it.' });
  const b = await db.startBuild(q.id, 'build', 'owner', null);
  q.stage = 'declined';
  t = new Date('2026-12-09T15:00:00Z');
  assertEquals(await db.failStaleBuilds(3), []);
  assertEquals((await db.getBuild(b.buildId!))!.summary, 'stage_changed');
});

Deno.test('createDb: note photo and handover upload URLs, listBuilds, getCleanup, getHandoverExtra', async () => {
  const calls: { method: string; path: string; search: string; headers: Headers; body: unknown }[] = [];
  const f = (async (input: Request | string, init?: RequestInit) => {
    const r = new Request(input, init);
    const u = new URL(r.url);
    calls.push({ method: r.method, path: u.pathname, search: u.search, headers: r.headers, body: r.method === 'POST' ? await r.json() : null });
    if (u.pathname === '/storage/v1/object/sign/note-photos/o1/a.jpg') return Response.json({ signedURL: '/object/sign/note-photos/o1/a.jpg?token=r' });
    if (u.pathname === '/storage/v1/object/upload/sign/handovers/nw-abcdefghij/handover-b4.zip') {
      return Response.json({ url: '/object/upload/sign/handovers/nw-abcdefghij/handover-b4.zip?token=w' });
    }
    if (u.pathname === '/rest/v1/builds') return Response.json([{ id: 1 }, { id: 2 }]);
    if (u.pathname === '/rest/v1/studio_cleanups') return Response.json({ id: 3, slug: 'nw-aaaaaaaaaa' });
    if (u.pathname === '/rest/v1/settings') return Response.json({ handover_extra: null });
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  const db = createDb('https://proj.supabase.co', 'service-key', f);
  assertEquals(await db.createNotePhotoUrl('o1/a.jpg'), 'https://proj.supabase.co/storage/v1/object/sign/note-photos/o1/a.jpg?token=r');
  assertEquals(calls[0].body, { expiresIn: 300 });
  const up = await db.createHandoverUploadUrl('nw-abcdefghij/handover-b4.zip');
  assertEquals(new URL(up).origin, 'https://proj.supabase.co');
  assert(up.startsWith('https://proj.supabase.co/storage/v1/object/upload/sign/handovers/nw-abcdefghij/handover-b4.zip?token=w'));
  assertEquals(calls[1].headers.get('x-upsert'), 'true');
  assertEquals((await db.listBuilds('o1')).map((b) => b.id), [1, 2]);
  assert(calls[2].search.includes('order_id=eq.o1') && calls[2].search.includes('order=id'));
  assertEquals((await db.getCleanup(3))?.slug, 'nw-aaaaaaaaaa');
  assert(calls[3].search.includes('id=eq.3'));
  assertEquals(await db.getHandoverExtra(), '');
});

Deno.test('fake: listBuilds oldest first, getCleanup, getHandoverExtra', async () => {
  const { db, o } = await setup();
  await db.startBuild(o.id, 'build', 'owner', null);
  await db.finishBuild(1, FAIL);
  await db.startBuild(o.id, 'build', 'owner', null);
  assertEquals((await db.listBuilds(o.id)).map((b) => [b.id, b.status]), [[1, 'failed'], [2, 'starting']]);
  assertEquals(await db.listBuilds(crypto.randomUUID()), []);
  assertEquals(await db.getCleanup(1), null);
  assertEquals(await db.getHandoverExtra(), '');
  db.settings.handover_extra = 'Thanks!';
  assertEquals(await db.getHandoverExtra(), 'Thanks!');
});

// ---- 0043: the robot's head start on the full version (mirrors the pgTAP tests) ----

async function headSetup(state = 'in_progress') {
  const db = createFakeDb(() => new Date('2026-12-09T10:00:00Z'));
  const o = await seedOrder(db, { plan: 'basic', stage: 'full_build', payment_state: 'released', build_plan: '## Screens' });
  await db.offerPath2(o.id, 1, { totalCents: 26900, halfCents: 13500, kind: 'full', items: [] } as never, '2026-12-19');
  db.path2Jobs.find((j) => j.order_id === o.id)!.state = state;
  return { db, o };
}

Deno.test('head start: started at full_build (the stage stays), one by auto, three in all; ok -> full_ready, nothing else moves', async () => {
  const { db, o } = await headSetup();
  const r = await db.startBuild(o.id, 'build', 'auto', null);
  assertEquals(r.outcome, 'started');
  assertEquals(o.stage, 'full_build');
  assert(/^nw-[a-z]{10}$/.test(o.app_slug!));
  assertEquals(db.orderEvents.find((e) => e.kind === 'build_started')?.detail.head_start, true);
  assertEquals(await db.finishBuild(r.buildId!, { ok: true, previewUrl: 'https://b1.x.pages.dev', commit: null, summary: 'Built it' }), 'full_ready');
  const b = (await db.getBuild(r.buildId!))!;
  assertEquals([b.status, b.preview_url, b.summary, o.stage, o.preview_url ?? null], ['ok', 'https://b1.x.pages.dev', 'Built it', 'full_build', null]);
  assertEquals(db.path2Jobs.find((j) => j.order_id === o.id)!.state, 'in_progress');
  assertEquals((await db.startBuild(o.id, 'build', 'auto', null)).outcome, 'limit');
  for (let i = 0; i < 2; i++) {
    const again = await db.startBuild(o.id, 'build', 'owner', null);
    assertEquals(again.outcome, 'started');
    assertEquals(await db.finishBuild(again.buildId!, { ok: false, previewUrl: null, commit: null, summary: 'x' }), 'reverted');
    assertEquals(o.stage, 'full_build', 'a failed head start leaves the stage');
  }
  // the two failed ones are not counted for the owner (0050); auto still has its one start
  for (let i = 0; i < 2; i++) {
    const good = await db.startBuild(o.id, 'build', 'owner', null);
    assertEquals(good.outcome, 'started');
    await db.finishBuild(good.buildId!, { ok: true, previewUrl: 'https://b2.x.pages.dev', commit: null, summary: null });
  }
  assertEquals((await db.startBuild(o.id, 'build', 'owner', null)).outcome, 'limit');
});

Deno.test('head start: wrong_stage before the first half is paid, no_plan without a plan; kept once the client stops', async () => {
  const early = await headSetup('awaiting_first');
  assertEquals((await early.db.startBuild(early.o.id, 'build', 'auto', null)).outcome, 'wrong_stage');
  const bare = await headSetup();
  bare.o.build_plan = null;
  assertEquals((await bare.db.startBuild(bare.o.id, 'build', 'auto', null)).outcome, 'no_plan');
  const { db, o } = await headSetup();
  const id = (await db.startBuild(o.id, 'build', 'auto', null)).buildId!;
  assertEquals(await db.path2Stop(o.id, 'in_progress'), 'stopped');
  assertEquals(await db.finishBuild(id, { ok: true, previewUrl: 'https://b1.x.pages.dev', commit: null, summary: null }), 'full_ready');
  assertEquals(o.stage, 'complete');
  const gone = await headSetup();
  const gid = (await gone.db.startBuild(gone.o.id, 'build', 'auto', null)).buildId!;
  gone.o.stage = 'declined';
  assertEquals(await gone.db.finishBuild(gid, { ok: true, previewUrl: 'https://b1.x.pages.dev', commit: null, summary: null }), 'already');
  assertEquals(gone.o.stage, 'declined');
});

Deno.test('head start: Stop leaves the stage at full_build', async () => {
  const { db, o } = await headSetup();
  await db.startBuild(o.id, 'build', 'owner', null);
  assertEquals((await db.stopBuild(o.id)).outcome, 'stopped');
  assertEquals(o.stage, 'full_build');
});
