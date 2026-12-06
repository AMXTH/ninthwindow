import { assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb } from '../_shared/db.ts';
import { hashToken } from '../_shared/tokens.ts';
import { captureLogs } from '../_shared/orderTestKit.ts';
import { makeHandler as remove } from './index.ts';

const T0 = new Date('2026-12-06T10:00:00Z');
function setup() {
  const db = createFakeDb();
  let clock = T0;
  const f = (() => Promise.reject(new Error('no network expected'))) as unknown as typeof fetch;
  return { db, deps: { db, fetch: f, now: () => clock, env: () => undefined }, setClock: (d: Date) => (clock = d) };
}
const post = (body: unknown, ip = '1.1.1.1') =>
  new Request('https://x/fn', { method: 'POST', headers: { 'cf-connecting-ip': ip, origin: 'https://ninthwindow.app' }, body: JSON.stringify(body) });

async function seed(db: ReturnType<typeof createFakeDb>, n = 3, token = 'tok', expires = '2026-12-13T10:00:00.000Z') {
  await db.insertDraft({ resume_hash: await hashToken(token), email: null, answers: {}, uploads: [], summary: null, plan: null, source: null, expires_at: expires });
  const d = db.drafts[db.drafts.length - 1];
  const paths = (await db.claimUploadSlots(d.id, n))!;
  for (const p of paths) db.objects.add(p);
  return { id: d.id, paths };
}

Deno.test('removes the path from the draft and deletes the stored photo', async () => {
  const s = setup();
  const { id, paths } = await seed(s.db);
  const res = await remove(s.deps)(post({ resumeToken: 'tok', path: paths[1] }));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { removed: true });
  assertEquals(s.db.drafts[0].uploads, [{ path: `drafts/${id}/0.jpg` }, { path: `drafts/${id}/2.jpg` }]);
  assertEquals(s.db.objects.has(paths[1]), false);
  assertEquals(s.db.objects.has(paths[0]), true);
});

Deno.test('a photo whose object is already gone (upload never finished) is still removed from the list', async () => {
  const s = setup();
  const { paths } = await seed(s.db, 2);
  s.db.objects.delete(paths[0]);
  assertEquals((await remove(s.deps)(post({ resumeToken: 'tok', path: paths[0] }))).status, 200);
  assertEquals((s.db.drafts[0].uploads as unknown[]).length, 1);
});

Deno.test('a repeat (retry after a lost answer) is 200 and removes nothing else', async () => {
  const s = setup();
  const { paths } = await seed(s.db, 2);
  assertEquals((await remove(s.deps)(post({ resumeToken: 'tok', path: paths[0] }))).status, 200);
  const again = await remove(s.deps)(post({ resumeToken: 'tok', path: paths[0] }));
  assertEquals(again.status, 200);
  assertEquals(await again.json(), { removed: false });
  assertEquals((s.db.drafts[0].uploads as unknown[]).length, 1);
  assertEquals(s.db.objects.has(paths[1]), true);
});

Deno.test('never touches another draft\'s photo', async () => {
  const s = setup();
  await seed(s.db, 1, 'tok');
  const other = await seed(s.db, 1, 'other');
  const res = await remove(s.deps)(post({ resumeToken: 'tok', path: other.paths[0] }));
  assertEquals(res.status, 404);
  assertEquals((await res.json()).error, 'not_found');
  assertEquals(s.db.objects.has(other.paths[0]), true);
  assertEquals((s.db.drafts[1].uploads as unknown[]).length, 1);
});

Deno.test('bad body 400; unknown token 404; expired 410; nothing removed', async () => {
  const s = setup();
  const { paths } = await seed(s.db, 1);
  for (const body of [{}, { resumeToken: 'tok' }, { path: paths[0] }, { resumeToken: '', path: paths[0] }, { resumeToken: 'tok', path: 7 },
    { resumeToken: 'tok', path: 'x'.repeat(201) }, { resumeToken: 'tok', path: '../etc/passwd' }]) {
    assertEquals((await remove(s.deps)(post(body))).status, 400);
  }
  assertEquals((await remove(s.deps)(post({ resumeToken: 'nope', path: paths[0] }))).status, 404);
  s.setClock(new Date('2026-12-14T00:00:00Z'));
  assertEquals((await remove(s.deps)(post({ resumeToken: 'tok', path: paths[0] }))).status, 410);
  assertEquals((s.db.drafts[0].uploads as unknown[]).length, 1);
  assertEquals(s.db.objects.has(paths[0]), true);
});

Deno.test('rate limit 30/min per IP is checked first', async () => {
  const s = setup();
  for (let i = 0; i < 30; i++) assertEquals((await remove(s.deps)(post({}))).status, 400);
  assertEquals((await remove(s.deps)(post({}))).status, 429);
  assertEquals((await remove(s.deps)(post({}, '2.2.2.2'))).status, 400);
});

Deno.test('a storage failure is a 500 without the path or token in the logs, and a retry finishes the job', async () => {
  const s = setup();
  const { paths } = await seed(s.db, 1);
  const real = s.db.deleteUploadObject;
  s.db.deleteUploadObject = () => Promise.reject(new Error('storage_error'));
  const logs = await captureLogs(async () => {
    assertEquals((await remove(s.deps)(post({ resumeToken: 'tok', path: paths[0] }))).status, 500);
  });
  assertEquals(logs.includes('tok'), false);
  assertEquals(logs.includes(paths[0]), false);
  s.db.deleteUploadObject = real;
  assertEquals((await remove(s.deps)(post({ resumeToken: 'tok', path: paths[0] }))).status, 200);
  assertEquals(s.db.objects.has(paths[0]), false);
});
