import { assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb } from '../_shared/db.ts';
import { hashToken } from '../_shared/tokens.ts';
import { makeHandler as resume } from './index.ts';

const T0 = new Date('2026-12-06T10:00:00Z');
function setup() {
  const db = createFakeDb(() => T0);
  const f = (() => Promise.reject(new Error('no network expected'))) as unknown as typeof fetch;
  return { db, deps: { db, fetch: f, now: () => T0, env: () => undefined } };
}
const post = (body: unknown) =>
  new Request('https://x/fn', { method: 'POST', headers: { 'cf-connecting-ip': '1.1.1.1', origin: 'https://ninthwindow.app' }, body: JSON.stringify(body) });

// The wire contract apps/client/src/api.ts resumeDraft reads (api.test.ts stubs this exact shape).
Deno.test('answers the draft with its uploads as stored by claim_upload_slots: [{ path }]', async () => {
  const s = setup();
  await s.db.insertDraft({ resume_hash: await hashToken('tok'), email: null, answers: { purpose: 'x' }, uploads: [], summary: null,
    plan: 'starter', source: null, expires_at: '2026-12-13T10:00:00.000Z' });
  const id = s.db.drafts[0].id;
  await s.db.claimUploadSlots(id, 2);
  const res = await resume(s.deps)(post({ resumeToken: 'tok' }));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), {
    answers: { purpose: 'x' }, uploads: [{ path: `drafts/${id}/0.jpg` }, { path: `drafts/${id}/1.jpg` }], summary: null,
    plan: 'starter', expiresAt: '2026-12-13T10:00:00.000Z',
  });
});

Deno.test('unknown token 404, expired draft 410, bad body 400', async () => {
  const s = setup();
  await s.db.insertDraft({ resume_hash: await hashToken('old'), email: null, answers: {}, uploads: [], summary: null, plan: null,
    source: null, expires_at: '2026-12-06T09:00:00.000Z' });
  assertEquals((await resume(s.deps)(post({ resumeToken: 'nope' }))).status, 404);
  assertEquals((await resume(s.deps)(post({ resumeToken: 'old' }))).status, 410);
  assertEquals((await resume(s.deps)(post({}))).status, 400);
});
