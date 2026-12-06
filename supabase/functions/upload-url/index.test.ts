import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb } from '../_shared/db.ts';
import { hashToken } from '../_shared/tokens.ts';
import { makeHandler as upload } from './index.ts';

const T0 = new Date('2026-12-06T10:00:00Z');
function setup(turnstileOk = true) {
  const db = createFakeDb();
  let clock = T0;
  const f = ((url: string) =>
    url.includes('turnstile') ? Promise.resolve(Response.json({ success: turnstileOk })) : Promise.reject(new Error('unexpected'))) as unknown as typeof fetch;
  const env = (k: string) => ({ TURNSTILE_SECRET: 's' } as Record<string, string>)[k];
  return { db, deps: { db, fetch: f, now: () => clock, env }, setClock: (d: Date) => (clock = d) };
}
const post = (body: unknown, ip = '1.1.1.1') =>
  new Request('https://x/fn', { method: 'POST', headers: { 'cf-connecting-ip': ip, origin: 'https://ninthwindow.app' }, body: JSON.stringify(body) });

async function seed(db: ReturnType<typeof createFakeDb>, uploads: unknown[] = [], expires = '2026-12-13T10:00:00.000Z') {
  await db.insertDraft({ resume_hash: await hashToken('tok'), email: null, answers: {}, uploads, summary: null, plan: null, source: null, expires_at: expires });
}

Deno.test('issues signed urls under drafts/<id>/<n>.jpg and records the paths', async () => {
  const s = setup();
  await seed(s.db);
  const res = await upload(s.deps)(post({ turnstile: 't', resumeToken: 'tok', count: 3 }));
  assertEquals(res.status, 200);
  const { urls } = await res.json();
  const id = s.db.drafts[0].id;
  assertEquals(urls.map((u: { path: string }) => u.path), [0, 1, 2].map((n) => `drafts/${id}/${n}.jpg`));
  assert(urls.every((u: { signedUrl: string }) => u.signedUrl.startsWith('https://signed.test/')));
  assertEquals((s.db.drafts[0].uploads as unknown[]).length, 3);
  // next request continues numbering
  const { urls: more } = await (await upload(s.deps)(post({ turnstile: 't', resumeToken: 'tok', count: 2 }))).json();
  assertEquals(more.map((u: { path: string }) => u.path), [3, 4].map((n) => `drafts/${id}/${n}.jpg`));
});

Deno.test('refuses more than 10 files per draft with 409', async () => {
  const s = setup();
  await seed(s.db);
  assertEquals((await upload(s.deps)(post({ turnstile: 't', resumeToken: 'tok', count: 10 }))).status, 200);
  assertEquals((await upload(s.deps)(post({ turnstile: 't', resumeToken: 'tok', count: 1 }))).status, 409);
});

Deno.test('11 in one request is 400; existing uploads count towards the limit', async () => {
  const s = setup();
  await seed(s.db, Array.from({ length: 8 }, (_, i) => ({ path: `x/${i}.jpg` })));
  assertEquals((await upload(s.deps)(post({ turnstile: 't', resumeToken: 'tok', count: 3 }))).status, 409);
  assertEquals((await upload(s.deps)(post({ turnstile: 't', resumeToken: 'tok', count: 2 }))).status, 200);
  const s2 = setup();
  await seed(s2.db);
  assertEquals((await upload(s2.deps)(post({ turnstile: 't', resumeToken: 'tok', count: 11 }))).status, 400);
});

Deno.test('bad count is 400 (before Turnstile); unknown token 404; expired 410; bad Turnstile 403', async () => {
  const s = setup();
  await seed(s.db);
  for (const count of [0, -1, 1.5, 11, '2', null]) {
    assertEquals((await upload(s.deps)(post({ turnstile: 't', resumeToken: 'tok', count }))).status, 400);
  }
  const t = setup(false);
  assertEquals((await upload(t.deps)(post({ turnstile: 't', resumeToken: 'tok', count: 0 }))).status, 400);
  assertEquals((await upload(s.deps)(post({ turnstile: 't', resumeToken: 'nope', count: 1 }))).status, 404);
  s.setClock(new Date('2026-12-14T00:00:00Z'));
  assertEquals((await upload(s.deps)(post({ turnstile: 't', resumeToken: 'tok', count: 1 }))).status, 410);
  const bad = setup(false);
  await seed(bad.db);
  assertEquals((await upload(bad.deps)(post({ turnstile: 't', resumeToken: 'tok', count: 1 }))).status, 403);
  assertEquals(bad.db.drafts[0].uploads, []);
});

Deno.test('rate limit is checked before Turnstile (30/min per IP)', async () => {
  const s = setup(false);
  await seed(s.db);
  for (let i = 0; i < 30; i++) assertEquals((await upload(s.deps)(post({ turnstile: 't', resumeToken: 'tok', count: 1 }))).status, 403);
  assertEquals((await upload(s.deps)(post({ turnstile: 't', resumeToken: 'tok', count: 1 }))).status, 429);
});
