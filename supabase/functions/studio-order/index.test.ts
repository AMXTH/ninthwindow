import { assert, assertEquals } from 'jsr:@std/assert@1';
import { post, seedOrder, setupOwner } from '../_shared/orderTestKit.ts';
import { makeHandler } from './index.ts';

const KEY = 'studio-key-abcdefghijklmnopqrstuvwxyz0123456';
const req = (body: unknown, key = KEY) => {
  const r = post(body);
  return new Request(r.url, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
};
const setup = () => setupOwner({ env: { STUDIO_KEY: KEY } });
const seed = (s: ReturnType<typeof setup>) => seedOrder(s.db, {
  stage: 'approved', phone: '+15551234567', app_slug: 'nw-abcdefghij', build_plan: 'Make it blue',
  uploads: [{ path: 'orders/ID/photo one.jpg' }, { path: 'orders/other/leak.jpg' }],
  answers: { ref_links: [{ url: 'https://example.com/look', note: 'like this' }] },
});

Deno.test('studio-order: the wrong key is 401', async () => {
  const s = setup();
  await seed(s);
  assertEquals((await makeHandler(s.deps)(req({ buildId: 1 }, 'wrong'))).status, 401);
});

Deno.test('studio-order: a running build gives exactly the robot\'s brief and no client details', async () => {
  const s = setup();
  const o = await seed(s);
  (o.uploads as { path: string }[])[0].path = `orders/${o.id}/photo one.jpg`;
  s.db.briefs.push({ id: 1, order_id: o.id, version: 1, markdown: 'old', pdf_path: 'p1', counted: true, created_at: 'x' },
    { id: 2, order_id: o.id, version: 2, markdown: '# Latest brief', pdf_path: 'p2', counted: true, created_at: 'x' });
  await s.db.startBuild(o.id, 'build', 'owner', 'bigger logo');
  const res = await makeHandler(s.deps)(req({ buildId: 1 }));
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body, {
    buildId: 1, kind: 'build', slug: 'nw-abcdefghij', plan: 'two_weeks', firstBuild: true,
    brief: { markdown: '# Latest brief', pdfUrl: null }, buildPlan: 'Make it blue', sendBackNote: 'bigger logo',
    refs: [{ name: 'photo one.jpg', url: `https://signed.test/uploads/orders/${o.id}/photo one.jpg?expiresIn=300` }],
    links: [{ url: 'https://example.com/look', note: 'like this' }],
  });
  const text = JSON.stringify(body);
  for (const secret of ['ann@example.com', 'Ann', '5551234567', '1001']) assert(!text.includes(secret), secret);
});

Deno.test('studio-order: an uploaded-PDF brief comes as a signed link', async () => {
  const s = setup();
  const o = await seed(s);
  s.db.briefs.push({ id: 1, order_id: o.id, version: 1, markdown: null, pdf_path: 'briefs/b.pdf', counted: true, created_at: 'x' });
  await s.db.startBuild(o.id, 'build', 'owner', null);
  const body = await (await makeHandler(s.deps)(req({ buildId: 1 }))).json();
  assertEquals(body.brief, { markdown: null, pdfUrl: 'https://signed.test/briefs/briefs/b.pdf?expiresIn=600' });
  assertEquals(body.sendBackNote, null);
});

Deno.test('studio-order: a build that is not open is 409 not_running; unknown is 404; bad body 400', async () => {
  const s = setup();
  const o = await seed(s);
  const h = makeHandler(s.deps);
  await s.db.startBuild(o.id, 'build', 'owner', null);
  await s.db.finishBuild(1, { ok: true, previewUrl: 'https://nw-abcdefghij.pages.dev', commit: null, summary: null });
  const res = await h(req({ buildId: 1 }));
  assertEquals([res.status, await res.json()], [409, { error: 'not_running' }]);
  assertEquals((await h(req({ buildId: 99 }))).status, 404);
  assertEquals((await h(req({ buildId: '1' }))).status, 400);
});

Deno.test('studio-order: firstBuild is false once an earlier build is ok', async () => {
  const s = setup();
  const o = await seed(s);
  await s.db.startBuild(o.id, 'build', 'owner', null);
  await s.db.finishBuild(1, { ok: true, previewUrl: 'https://nw-abcdefghij.pages.dev', commit: null, summary: null });
  await s.db.startBuild(o.id, 'build', 'owner', 'again');
  const body = await (await makeHandler(s.deps)(req({ buildId: 2 }))).json();
  assertEquals(body.firstBuild, false);
});

Deno.test('studio-order: a build in running status (the robot has reported its run) is served too', async () => {
  const s = setup();
  const o = await seed(s);
  await s.db.startBuild(o.id, 'build', 'owner', null);
  await s.db.buildRunStarted(1, 77);
  assertEquals(s.db.builds[0].status, 'running');
  const res = await makeHandler(s.deps)(req({ buildId: 1 }));
  assertEquals([res.status, (await res.json()).buildId], [200, 1]);
});
