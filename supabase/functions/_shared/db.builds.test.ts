import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb } from './db.ts';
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
