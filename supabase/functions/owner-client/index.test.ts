import { assert, assertEquals } from 'jsr:@std/assert@1';
import { captureLogs, ownerReq, seedOrder, setupOwner } from '../_shared/orderTestKit.ts';
import { makeHandler } from './index.ts';

type S = ReturnType<typeof setupOwner>;
const call = async (s: S, body: unknown) => {
  const res = await makeHandler(s.deps)(ownerReq(body));
  return { status: res.status, body: await res.json() };
};
const seedDraft = (s: S, over: Record<string, unknown> = {}) => {
  const id = crypto.randomUUID();
  s.db.drafts.push({
    id, resume_hash: 'secret-hash', email: 'Ann@Example.com', answers: { purpose: 'more plants' }, uploads: [{ path: `drafts/${id}/0.jpg` }],
    summary: null, rewrite_rounds: 0, plan: null, source: null, created_at: '2026-12-02T10:00:00.000Z', expires_at: '2026-12-09T10:00:00.000Z', ...over,
  });
  s.db.objects.add(`drafts/${id}/0.jpg`);
  return id;
};
/** A finished order with a photo, a brief, a round with a photo note, and a robot summary. */
async function seedFull(s: S, over: Record<string, unknown> = {}) {
  const o = await seedOrder(s.db, { stage: 'complete', payment_state: 'captured', phone: '+12125550100', sms_consent_at: '2026-12-01T00:00:00Z',
    answers: { purpose: 'a plant app', ref_links: [{ url: 'https://example.com/a', note: 'like this' }] }, build_plan: 'Build it', ...over });
  o.uploads = [{ path: `orders/${o.id}/0.jpg` }];
  s.db.objects.add(`orders/${o.id}/0.jpg`);
  s.db.briefs.push({ id: 1, order_id: o.id, version: 1, markdown: '# Plants', pdf_path: `${o.id}/v1.pdf`, counted: false, created_at: '2026-12-03T00:00:00Z' });
  s.db.briefObjects.set(`${o.id}/v1.pdf`, new Uint8Array([1]));
  s.db.rounds.push({ id: 1, order_id: o.id, number: 1, status: 'delivered', sent_at: '2026-12-04T00:00:00Z', due_at: null, delivered_at: null, counted: true, raw_words: 'make it green' });
  s.db.notes.push({ id: 1, round_id: 1, order_id: o.id, position: 1, text: 'Make it green', kind: 'change', tag: null, flagged: true, flag_reason: 'why',
    ruling: 'let_through', ruling_reason: 'owner words', photo_path: `${o.id}/n.jpg` });
  s.db.notePhotos.add(`${o.id}/n.jpg`);
  return o;
}

Deno.test('owner-client: only the owner', async () => {
  for (const [user, status] of [[null, 401], ['someone-else', 403]] as const) {
    const s = setupOwner({ user });
    const o = await seedFull(s);
    for (const b of [{ search: 'ann' }, { export: { orders: [o.id] } }, { erase: { orderId: o.id, confirm: 1001 } }]) assertEquals((await call(s, b)).status, status);
    assertEquals(o.first_name, 'Ann');
  }
});

Deno.test('search: one person with their orders and unpaid answers; canErase only when finished or closed and no money moves', async () => {
  const s = setupOwner();
  const done = await seedFull(s);
  const open = await seedOrder(s.db, { number: 1002, created_at: '2026-12-05T10:00:00.000Z' });
  const releasing = await seedOrder(s.db, { number: 1003, stage: 'declined', payment_state: 'releasing', client_email: 'bo@example.com', first_name: 'Bo' });
  const d = seedDraft(s);
  const r = await call(s, { search: '#1001' });
  assertEquals(r.status, 200);
  assertEquals(r.body.clients.length, 1);
  const c = r.body.clients[0];
  assertEquals([c.firstName, c.email.toLowerCase(), c.phone], ['Ann', 'ann@example.com', '+12125550100']);
  assertEquals(Object.fromEntries(c.orders.map((o: { id: string; canErase: boolean }) => [o.id, o.canErase])), { [done.id]: true, [open.id]: false });
  assertEquals(c.drafts.map((x: { id: string }) => x.id), [d]);
  assertEquals((await call(s, { search: 'bo@' })).body.clients[0].orders.map((o: { id: string; canErase: boolean }) => [o.id, o.canErase]), [[releasing.id, false]]);
  assertEquals((await call(s, { search: 'nobody' })).body, { clients: [] });
  assertEquals((await call(s, { search: 'a' })).body, { clients: [] });
});

