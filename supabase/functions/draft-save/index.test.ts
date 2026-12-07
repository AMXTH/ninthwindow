import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb } from '../_shared/db.ts';
import { hashToken } from '../_shared/tokens.ts';
import { draftToken } from '../_shared/orderToken.ts';
import { captureLogs } from '../_shared/orderTestKit.ts';
import { makeHandler as save } from './index.ts';
import { makeHandler as resume } from '../draft-resume/index.ts';
import { makeHandler as track } from '../track/index.ts';

const T0 = new Date('2026-12-06T10:00:00Z');
const TOKEN_SECRET = 'draft-token-secret-'.padEnd(40, 'z');
function setup(turnstileOk = true, tokenSecret: string | null = TOKEN_SECRET) { // null: not set
  const db = createFakeDb();
  const calls: { url: string; body?: string }[] = [];
  let clock = T0;
  const f = ((url: string, init?: RequestInit) => {
    calls.push({ url, body: typeof init?.body === 'string' ? init.body : undefined });
    if (url.includes('turnstile')) return Promise.resolve(Response.json({ success: turnstileOk }));
    return Promise.resolve(Response.json({ id: 'e1' }));
  }) as unknown as typeof fetch;
  const env = (k: string) => ({ TURNSTILE_SECRET: 's', RESEND_API_KEY: 'rk', EMAIL_FROM: 'NinthWindow <hello@ninthwindow.app>',
    ...(tokenSecret === null ? {} : { ORDER_TOKEN_SECRET: tokenSecret }) } as Record<string, string>)[k];
  const deps = { db, fetch: f, now: () => clock, env };
  return { db, calls, deps, setClock: (d: Date) => (clock = d) };
}
const post = (body: unknown, ip = '1.1.1.1') =>
  new Request('https://x/fn', { method: 'POST', headers: { 'cf-connecting-ip': ip, origin: 'https://ninthwindow.app' }, body: JSON.stringify(body) });
const base = { turnstile: 't', answers: { a: 1 }, uploads: [] };

Deno.test('invalid Turnstile returns 403 and writes nothing', async () => {
  const s = setup(false);
  const res = await save(s.deps)(post({ ...base, email: 'a@b.co' }));
  assertEquals(res.status, 403);
  assertEquals(s.db.drafts.length, 0);
  assert(!s.calls.some((c) => c.url.includes('resend')));
});

Deno.test('create stores only the hash, expires in 7 days, emails resume link once', async () => {
  const s = setup();
  const res = await save(s.deps)(post({ ...base, email: 'a@b.co' }));
  assertEquals(res.status, 200);
  assertEquals(res.headers.get('access-control-allow-origin'), 'https://ninthwindow.app');
  const { resumeToken, expiresAt } = await res.json();
  assertEquals(expiresAt, '2026-12-13T10:00:00.000Z');
  assertEquals(s.db.drafts[0].resume_hash, await hashToken(resumeToken));
  assert(!JSON.stringify(s.db.drafts).includes(resumeToken));
  const mail = s.calls.filter((c) => c.url.includes('resend'));
  assertEquals(mail.length, 1);
  assert(mail[0].body!.includes(`https://ninthwindow.app/#resume-${resumeToken}`));
  // same email again: no second email
  await save(s.deps)(post({ ...base, resumeToken, email: 'a@b.co' }));
  assertEquals(s.calls.filter((c) => c.url.includes('resend')).length, 1);
});

Deno.test('second save with same token updates the row', async () => {
  const s = setup();
  const { resumeToken } = await (await save(s.deps)(post(base))).json();
  const res = await save(s.deps)(post({ ...base, resumeToken, answers: { a: 2 } }));
  assertEquals(res.status, 200);
  assertEquals((await res.json()).resumeToken, resumeToken);
  assertEquals(s.db.drafts.length, 1);
  assertEquals(s.db.drafts[0].answers, { a: 2 });
  assertEquals(s.calls.filter((c) => c.url.includes('resend')).length, 0); // no email given
});

Deno.test('save refuses the 21st request a minute per IP', async () => {
  const s = setup();
  for (let i = 0; i < 20; i++) assertEquals((await save(s.deps)(post(base))).status, 200);
  assertEquals((await save(s.deps)(post(base))).status, 429);
  assertEquals((await save(s.deps)(post(base, '2.2.2.2'))).status, 200);
});

