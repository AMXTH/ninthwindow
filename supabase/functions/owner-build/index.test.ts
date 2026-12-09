import { assertEquals } from 'jsr:@std/assert@1';
import { ownerReq, seedOrder, setupOwner } from '../_shared/orderTestKit.ts';
import { makeHandler } from './index.ts';

const ENV = { STUDIO_REPO: 'acme/studio', STUDIO_GITHUB_TOKEN: 'ghp_x', STUDIO_KEY: 'k'.repeat(40) };
const gh = (status: number) => (url: string) => url.startsWith('https://api.github.com/') ? new Response(null, { status }) : undefined;
const ghCalls = (s: ReturnType<typeof setupOwner>) => s.calls.filter((c) => c.url.startsWith('https://api.github.com/'));
const approved = (s: ReturnType<typeof setupOwner>, over = {}) =>
  seedOrder(s.db, { stage: 'approved', payment_state: 'captured', build_plan: 'Make it blue', app_slug: 'nw-abcdefghij', ...over });
const alert = (orderId: string, kind: 'build_failed' | 'build_ready', id: number) => ({
  id, order_id: orderId, kind, dedupe_key: `${kind}:old${id}`, priority: 1 as const, title: 't', created_at: '2026-12-06T00:00:00Z', sent_at: null,
  send_attempts: 0, dismissed_at: null,
});

Deno.test('owner-build: 401 and 403 for the wrong caller, nothing dispatched', async () => {
  for (const [user, status] of [[null, 401], ['someone-else', 403]] as const) {
    const s = setupOwner({ user, env: ENV, other: gh(204) });
    const o = await approved(s);
    assertEquals((await makeHandler(s.deps)(ownerReq({ orderId: o.id, action: 'start' }))).status, status);
    assertEquals([o.stage, ghCalls(s).length, s.db.builds.length], ['approved', 0, 0]);
  }
});

Deno.test('owner-build: start dispatches once, moves to building and dismisses the build alerts; a second start is busy', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const o = await approved(s);
  s.db.ownerAlerts.push(alert(o.id, 'build_failed', 1), alert(o.id, 'build_ready', 2));
  const h = makeHandler(s.deps);
  const res = await h(ownerReq({ orderId: o.id, action: 'start', note: '  Make the logo bigger ' }));
  assertEquals([res.status, await res.json()], [200, { stage: 'building', buildId: 1 }]);
  assertEquals(o.stage, 'building');
  assertEquals(s.db.builds[0].note, 'Make the logo bigger');
  assertEquals(ghCalls(s).length, 1);
  assertEquals(JSON.parse(String(ghCalls(s)[0].init?.body)).inputs.build_id, '1');
  assertEquals(s.db.ownerAlerts.map((a) => !!a.dismissed_at), [true, true]);
  const again = await h(ownerReq({ orderId: o.id, action: 'start' }));
  assertEquals([again.status, await again.json()], [409, { error: 'busy' }]);
  assertEquals(ghCalls(s).length, 1);
});

Deno.test('owner-build: start without a plan is no_plan, at stage brief it is wrong_stage, unknown is 404; none dispatch', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const h = makeHandler(s.deps);
  const noPlan = await approved(s, { build_plan: null });
  const brief = await seedOrder(s.db, { build_plan: 'x', number: 2 });
  for (const [o, want] of [[noPlan, 'no_plan'], [brief, 'wrong_stage']] as const) {
    const res = await h(ownerReq({ orderId: o.id, action: 'start' }));
    assertEquals([res.status, await res.json()], [409, { error: want }]);
  }
  assertEquals((await h(ownerReq({ orderId: crypto.randomUUID(), action: 'start' }))).status, 404);
  assertEquals([ghCalls(s).length, s.db.builds.length], [0, 0]);
});

