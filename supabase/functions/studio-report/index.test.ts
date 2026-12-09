import { assertEquals } from 'jsr:@std/assert@1';
import { seedOrder, setupOwner } from '../_shared/orderTestKit.ts';
import { makeHandler } from './index.ts';

const KEY = 'studio-key-abcdefghijklmnopqrstuvwxyz0123456';
const req = (body: unknown, key = KEY) => new Request('https://x/fn', {
  method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body),
});
const COMMIT = 'a'.repeat(40);
async function setup() {
  const s = setupOwner({ env: { STUDIO_KEY: KEY } });
  const o = await seedOrder(s.db, { stage: 'approved', build_plan: 'p', app_slug: 'nw-abcdefghij' });
  await s.db.startBuild(o.id, 'build', 'owner', null);
  return { s, o, h: makeHandler(s.deps) };
}

Deno.test('studio-report: the wrong key is 401 and nothing changes', async () => {
  const { s, o, h } = await setup();
  assertEquals((await h(req({ buildId: 1, event: 'started', runId: 5 }, 'nope'))).status, 401);
  assertEquals(s.db.builds[0].run_id, null);
  assertEquals(o.stage, 'building');
});

Deno.test('studio-report: started records the run id; a repeat or a closed build is 409 not_running; bad run ids are 400', async () => {
  const { s, h } = await setup();
  const res = await h(req({ buildId: 1, event: 'started', runId: 77 }));
  assertEquals([res.status, await res.json(), s.db.builds[0].run_id, s.db.builds[0].status], [200, { ok: true }, 77, 'running']);
  const repeat = await h(req({ buildId: 1, event: 'started', runId: 78 }));
  assertEquals([repeat.status, await repeat.json(), s.db.builds[0].run_id], [409, { error: 'not_running' }, 77]);
  for (const runId of [0, -1, 1.5, '7']) assertEquals((await h(req({ buildId: 1, event: 'started', runId }))).status, 400);
  await s.db.stopBuild(s.db.builds[0].order_id);
  const late = await h(req({ buildId: 1, event: 'started', runId: 78 }));
  assertEquals([late.status, await late.json()], [409, { error: 'not_running' }]);
});

Deno.test('studio-report: finished ok moves to testing, stores the preview and raises one build_ready', async () => {
  const { s, o, h } = await setup();
  const body = { buildId: 1, event: 'finished', ok: true, previewUrl: 'https://r0.nw-abcdefghij.pages.dev', commit: COMMIT, summary: 'done' };
  const res = await h(req(body));
  assertEquals([res.status, o.stage, o.preview_url, s.db.builds[0].commit_sha], [200, 'testing', 'https://r0.nw-abcdefghij.pages.dev', COMMIT]);
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.title]), [['build_ready', 'build_ready:1', 'Preview ready: #1001 two_weeks']]);
  const again = await h(req(body));
  assertEquals([again.status, await again.json(), s.db.ownerAlerts.length], [200, { already: true }, 1]);
});

Deno.test('studio-report: a preview on another host or another order\'s slug, or none, is 400 bad_preview and nothing changes', async () => {
  const { s, o, h } = await setup();
  for (const previewUrl of ['https://evil.example/', 'https://r0.nw-zzzzzzzzzz.pages.dev', undefined]) {
    const res = await h(req({ buildId: 1, event: 'finished', ok: true, previewUrl }));
    assertEquals([res.status, await res.json()], [400, { error: 'bad_preview' }]);
  }
  assertEquals([o.stage, o.preview_url, s.db.builds[0].status, s.db.ownerAlerts.length], ['building', undefined, 'starting', 0]);
});

Deno.test('studio-report: finished with ok false reverts the stage and raises build_failed', async () => {
  const { s, o, h } = await setup();
  const res = await h(req({ buildId: 1, event: 'finished', ok: false, summary: 'tests failed' }));
  assertEquals([res.status, o.stage, s.db.builds[0].status, s.db.builds[0].summary], [200, 'approved', 'failed', 'tests failed']);
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.title]), [['build_failed', 'build_failed:1', 'Build failed: #1001 two_weeks']]);
});

Deno.test('studio-report: a report for a stopped build is 200 already, raises nothing and changes nothing', async () => {
  const { s, o, h } = await setup();
  await s.db.stopBuild(o.id);
  for (const ok of [true, false]) {
    const res = await h(req({ buildId: 1, event: 'finished', ok, previewUrl: 'https://nw-abcdefghij.pages.dev' }));
    assertEquals([res.status, await res.json()], [200, { already: true }]);
  }
  assertEquals([o.stage, s.db.builds[0].status, s.db.ownerAlerts.length], ['approved', 'stopped', 0]);
});

Deno.test('studio-report: bad commit, long summary, unknown event, unknown build are refused', async () => {
  const { h } = await setup();
  const ok = { buildId: 1, event: 'finished', ok: false };
  for (const extra of [{ commit: 'abc' }, { commit: COMMIT.toUpperCase() }, { summary: 'x'.repeat(201) }]) {
    assertEquals((await h(req({ ...ok, ...extra }))).status, 400);
  }
  assertEquals((await h(req({ buildId: 1, event: 'exploded' }))).status, 400);
  assertEquals((await h(req({ ...ok, buildId: 9 }))).status, 404);
});

Deno.test('studio-report: a late ok report for a build that is no longer open is already, even with a bad or missing preview', async () => {
  const { s, o, h } = await setup();
  await s.db.stopBuild(o.id);
  for (const extra of [{}, { previewUrl: 'https://evil.example.com' }]) {
    const res = await h(req({ buildId: 1, event: 'finished', ok: true, ...extra }));
    assertEquals([res.status, await res.json()], [200, { already: true }]);
  }
  assertEquals(s.db.ownerAlerts.length, 0);
});