Deno.test('draft-resume: 404 unknown, 410 expired, 200 with data', async () => {
  const s = setup();
  assertEquals((await resume(s.deps)(post({ resumeToken: 'nope' }))).status, 404);
  const { resumeToken } = await (await save(s.deps)(post({ ...base, plan: 'starter' }))).json();
  const ok = await resume(s.deps)(post({ resumeToken }));
  assertEquals(ok.status, 200);
  const body = await ok.json();
  assertEquals(body.answers, { a: 1 });
  assertEquals(body.plan, 'starter');
  s.setClock(new Date('2026-12-14T00:00:00Z'));
  assertEquals((await resume(s.deps)(post({ resumeToken }))).status, 410);
  assertEquals((await save(s.deps)(post({ ...base, resumeToken }))).status, 410);
});

Deno.test('track inserts a visit, 204, rejects unknown/paid kinds, 60/min', async () => {
  const s = setup();
  const res = await track(s.deps)(post({ kind: 'open', source: 'qr' }));
  assertEquals(res.status, 204);
  assertEquals(s.db.visits, [{ kind: 'open', source: 'qr' }]);
  assertEquals((await track(s.deps)(post({ kind: 'paid' }))).status, 400);
  assertEquals((await track(s.deps)(post({ kind: 'zzz' }))).status, 400);
  assertEquals(s.calls.length, 0);
  for (let i = 0; i < 57; i++) await track(s.deps)(post({ kind: 'open' }));
  assertEquals((await track(s.deps)(post({ kind: 'open' }))).status, 429);
});

Deno.test('partial save keeps stored plan and summary', async () => {
  const s = setup();
  const { resumeToken } = await (await save(s.deps)(post({ ...base, plan: 'starter', summary: { k: 1 }, source: 'qr' }))).json();
  await save(s.deps)(post({ ...base, resumeToken, answers: { a: 9 } }));
  const d = s.db.drafts[0];
  assertEquals(d.plan, 'starter');
  assertEquals(d.summary, { k: 1 });
  assertEquals(d.source, 'qr');
  assertEquals(d.answers, { a: 9 });
});

Deno.test('invalid plan is 400', async () => {
  const s = setup();
  assertEquals((await save(s.deps)(post({ ...base, plan: 'gold' }))).status, 400);
  assertEquals(s.db.drafts.length, 0);
});

Deno.test('per-recipient email limit: 4th new draft still saves, email skipped', async () => {
  const s = setup();
  for (let i = 0; i < 4; i++) assertEquals((await save(s.deps)(post({ ...base, email: 'Same@B.co' }, `9.9.9.${i}`))).status, 200);
  assertEquals(s.db.drafts.length, 4);
  assertEquals(s.calls.filter((c) => c.url.includes('resend')).length, 3);
});

Deno.test('uploads are server-owned: create stores [], update ignores client uploads', async () => {
  const s = setup();
  const { resumeToken } = await (await save(s.deps)(post({ ...base, uploads: [{ path: 'drafts/other/0.jpg' }] }))).json();
  assertEquals(s.db.drafts[0].uploads, []);
  s.db.drafts[0].uploads = [{ path: `drafts/${s.db.drafts[0].id}/0.jpg` }];
  await save(s.deps)(post({ ...base, resumeToken, uploads: [{ path: 'drafts/other/0.jpg' }] }));
  await save(s.deps)(post({ ...base, resumeToken, uploads: [] }));
  assertEquals(s.db.drafts[0].uploads, [{ path: `drafts/${s.db.drafts[0].id}/0.jpg` }]);
});

Deno.test('summary answersHash is server-owned: client cannot set it and a client save keeps the stored one', async () => {
  const s = setup();
  const { resumeToken } = await (await save(s.deps)(post({ ...base, summary: { cards: [], answersHash: 'forged' } }))).json();
  assertEquals(s.db.drafts[0].summary, { cards: [] });
  (s.db.drafts[0].summary as Record<string, unknown>).answersHash = 'server-hash';
  await save(s.deps)(post({ ...base, resumeToken, summary: { cards: [{ key: 'purpose' }], answersHash: 'forged' } }));
  assertEquals(s.db.drafts[0].summary, { cards: [{ key: 'purpose' }], answersHash: 'server-hash' });
});