Deno.test('search: the words searched for are never logged', async () => {
  const s = setupOwner();
  await seedFull(s);
  assert(!(await captureLogs(async () => void await call(s, { search: 'ann@example.com' }))).includes('ann'));
});

Deno.test('export: all of it, with links to the files; never a token, a Stripe id, a hash or the owner\'s own notes', async () => {
  const s = setupOwner();
  const o = await seedFull(s);
  const d = seedDraft(s);
  const r = await call(s, { export: { orders: [o.id], drafts: [d] } });
  assertEquals(r.status, 200);
  const x = r.body.orders[0];
  assertEquals([x.number, x.firstName, x.email, x.phone, x.answers.purpose, x.buildPlan, x.missing], [1001, 'Ann', 'ann@example.com', '+12125550100', 'a plant app', 'Build it', 0]);
  assertEquals(x.links, [{ url: 'https://example.com/a', note: 'like this' }]);
  assertEquals(x.photos.length, 1);
  assertEquals([x.briefs[0].markdown, x.briefs[0].pdfUrl.startsWith('https://')], ['# Plants', true]);
  assertEquals([x.rounds[0].rawWords, x.rounds[0].notes[0].text, !!x.rounds[0].notes[0].photoUrl], ['make it green', 'Make it green', true]);
  assertEquals([r.body.drafts[0].answers.purpose, r.body.drafts[0].photos.length], ['more plants', 1]);
  const text = JSON.stringify(r.body);
  for (const secret of ['cus_1', 'pm_1', 'pi_fee_1', 'cs_1', 'secret-hash', o.token_hash!, 'owner words', 'answersHash']) assert(!text.includes(secret), secret);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'client_exported').map((e) => e.order_id), [o.id]);
});

Deno.test('export: a file that cannot be linked is counted, never silently left out; an unknown id is 404', async () => {
  const s = setupOwner();
  const o = await seedFull(s);
  s.db.createBriefUrl = () => Promise.reject(new Error('storage_error'));
  const r = await call(s, { export: { orders: [o.id] } });
  assertEquals([r.body.orders[0].missing, r.body.orders[0].briefs[0].pdfUrl], [1, null]);
  assertEquals((await call(s, { export: { orders: [o.id, crypto.randomUUID()] } })).status, 404);
});

Deno.test('correct: every order given; a new phone drops the text consent; bad details change nothing', async () => {
  const s = setupOwner();
  const o = await seedFull(s);
  const two = await seedOrder(s.db, { number: 1002 });
  const orders = [o.id, two.id];
  const good = { orders, firstName: ' Anna ', email: ' anna@example.com ', phone: '(212) 555-0123' };
  for (const [over, error] of [[{ firstName: ' ' }, 'bad_name'], [{ firstName: 'x'.repeat(61) }, 'bad_name'], [{ email: 'nope' }, 'bad_email'], [{ phone: '12' }, 'bad_phone']] as const) {
    assertEquals(await call(s, { correct: { ...good, ...over } }), { status: 400, body: { error } });
  }
  assertEquals([o.first_name, o.sms_consent_at], ['Ann', '2026-12-01T00:00:00Z']);
  assertEquals(await call(s, { correct: good }), { status: 200, body: { corrected: 2 } });
  assertEquals([o.first_name, o.client_email, o.phone, o.sms_consent_at], ['Anna', 'anna@example.com', '+12125550123', null]);
  assertEquals(two.client_email, 'anna@example.com');
  await call(s, { correct: { ...good, phone: '' } });
  assertEquals(o.phone, null);
  assertEquals((await call(s, { correct: { ...good, orders: [crypto.randomUUID()] } })).status, 404);
});