Deno.test('owner-build: a refused dispatch is 502, the stage goes back, the build failed, one build_failed alert', async () => {
  const s = setupOwner({ env: ENV, other: gh(401) });
  const o = await approved(s);
  const res = await makeHandler(s.deps)(ownerReq({ orderId: o.id, action: 'start' }));
  assertEquals([res.status, await res.json()], [502, { error: 'dispatch_failed' }]);
  assertEquals([o.stage, s.db.builds[0].status, s.db.builds[0].summary], ['approved', 'failed', 'dispatch_failed']);
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key]), [['build_failed', 'build_failed:1']]);
});

Deno.test('owner-build: a Stop landing between the start and a refused dispatch raises no build_failed alert', async () => {
  const s = setupOwner({ env: ENV, other: (url: string) => {
    if (!url.startsWith('https://api.github.com/')) return undefined;
    s.db.stopBuild(o.id); // the owner's Stop, while the dispatch is in flight
    return new Response(null, { status: 500 });
  } });
  const o = await approved(s);
  const res = await makeHandler(s.deps)(ownerReq({ orderId: o.id, action: 'start' }));
  assertEquals([res.status, s.db.builds[0].status, s.db.ownerAlerts.length], [502, 'stopped', 0]);
});

Deno.test('owner-build: stop cancels the run and puts the stage back; with nothing open it is 409 not_building', async () => {
  const s = setupOwner({ env: ENV, other: gh(202) });
  const o = await approved(s);
  const h = makeHandler(s.deps);
  assertEquals((await h(ownerReq({ orderId: o.id, action: 'stop' }))).status, 409);
  await s.db.startBuild(o.id, 'build', 'owner', null);
  await s.db.buildRunStarted(1, 77);
  const res = await h(ownerReq({ orderId: o.id, action: 'stop' }));
  assertEquals([res.status, await res.json()], [200, { stage: 'approved', cancelled: true }]);
  assertEquals(ghCalls(s).map((c) => c.url), ['https://api.github.com/repos/acme/studio/actions/runs/77/cancel']);
  assertEquals(await (await h(ownerReq({ orderId: o.id, action: 'stop' }))).json(), { error: 'not_building' });
});

Deno.test('owner-build: stop before the run started cancels nothing', async () => {
  const s = setupOwner({ env: ENV, other: gh(202) });
  const o = await approved(s);
  await s.db.startBuild(o.id, 'build', 'owner', null);
  assertEquals(await (await makeHandler(s.deps)(ownerReq({ orderId: o.id, action: 'stop' }))).json(), { stage: 'approved', cancelled: false });
  assertEquals(ghCalls(s).length, 0);
});

Deno.test('owner-build: plan saves trimmed text, refuses 0 or 20 001 characters and the wrong stage', async () => {
  const s = setupOwner({ env: ENV });
  const o = await approved(s);
  const h = makeHandler(s.deps);
  assertEquals((await h(ownerReq({ orderId: o.id, action: 'plan', text: 'x'.repeat(20_001) }))).status, 400);
  assertEquals((await h(ownerReq({ orderId: o.id, action: 'plan', text: '   ' }))).status, 400);
  const res = await h(ownerReq({ orderId: o.id, action: 'plan', text: '  New plan ' }));
  assertEquals([res.status, await res.json(), o.build_plan], [200, { saved: true }, 'New plan']);
  assertEquals((await h(ownerReq({ orderId: o.id, action: 'plan', text: 'x'.repeat(20_000) }))).status, 200);
  const declined = await seedOrder(s.db, { stage: 'declined', number: 2 });
  const no = await h(ownerReq({ orderId: declined.id, action: 'plan', text: 'x' }));
  assertEquals([no.status, await no.json()], [409, { error: 'wrong_stage' }]);
});

Deno.test('owner-build: bad bodies are 400', async () => {
  const s = setupOwner({ env: ENV });
  const o = await approved(s);
  const h = makeHandler(s.deps);
  for (const body of [{}, { orderId: 'nope', action: 'start' }, { orderId: o.id }, { orderId: o.id, action: 'burn' },
    { orderId: o.id, action: 'start', note: 5 }, { orderId: o.id, action: 'start', note: 'x'.repeat(2001) }]) {
    assertEquals((await h(ownerReq(body))).status, 400);
  }
});