Deno.test('create derives the resume token from the server-generated draft id (HMAC, draft: purpose)', async () => {
  const s = setup();
  const { resumeToken } = await (await save(s.deps)(post({ ...base, id: '00000000-0000-0000-0000-000000000009' }))).json();
  const d = s.db.drafts[0];
  assert(/^[0-9a-f-]{36}$/.test(d.id) && d.id !== '00000000-0000-0000-0000-000000000009', 'id is generated server-side');
  assertEquals(resumeToken, await draftToken(TOKEN_SECRET, d.id));
  assertEquals(d.resume_hash, await hashToken(resumeToken));
  // a second draft gets another id and so another token
  const second = await (await save(s.deps)(post(base))).json();
  assert(second.resumeToken !== resumeToken);
});

Deno.test('create fails closed with 500 no_token_secret when ORDER_TOKEN_SECRET is missing or short; nothing is written', async () => {
  for (const secret of [null, '', 'short'.repeat(6)]) {
    const s = setup(true, secret);
    let res!: Response;
    const logs = await captureLogs(async () => void (res = await save(s.deps)(post({ ...base, email: 'a@b.co' }))));
    assertEquals(res.status, 500);
    assertEquals((await res.json()).error, 'no_token_secret');
    assertEquals(s.db.drafts.length, 0);
    assert(!s.calls.some((c) => c.url.includes('resend')));
    assert(logs.includes('no_token_secret') && !logs.includes('a@b.co'), logs);
  }
});

Deno.test('answers.ref_links: valid links are saved; anything else is 400 and writes nothing', async () => {
  const s = setup();
  const links = [{ url: 'https://example.com/look', note: 'this colour' }];
  const { resumeToken } = await (await save(s.deps)(post({ ...base, answers: { a: 1, ref_links: links } }))).json();
  assertEquals((s.db.drafts[0].answers as Record<string, unknown>).ref_links, links);
  const ok = { url: 'https://example.com/', note: '' };
  for (const bad of [
    'https://example.com/',
    [{ url: 'https:////evil.com', note: '' }],
    [{ url: 'https:evil.com', note: '' }],
    [{ url: 'https://example.com', note: '' }], // not the normalised form (https://example.com/)
    [{ url: 'http://example.com', note: '' }],
    [{ url: 'javascript:alert(1)', note: '' }],
    [{ url: 'https://example.com/' + 'x'.repeat(481), note: '' }],
    [{ url: 'https://example.com/', note: 'n'.repeat(301) }],
    [{ url: 'https://example.com/' }],
    Array(11).fill(ok),
  ]) {
    const res = await save(s.deps)(post({ ...base, resumeToken, answers: { a: 2, ref_links: bad } }));
    assertEquals(res.status, 400);
    assertEquals((await res.json()).error, 'bad_ref_links');
  }
  assertEquals((s.db.drafts[0].answers as Record<string, unknown>).a, 1);
  const fresh = setup();
  assertEquals((await save(fresh.deps)(post({ ...base, answers: { ref_links: [{ url: 'ftp://x.co', note: '' }] } }))).status, 400);
  assertEquals(fresh.db.drafts.length, 0);
  assertEquals((await save(s.deps)(post({ ...base, resumeToken, answers: { a: 3, ref_links: Array(10).fill(ok) } }))).status, 200);
});

Deno.test('the save-for-later email lists the answers so far', async () => {
  const s = setup();
  const res = await save(s.deps)(post({ ...base, answers: { purpose: 'Track my plants' }, email: 'a@b.co' }));
  assertEquals(res.status, 200);
  const mail = s.calls.filter((c) => c.url.includes('resend'));
  assertEquals(mail.length, 1);
  const b = JSON.parse(mail[0].body!);
  assert(b.text.includes("Here's what you've told us so far"));
  assert(b.text.includes('Track my plants'));
});

Deno.test('the save-for-later email uses the summary cards when the client has them', async () => {
  const s = setup();
  const summary = { cards: [{ key: 'purpose', title: 'What it is for', text: 'A plant tracker', flagged: false, note: '' }] };
  await save(s.deps)(post({ ...base, answers: { purpose: 'raw words' }, summary, email: 'a@b.co' }));
  const b = JSON.parse(s.calls.filter((c) => c.url.includes('resend'))[0].body!);
  assert(b.text.includes('A plant tracker'));
  assert(!b.text.includes('raw words'));
});