Deno.test('erase: the files, the words and the contact details go; the payment record stays', async () => {
  const s = setupOwner();
  const o = await seedFull(s);
  assertEquals(await call(s, { erase: { orderId: o.id, confirm: '1002' } }), { status: 400, body: { error: 'confirm' } });
  assertEquals(s.db.objects.size, 1);
  assertEquals(await call(s, { erase: { orderId: o.id, confirm: ' #1001 ' } }), { status: 200, body: { erased: true } });
  assertEquals([s.db.objects.size, s.db.briefObjects.size, s.db.notePhotos.size, s.db.briefs.length, s.db.notes.length], [0, 0, 0, 0, 0]);
  assertEquals([o.first_name, o.client_email, o.phone, o.answers, o.build_plan], [null, null, null, null, null]);
  assertEquals([o.number, o.stage, o.payment_state, o.fee_cents, o.stripe_customer], [1001, 'complete', 'captured', 1500, 'cus_1']);
  assertEquals(s.db.orderEvents.map((e) => e.kind), ['client_data_deleted', 'client_erased']);
  assertEquals((await call(s, { search: '1001' })).body.clients[0].orders[0].erased, true);
  assertEquals((await call(s, { search: 'ann@' })).body.clients, []);
});

Deno.test('erase: an open order, a moving hold or a running build is refused before any file goes', async () => {
  for (const [over, error] of [[{ stage: 'brief', payment_state: 'held' }, 'open'], [{ stage: 'declined', payment_state: 'releasing' }, 'open'], [{}, 'busy']] as const) {
    const s = setupOwner();
    const o = await seedFull(s, over);
    if (error === 'busy') {
      s.db.builds.push({ id: 1, order_id: o.id, kind: 'handover', from_stage: 'delivered', started_by: 'owner', status: 'running', run_id: null, note: null,
        preview_url: null, commit_sha: null, summary: null, started_at: '', finished_at: null, round_ids: [], purpose: null, draft_id: null });
    }
    assertEquals(await call(s, { erase: { orderId: o.id, confirm: 1001 } }), { status: 409, body: { error } });
    assertEquals([s.db.objects.size, s.db.briefObjects.size, o.first_name], [1, 1, 'Ann']);
  }
});

Deno.test('erase: a storage failure keeps the rows, to try again', async () => {
  const s = setupOwner();
  const o = await seedFull(s);
  s.db.removeOrderObjects = () => Promise.reject(new Error('storage_error'));
  assertEquals(await call(s, { erase: { orderId: o.id, confirm: 1001 } }), { status: 502, body: { error: 'storage_failed' } });
  assertEquals([o.first_name, s.db.orderEvents.length], ['Ann', 0]);
});

Deno.test('eraseDraft: the photos and the answers of someone who never paid', async () => {
  const s = setupOwner();
  const d = seedDraft(s);
  assertEquals(await call(s, { eraseDraft: { draftId: d } }), { status: 200, body: { erased: true } });
  assertEquals([s.db.drafts.length, s.db.objects.size], [0, 0]);
  assertEquals((await call(s, { eraseDraft: { draftId: d } })).status, 404);
});

Deno.test('owner-client: bad bodies are 400', async () => {
  const s = setupOwner();
  const id = crypto.randomUUID();
  for (const b of [{}, { nope: 1 }, { search: 5 }, { search: 'x'.repeat(255) }, { search: 'ann', export: {} }, { export: {} }, { export: { orders: ['x'] } },
    { export: { orders: Array(21).fill(id) } }, { correct: { orders: [id], firstName: 'A' } }, { correct: { orders: [], firstName: 'A', email: 'a@b.co', phone: '' } },
    { erase: { orderId: 'x', confirm: 1 } }, { eraseDraft: {} }]) assertEquals((await call(s, b)).status, 400, JSON.stringify(b).slice(0, 80));
});
