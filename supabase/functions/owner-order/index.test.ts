import { assert, assertEquals } from 'jsr:@std/assert@1';
import { captureLogs, OWNER_ID, ownerReq, post, seedOrder, setupOrder, setupOwner, TOKEN } from '../_shared/orderTestKit.ts';
import { orderLink } from '../_shared/orders.ts';
import { orderToken } from '../_shared/orderToken.ts';
import { quoteLines } from '../_shared/quote.ts';
import { makeHandler as view } from '../order-view/index.ts';
import { makeHandler } from './index.ts';
import { makeHandler as studioReport } from '../studio-report/index.ts';

const call = (s: ReturnType<typeof setupOwner>, body: unknown) => makeHandler(s.deps)(ownerReq(body));

Deno.test('owner-order: 401 without a session, 403 for another account, for the list and for one order', async () => {
  for (const [user, status] of [[null, 401], ['someone-else', 403]] as const) {
    const s = setupOwner({ user });
    const o = await seedOrder(s.db);
    assertEquals((await call(s, { orderId: o.id, reveal: true })).status, status);
    assertEquals((await call(s, { list: true })).status, status);
    assertEquals(s.db.orderEvents.length, 0, 'no contact_revealed for a stranger');
  }
});

Deno.test('owner-order: without reveal there is no contact key at all, and no event', async () => {
  const s = setupOwner();
  const o = await seedOrder(s.db, { phone: '+15551234567' });
  for (const body of [{ orderId: o.id }, { orderId: o.id, reveal: false }]) {
    const res = await call(s, body);
    assertEquals(res.status, 200);
    const parsed = JSON.parse(await res.text());
    assertEquals('contact' in parsed, false);
    assert(!JSON.stringify(parsed).includes('ann@example.com') && !JSON.stringify(parsed).includes('5551234567'));
  }
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'contact_revealed').length, 0);
});

Deno.test('owner-order: reveal returns the contact and writes contact_revealed, which shows in the timeline', async () => {
  const s = setupOwner();
  const o = await seedOrder(s.db, { phone: '+15551234567' });
  const body = await (await call(s, { orderId: o.id, reveal: true })).json();
  assertEquals(body.contact, { email: 'ann@example.com', phone: '+15551234567' });
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'contact_revealed' && e.order_id === o.id).length, 1);
  assertEquals(body.timeline.map((t: { kind: string }) => t.kind), ['contact_revealed']);
  const without = await seedOrder(s.db, { number: 2, phone: null });
  assertEquals((await (await call(s, { orderId: without.id, reveal: true })).json()).contact, { email: 'ann@example.com', phone: null });
});

Deno.test('owner-order: the order, summary, refs, briefs with PDF links, and a timeline in plain words (unknown kinds hidden)', async () => {
  const s = setupOwner();
  s.db.ownerSettings.briefHours = 72; // the dates below were written for a 72-hour promise
  const o = await seedOrder(s.db, {
    brief_version: 2, brief_changes: 1, brief_path: 'x/v2.pdf', answers: { ref_links: [{ url: 'https://example.com/a', note: 'like this' }, { url: 'ftp://bad' }] },
  });
  s.db.briefs.push(
    { id: 1, order_id: o.id, version: 1, markdown: '# One', pdf_path: 'x/v1.pdf', counted: false, created_at: '2026-12-05T10:00:00Z' },
    { id: 2, order_id: o.id, version: 2, markdown: null, pdf_path: 'x/v2.pdf', counted: true, created_at: '2026-12-05T12:00:00Z' },
  );
  s.db.orderEvents.push(
    { order_id: o.id, kind: 'order_created', detail: {}, at: '2026-12-04T10:00:00Z' },
    { order_id: o.id, kind: 'email_order_received', detail: {}, at: '2026-12-04T10:01:00Z' },
    { order_id: o.id, kind: 'brief_sent', detail: { version: 1 }, at: '2026-12-05T10:00:00Z' },
    { order_id: o.id, kind: 'brief_updated', detail: { changes: 1, extra: false }, at: '2026-12-05T12:00:00Z' },
    { order_id: 'other', kind: 'approved', detail: {}, at: '2026-12-05T12:00:00Z' },
  );
  const body = await (await call(s, { orderId: o.id })).json();
  assertEquals(body.order, {
    id: o.id, number: 1001, firstName: 'Ann', plan: 'two_weeks', stage: 'brief', paymentState: 'held', feeCents: 1500, holdCents: 8400,
    holdExpiresAt: '2026-12-10T10:00:00.000Z', createdAt: '2026-12-06T10:00:00.000Z', dueAt: '2026-12-09T10:00:00.000Z',
    briefVersion: 2, briefChanges: 1, secondChanceUntil: null, hasFeeIntent: true,
  });
  // the second chance's window, once open (0018)
  o.second_chance_until = '2026-12-09T10:00:00.000Z';
  assertEquals((await (await call(s, { orderId: o.id })).json()).order.secondChanceUntil, '2026-12-09T10:00:00.000Z');
  assertEquals(body.summary[0].key, 'purpose');
  assertEquals(body.refLinks, [{ url: 'https://example.com/a', note: 'like this' }]);
  assertEquals(body.briefs, [
    { version: 1, markdown: '# One', pdfUrl: 'https://signed.test/briefs/x/v1.pdf?expiresIn=600', counted: false, createdAt: '2026-12-05T10:00:00Z', draftId: null, example: false },
    { version: 2, markdown: null, pdfUrl: 'https://signed.test/briefs/x/v2.pdf?expiresIn=600', counted: true, createdAt: '2026-12-05T12:00:00Z', draftId: null, example: false },
  ]);
  assertEquals(body.timeline, [
    { kind: 'order_created', at: '2026-12-04T10:00:00Z', text: 'Order placed' },
    { kind: 'brief_sent', at: '2026-12-05T10:00:00Z', text: 'Brief sent' },
    { kind: 'brief_updated', at: '2026-12-05T12:00:00Z', text: 'Brief changed (1 of 3)' },
  ]);
});

Deno.test('owner-order: photo URLs are signed (5 minutes) for paths under orders/<id>/ only', async () => {
  const s = setupOwner();
  const o = await seedOrder(s.db);
  o.uploads = [
    { path: `orders/${o.id}/0.jpg` }, { path: `orders/${o.id}/1.jpg` }, { path: 'orders/other-order/0.jpg' },
    { path: `drafts/${o.id}/0.jpg` }, { path: `orders/${o.id}/../other/0.jpg` }, { path: `orders/${o.id}` }, { nope: 1 }, 'x',
  ];
  const body = await (await call(s, { orderId: o.id })).json();
  assertEquals(body.photos, [
    { url: `https://signed.test/uploads/orders/${o.id}/0.jpg?expiresIn=300` }, { url: `https://signed.test/uploads/orders/${o.id}/1.jpg?expiresIn=300` },
  ]);
});

Deno.test('owner-order: the list is newest first, filterable by stage, with the next deadline, at most 200', async () => {
  const s = setupOwner();
  s.db.ownerSettings.briefHours = 72; // the dates below were written for a 72-hour promise
  await seedOrder(s.db, { number: 1, stage: 'submitted', created_at: '2026-12-01T10:00:00Z' });
  await seedOrder(s.db, { number: 2, stage: 'brief', created_at: '2026-12-03T10:00:00Z' });
  await seedOrder(s.db, { number: 3, stage: 'approved', payment_state: 'captured', created_at: '2026-12-02T10:00:00Z' });
  const all = (await (await call(s, { list: true })).json()).orders;
  assertEquals(all.map((o: { number: number }) => o.number), [2, 3, 1]);
  assertEquals(all[0], {
    id: all[0].id, number: 2, firstName: 'Ann', plan: 'two_weeks', stage: 'brief', paymentState: 'held',
    nextDeadline: { kind: 'hold_ends', at: '2026-12-10T10:00:00.000Z' },
  });
  assertEquals(all[1].nextDeadline, null);
  assertEquals(all[2].nextDeadline, { kind: 'brief_due', at: '2026-12-04T10:00:00.000Z' });
  assertEquals((await (await call(s, { list: true, stage: 'approved' })).json()).orders.map((o: { number: number }) => o.number), [3]);
  for (let i = 0; i < 205; i++) await seedOrder(s.db, { number: 100 + i, stage: 'declined', payment_state: 'released' });
  assertEquals((await (await call(s, { list: true })).json()).orders.length, 200);
});

Deno.test('owner-order: 404 for an unknown order, 400 for bad bodies', async () => {
  const s = setupOwner();
  assertEquals((await call(s, { orderId: crypto.randomUUID(), reveal: true })).status, 404);
  assertEquals(s.db.orderEvents.length, 0);
  for (const body of [{}, { orderId: 'x' }, { orderId: 5 }, { list: false }, { list: true, stage: 'nope' }, { list: true, orderId: crypto.randomUUID() },
    { orderId: crypto.randomUUID(), reveal: 'yes' }]) {
    assertEquals((await call(s, body)).status, 400, JSON.stringify(body));
  }
});

Deno.test('owner-order: the answer carries the latest build, the plan, the app slug, the dates and the auto-build hours', async () => {
  const s = setupOwner();
  const o = await seedOrder(s.db, { stage: 'approved', build_plan: 'Make it blue', app_slug: 'nw-abcdefghij', approved_at: '2026-12-07T10:00:00.000Z',
    build_due_at: '2026-12-09T10:00:00.000Z' });
  let body = await (await call(s, { orderId: o.id })).json();
  assertEquals([body.build, body.buildPlan, body.appSlug, body.buildDueAt, body.approvedAt, body.autoBuildHours],
    [null, 'Make it blue', 'nw-abcdefghij', '2026-12-09T10:00:00.000Z', '2026-12-07T10:00:00.000Z', 3]);
  await s.db.startBuild(o.id, 'build', 'owner', null);
  await s.db.finishBuild(1, { ok: false, previewUrl: null, commit: null, summary: 'boom' });
  await s.db.startBuild(o.id, 'build', 'auto', null);
  body = await (await call(s, { orderId: o.id })).json();
  assertEquals(body.build, { id: 2, status: 'starting', kind: 'build', startedBy: 'auto', previewUrl: null, startedAt: '2026-12-06T10:00:00.000Z', finishedAt: null, summary: null });
  const bare = await seedOrder(s.db, { number: 2 });
  body = await (await call(s, { orderId: bare.id })).json();
  assertEquals([body.build, body.buildPlan, body.appSlug], [null, null, null]);
});

Deno.test('owner-order: previewUrl is the last good preview, kept when the latest build failed', async () => {
  const s = setupOwner();
  const o = await seedOrder(s.db, { stage: 'approved', build_plan: 'Plan' });
  let body = await (await call(s, { orderId: o.id })).json();
  assertEquals(body.previewUrl, null);
  await s.db.startBuild(o.id, 'build', 'owner', null);
  await s.db.finishBuild(1, { ok: true, previewUrl: 'https://p.example.test/a', commit: 'abc', summary: 'ok' });
  await s.db.startBuild(o.id, 'build', 'owner', 'again');
  await s.db.finishBuild(2, { ok: false, previewUrl: null, commit: null, summary: 'failed in job: verify' });
  body = await (await call(s, { orderId: o.id })).json();
  assertEquals(body.build.status, 'failed');
  assertEquals(body.build.previewUrl, null);
  assertEquals(body.previewUrl, 'https://p.example.test/a');
});

Deno.test('owner-order: rounds with their notes, rulings, photos and raw words; rounds left, keys, test and the plan dates', async () => {
  const s = setupOwner();
  const o = await seedOrder(s.db, {
    stage: 'delivered', payment_state: 'captured', app_slug: 'nw-abcdefghij', delivered_at: '2026-12-05T10:00:00.000Z',
    plan_ends_at: '2026-12-19T10:00:00.000Z', rounds_max: 14, paused_at: '2026-12-06T09:00:00.000Z', test: true,
  });
  s.db.rounds.push({
    id: 4, order_id: o.id, number: 1, status: 'queued', sent_at: '2026-12-06T09:00:00.000Z', due_at: '2026-12-07T09:00:00.000Z',
    delivered_at: null, counted: true, raw_words: 'make it blue and add a map',
  });
  const note = { round_id: 4, order_id: o.id, kind: 'change' as const, tag: 'style' as const, ruling_reason: null };
  s.db.notes.push(
    { ...note, id: 1, position: 1, text: 'Make it blue', flagged: false, flag_reason: null, ruling: null, photo_path: `${o.id}/a.jpg` },
    { ...note, id: 2, position: 2, text: 'Add a map', tag: 'feature', flagged: true, flag_reason: 'A new feature', ruling: 'struck', ruling_reason: 'Not in the brief', photo_path: 'other/b.jpg' },
  );
  s.db.notesKeys.push(
    { id: 1, order_id: o.id, key_hash: 'a', created_at: 'x', last_used_at: null, revoked_at: null, last_check: null },
    { id: 2, order_id: o.id, key_hash: 'b', created_at: 'x', last_used_at: null, revoked_at: 'y', last_check: null },
  );
  const body = await (await call(s, { orderId: o.id })).json();
  assertEquals(body.rounds, [{
    id: 4, number: 1, status: 'queued', sentAt: '2026-12-06T09:00:00.000Z', dueAt: '2026-12-07T09:00:00.000Z', deliveredAt: null,
    rawWords: 'make it blue and add a map',
    notes: [
      { id: 1, text: 'Make it blue', kind: 'change', tag: 'style', flagged: false, reason: null, ruling: null, rulingReason: null,
        photoUrl: `https://signed.test/note-photos/${o.id}/a.jpg?expiresIn=300` },
      { id: 2, text: 'Add a map', kind: 'change', tag: 'feature', flagged: true, reason: 'A new feature', ruling: 'struck', rulingReason: 'Not in the brief', photoUrl: null },
    ],
  }]);
  assertEquals(body.roundsLeft, { left: 13, perDay: false, open: true, reason: null });
  assertEquals([body.keysActive, body.test, body.planEndsAt, body.pausedAt, body.closingAt, body.handover],
    [1, true, '2026-12-19T10:00:00.000Z', '2026-12-06T09:00:00.000Z', null, null]);
  const early = await (await call(s, { orderId: (await seedOrder(s.db, { number: 2 })).id })).json();
  assertEquals([early.rounds, early.keysActive, early.test, early.handover, early.roundsLeft.open], [[], 0, false, null, false]);
});

Deno.test('owner-order: hasFeeIntent tells whether the brief fee has its own payment; delivered list rows carry the open round', async () => {
  const s = setupOwner();
  const withFee = await seedOrder(s.db, { number: 1 });
  const noFee = await seedOrder(s.db, { number: 2, fee_intent: null });
  assertEquals((await (await call(s, { orderId: withFee.id })).json()).order.hasFeeIntent, true);
  assertEquals((await (await call(s, { orderId: noFee.id })).json()).order.hasFeeIntent, false);
  const d = await seedOrder(s.db, { number: 3, stage: 'delivered', payment_state: 'captured' });
  const plain = await seedOrder(s.db, { number: 4, stage: 'delivered', payment_state: 'captured' });
  const push = (id: number, order: string, number: number, status: 'queued' | 'building' | 'testing' | 'delivered') =>
    s.db.rounds.push({ id, order_id: order, number, status, sent_at: 'x', due_at: null, delivered_at: null, counted: true, raw_words: null });
  push(1, d.id, 1, 'delivered');
  push(2, d.id, 2, 'queued');
  push(3, d.id, 3, 'testing');
  push(4, plain.id, 1, 'delivered');
  const rows = (await (await call(s, { list: true })).json()).orders as { number: number; round?: unknown }[];
  assertEquals(rows.find((o) => o.number === 3)!.round, { number: 3, status: 'testing' });
  assertEquals('round' in rows.find((o) => o.number === 4)!, false);
  assertEquals('round' in rows.find((o) => o.number === 1)!, false);
  assertEquals(rows.map((o) => 'closing' in o), [false, false, false, false]);
  d.closing_at = '2026-12-05T10:00:00.000Z';
  const after = (await (await call(s, { list: true })).json()).orders as { number: number; closing?: boolean }[];
  assertEquals(after.map((o) => [o.number, o.closing]).filter(([, c]) => c), [[3, true]]);
});

Deno.test('owner-order: handover is null until ready; then readyAt, the auto-send time, the zip and the final address', async () => {
  const s = setupOwner();
  const o = await seedOrder(s.db, {
    stage: 'delivered', payment_state: 'captured', build_plan: 'p', app_slug: 'nw-abcdefghij', delivered_at: '2026-12-01T10:00:00.000Z', rounds_max: 3,
  });
  assertEquals((await (await call(s, { orderId: o.id })).json()).handover, null);
  // the zip's contents: the first build (ok, id 1) and delivered round 1 (its last ok round build, id 3; id 2 was a failed try)
  const build = (id: number, kind: 'build' | 'round', status: 'ok' | 'failed', round_ids: number[]) => ({
    id, order_id: o.id, kind, from_stage: 'delivered', started_by: 'owner' as const, status, run_id: null, note: null, preview_url: null,
    commit_sha: null, summary: null, started_at: '2026-12-01T09:00:00.000Z', finished_at: null, round_ids, purpose: null, draft_id: null,
  });
  s.db.builds.push(build(1, 'build', 'ok', []), build(2, 'round', 'failed', [7]), build(3, 'round', 'ok', [7]));
  s.db.rounds.push(
    { id: 7, order_id: o.id, number: 1, status: 'delivered', sent_at: 'x', due_at: null, delivered_at: '2026-12-03T10:00:00.000Z', counted: true, raw_words: null },
    { id: 8, order_id: o.id, number: 2, status: 'delivered', sent_at: 'x', due_at: null, delivered_at: '2026-12-04T10:00:00.000Z', counted: true, raw_words: null },
  );
  s.db.builds.push(build(4, 'round', 'ok', [8]));
  await s.db.closeJob(o.id, 'owner');
  await s.db.startBuild(o.id, 'handover', 'owner', null);
  await s.db.finishBuild(5, { ok: true, previewUrl: 'https://handover.nw-abcdefghij.pages.dev', commit: 'a'.repeat(40), summary: null });
  s.db.settings.handover_auto_hours = 8;
  let body = await (await call(s, { orderId: o.id })).json();
  assertEquals(body.handover, {
    readyAt: '2026-12-06T10:00:00.000Z', autoSendAt: '2026-12-06T18:00:00.000Z', sentAt: null, zipPath: 'nw-abcdefghij/handover-b5.zip',
    finalUrl: 'https://handover.nw-abcdefghij.pages.dev',
    versions: [
      { tag: 'nw-abcdefghij-b1', kind: 'first', round: null, deliveredAt: '2026-12-01T10:00:00.000Z' },
      { tag: 'nw-abcdefghij-b3', kind: 'round', round: 1, deliveredAt: '2026-12-03T10:00:00.000Z' },
      { tag: 'nw-abcdefghij-b4', kind: 'round', round: 2, deliveredAt: '2026-12-04T10:00:00.000Z' },
    ],
  });
  assertEquals(body.closingAt, '2026-12-06T10:00:00.000Z');
  o.handover_sent_at = '2026-12-06T12:00:00.000Z';
  body = await (await call(s, { orderId: o.id })).json();
  assertEquals([body.handover.autoSendAt, body.handover.sentAt], [null, '2026-12-06T12:00:00.000Z']);
});

// ---------- Task 16: Cancel and refund; Delete test order ----------

interface Refunded { intent: string; amount: string | null; key: string | null }
/** One of Stripe's refunds on an intent: made through the API (a successful POST) or by hand in the dashboard. */
interface StripeRefund { payment_intent: string; amount: number; status: string }
/** Answers a POST /v1/refunds; `ok(status?)` records the refund in Stripe's list and answers it. */
type RefundReply = (intent: string, amount: number, ok: (status?: string) => Response) => Response;
/** The owner kit with a fake Stripe (POST and GET /v1/refunds, with Stripe's own list of refunds), GitHub (dispatches) and Resend. */
function money(opts: { refund?: RefundReply; github?: number } = {}) {
  const refunds: Refunded[] = [];
  const ledger: StripeRefund[] = [];
  const lists: string[] = [];
  let listFails = false;
  const dispatches: string[] = [];
  const mail: { to: string; subject: string; text: string }[] = [];
  let refund: RefundReply = opts.refund ?? ((_i, _a, ok) => ok());
  let github = opts.github ?? 204;
  const byHand = (intent: string, amount: number, status = 'succeeded') => ledger.push({ payment_intent: intent, amount, status });
  const s = setupOwner({
    env: { STUDIO_REPO: 'acme/studio', STUDIO_GITHUB_TOKEN: 'ghp_x', RESEND_API_KEY: 're_k', EMAIL_FROM: 'NinthWindow <hi@ninthwindow.app>' },
    other: (url, init) => {
      if (url === 'https://api.stripe.com/v1/refunds') {
        const p = new URLSearchParams(String(init?.body));
        const intent = p.get('payment_intent') ?? '';
        const amount = Number(p.get('amount') ?? 0);
        refunds.push({ intent, amount: p.get('amount'), key: (init?.headers as Record<string, string>)['idempotency-key'] ?? null });
        return refund(intent, amount, (status = 'succeeded') => {
          byHand(intent, amount, status);
          return Response.json({ id: `re_${ledger.length}`, status, amount });
        });
      }
      if (url.startsWith('https://api.stripe.com/v1/refunds?')) {
        const intent = new URL(url).searchParams.get('payment_intent') ?? '';
        lists.push(intent);
        if (listFails) return Response.json({ error: { type: 'api_error' } }, { status: 500 });
        const data = ledger.filter((r) => r.payment_intent === intent).map((r, i) => ({ id: `re_l${i}`, ...r }));
        return Response.json({ object: 'list', data, has_more: false });
      }
      if (url.startsWith('https://api.github.com/repos/acme/studio/actions/')) {
        dispatches.push(String(init?.body));
        return new Response(null, { status: github });
      }
      if (url === 'https://api.resend.com/emails') {
        const b = JSON.parse(String(init?.body));
        mail.push({ to: b.to, subject: b.subject, text: b.text });
        return Response.json({ id: 'em_1' });
      }
      return undefined;
    },
  });
  return {
    s, refunds, ledger, lists, dispatches, mail, byHand,
    setRefund: (f: RefundReply) => (refund = f), setGithub: (n: number) => (github = n), setListFails: (b: boolean) => (listFails = b),
  };
}
const stripe500 = () => Response.json({ error: { type: 'api_error' } }, { status: 500 });
const stripe400 = (code: string) => Response.json({ error: { type: 'invalid_request_error', code } }, { status: 400 });
const PAID = { stage: 'testing', payment_state: 'captured', app_slug: 'nw-abcdefghij', build_plan: 'p', total_cents: 9900, fee_cents: 1500, hold_cents: 8400 } as const;

Deno.test('cancel_refund: a wrong confirm (not the order number) is 400 confirm and nothing is refunded or changed', async () => {
  const m = money();
  const o = await seedOrder(m.s.db, PAID);
  for (const confirm of ['1002', '', 'yes', 1002, null, undefined, '1001x']) {
    const res = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm, feeToo: false });
    assertEquals([res.status, await res.json()], [400, { error: 'confirm' }], String(confirm));
  }
  assertEquals([o.stage, o.payment_state, m.refunds.length, m.s.db.orderEvents.length], ['testing', 'captured', 0, 0]);
  for (const body of [{ orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: 'yes' }, { orderId: o.id, action: 'cancel_refund', confirm: '1001' },
    { orderId: o.id, action: 'nope', confirm: '1001' }, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: false, reveal: true }]) {
    assertEquals((await call(m.s, body)).status, 400, JSON.stringify(body));
  }
  assertEquals(m.refunds.length, 0);
});

Deno.test('cancel_refund without feeToo refunds the hold (total - fee), declines, emails the client and dispatches the clean-up', async () => {
  const m = money();
  const o = await seedOrder(m.s.db, PAID);
  await m.s.db.startBuild(o.id, 'build', 'owner', null); // the first build, long finished
  await m.s.db.finishBuild(1, { ok: true, previewUrl: 'https://b1.nw-abcdefghij.pages.dev', commit: 'a'.repeat(40), summary: null });
  const res = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: false });
  assertEquals([res.status, await res.json()],
    [200, { stage: 'declined', paymentState: 'refunded', refundedCents: 8400, feeToo: false, cleanup: 'dispatched' }]);
  assertEquals(m.refunds, [{ intent: 'pi_hold_1', amount: '8400', key: `refund:${o.id}:pi_hold_1:1` }]);
  assertEquals(m.lists, ['pi_hold_1'], 'looked first');
  assertEquals([o.stage, o.payment_state], ['declined', 'refunded']);
  assertEquals(m.s.db.orderEvents.filter((e) => e.order_id === o.id).map((e) => e.kind).filter((k) => /refund/.test(k)),
    ['refund_started', 'cancel_refund', 'email_order_refunded']);
  assertEquals(m.mail.length, 1);
  assertEquals([m.mail[0].to, m.mail[0].subject], ['ann@example.com', 'Your NinthWindow order is refunded']);
  assert(m.mail[0].text.includes('refunded $84.00') && m.mail[0].text.includes('The brief fee ($15.00) isn\'t refunded'), m.mail[0].text);
  assertEquals(m.dispatches, [JSON.stringify({ ref: 'main', inputs: { cleanup_id: '1' } })]);
  assertEquals(m.s.db.cleanups.map((c) => [c.slug, c.reason, c.status, c.attempts]), [['nw-abcdefghij', 'refunded', 'running', 1]]);
  // a second tap: nothing to refund again, no second email
  const again = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: false });
  assertEquals([again.status, await again.json()], [409, { error: 'wrong_stage' }]);
  assertEquals([m.refunds.length, m.mail.length], [1, 1]);
});

Deno.test('cancel_refund with feeToo also refunds the fee intent: the total, and the email says so', async () => {
  const m = money();
  const o = await seedOrder(m.s.db, { ...PAID, stage: 'approved', app_slug: null });
  const res = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: 1001, feeToo: true });
  assertEquals([res.status, await res.json()], [200, { stage: 'declined', paymentState: 'refunded', refundedCents: 9900, feeToo: true, cleanup: 'none' }]);
  assertEquals(m.refunds, [
    { intent: 'pi_hold_1', amount: '8400', key: `refund:${o.id}:pi_hold_1:1` },
    { intent: 'pi_fee_1', amount: '1500', key: `refund:${o.id}:pi_fee_1:1` },
  ]);
  assertEquals(m.refunds.reduce((n, r) => n + Number(r.amount), 0), o.total_cents);
  assert(m.mail[0].text.includes('refunded $99.00') && !m.mail[0].text.includes('brief fee'), m.mail[0].text);
  assertEquals(m.s.db.orderEvents.find((e) => e.kind === 'cancel_refund')?.detail, { fee_too: true });
  assertEquals([m.dispatches.length, m.s.db.cleanups.length], [0, 0], 'no app was ever built: nothing to clean up');
});

Deno.test('cancel_refund: a Stripe failure leaves the order refunding with one refund_needed; each retry has its own keys and looks first', async () => {
  const m = money({ refund: (intent, _a, ok) => (intent === 'pi_fee_1' ? stripe500() : ok()) });
  const o = await seedOrder(m.s.db, PAID);
  let res = new Response();
  const logs = await captureLogs(async () => {
    res = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: true });
  });
  assertEquals([res.status, await res.json()], [502, { error: 'refund_failed' }]);
  assert(logs.includes('refund_failed stripe_500') && !logs.includes(o.id) && !logs.includes('pi_'), logs);
  assertEquals([o.stage, o.payment_state, m.mail.length, m.dispatches.length], ['testing', 'refunding', 0, 0]);
  const alerts = () => m.s.db.ownerAlerts.filter((a) => a.kind === 'refund_needed');
  assertEquals(alerts().map((a) => [a.dedupe_key, a.title, a.priority]), [[`refund_needed:${o.id}`, 'Refund needed · #1001 · two_weeks', 2]]);
  // the second try: the hold is already refunded (the lookup sees it), so only the fee is tried, with a new key
  res = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: true });
  assertEquals(res.status, 502);
  assertEquals(alerts().length, 1, 'deduped per order');
  // the order is frozen meanwhile: no build can start
  assertEquals((await m.s.db.startBuild(o.id, 'build', 'owner', null)).outcome, 'busy');
  // the owner refunds the fee by hand in the dashboard; the third try sees it and makes no new refund
  m.byHand('pi_fee_1', 1500);
  m.setRefund(() => {
    throw new Error('no refund expected');
  });
  res = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: true });
  assertEquals([res.status, (await res.json()).refundedCents], [200, 9900]);
  assertEquals(m.refunds.map((r) => [r.intent, r.amount, r.key]), [
    ['pi_hold_1', '8400', `refund:${o.id}:pi_hold_1:1`], ['pi_fee_1', '1500', `refund:${o.id}:pi_fee_1:1`],
    ['pi_fee_1', '1500', `refund:${o.id}:pi_fee_1:2`],
  ]);
  assertEquals(m.ledger.filter((r) => r.status === 'succeeded').reduce((n, r) => n + r.amount, 0), 9900, 'refunded once: the total');
  assertEquals(m.s.db.orderEvents.filter((e) => e.kind === 'refund_retry').length, 2);
  assertEquals([o.stage, o.payment_state, m.mail.length], ['declined', 'refunded', 1]);
  assert(alerts()[0].dismissed_at, 'refund_needed settled once refunded');
});

Deno.test('cancel_refund: a success dismisses only its own refund_needed; a duplicate payment\'s stays open', async () => {
  const m = money();
  const o = await seedOrder(m.s.db, PAID);
  await m.s.db.addOwnerAlert({ orderId: o.id, kind: 'refund_needed', dedupeKey: 'event:5', priority: 2, title: 'Refund needed · #1001 · two_weeks' });
  await m.s.db.addOwnerAlert({ orderId: o.id, kind: 'refund_needed', dedupeKey: `refund_needed:${o.id}`, priority: 2, title: 'Refund needed · #1001 · two_weeks' });
  assertEquals((await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: false })).status, 200);
  assertEquals(m.s.db.ownerAlerts.map((a) => [a.dedupe_key, !!a.dismissed_at]), [['event:5', false], [`refund_needed:${o.id}`, true]]);
});

Deno.test('cancel_refund: refunds only what is missing; pending counts as refunded, failed does not; amount_too_large looks again', async () => {
  // a partial refund by hand: only the rest is refunded
  let m = money();
  let o = await seedOrder(m.s.db, PAID);
  m.byHand('pi_hold_1', 4000);
  m.byHand('pi_hold_1', 900, 'failed');
  let res = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: false });
  assertEquals([res.status, (await res.json()).refundedCents], [200, 8400]);
  assertEquals(m.refunds, [{ intent: 'pi_hold_1', amount: '4400', key: `refund:${o.id}:pi_hold_1:1` }]);
  // a pending refund covers it: nothing new
  m = money();
  o = await seedOrder(m.s.db, PAID);
  m.byHand('pi_hold_1', 8400, 'pending');
  res = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: false });
  assertEquals([res.status, m.refunds.length, o.payment_state], [200, 0, 'refunded']);
  // amount_too_large because a refund landed between the lookup and the create: looked again, done
  m = money({ refund: (intent, amount) => (m.byHand(intent, amount), stripe400('amount_too_large')) });
  o = await seedOrder(m.s.db, PAID);
  res = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: false });
  assertEquals([res.status, m.lists, o.payment_state], [200, ['pi_hold_1', 'pi_hold_1'], 'refunded']);
  // amount_too_large and still short: a failure
  m = money({ refund: () => stripe400('amount_too_large') });
  o = await seedOrder(m.s.db, PAID);
  res = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: false });
  assertEquals([res.status, await res.json(), o.payment_state], [502, { error: 'refund_failed' }, 'refunding']);
  // the lookup fails: nothing is refunded blind
  m = money();
  o = await seedOrder(m.s.db, PAID);
  m.setListFails(true);
  res = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: false });
  assertEquals([res.status, m.refunds.length, o.payment_state], [502, 0, 'refunding']);
  assertEquals(m.s.db.ownerAlerts.map((a) => a.dedupe_key), [`refund_needed:${o.id}`]);
});

Deno.test('cancel_refund: a database failure after Stripe refunded raises refund_needed (502); the retry completes without refunding again', async () => {
  const m = money();
  const o = await seedOrder(m.s.db, PAID);
  const real = m.s.db.completeCancelRefund.bind(m.s.db);
  m.s.db.completeCancelRefund = () => Promise.reject(new Error('db_error'));
  let res = new Response();
  const logs = await captureLogs(async () => {
    res = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: true });
  });
  assertEquals([res.status, await res.json()], [502, { error: 'refund_failed' }]);
  assert(logs.includes('refund_complete_failed') && !logs.includes(o.id), logs);
  assertEquals([o.stage, o.payment_state, m.mail.length, m.refunds.length], ['testing', 'refunding', 0, 2]);
  assertEquals(m.s.db.ownerAlerts.map((a) => [a.dedupe_key, !!a.dismissed_at]), [[`refund_needed:${o.id}`, false]]);
  m.s.db.completeCancelRefund = real;
  res = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: true });
  assertEquals([res.status, (await res.json()).refundedCents], [200, 9900]);
  assertEquals([o.stage, o.payment_state, m.mail.length, m.refunds.length], ['declined', 'refunded', 1, 2]);
  assertEquals(m.s.db.ownerAlerts.map((a) => [a.dedupe_key, !!a.dismissed_at]), [[`refund_needed:${o.id}`, true]]);
});

Deno.test('cancel_refund and delete_test: 401 without a session, 403 for another account; nothing changes', async () => {
  for (const [user, status] of [[null, 401], ['someone-else', 403]] as const) {
    const s = setupOwner({ user });
    const o = await seedOrder(s.db, { ...PAID, test: true });
    for (const body of [{ orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: true }, { orderId: o.id, action: 'delete_test', confirm: '1001' }]) {
      assertEquals((await call(s, body)).status, status, `${body.action} ${status}`);
    }
    assertEquals([s.db.orders.length, o.stage, o.payment_state, s.db.orderEvents.length], [1, 'testing', 'captured', 0]);
  }
});

Deno.test('cancel_refund: charge_already_refunded (refunded by hand, or by an earlier try) counts as refunded', async () => {
  const m = money({ refund: () => Response.json({ error: { type: 'invalid_request_error', code: 'charge_already_refunded' } }, { status: 400 }) });
  const o = await seedOrder(m.s.db, PAID);
  const res = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: true });
  assertEquals(res.status, 200);
  assertEquals([o.stage, o.payment_state, m.s.db.ownerAlerts.length], ['declined', 'refunded', 0]);
});

Deno.test('cancel_refund: refused while a build is open (busy), once delivered or before approval (wrong_stage), or unpaid (not_paid)', async () => {
  const m = money();
  const building = await seedOrder(m.s.db, { ...PAID, stage: 'approved' });
  await m.s.db.startBuild(building.id, 'build', 'owner', null);
  const delivered = await seedOrder(m.s.db, { ...PAID, number: 1002, stage: 'delivered', delivered_at: '2026-12-05T10:00:00.000Z' });
  const brief = await seedOrder(m.s.db, { number: 1003, stage: 'brief', payment_state: 'held' });
  const released = await seedOrder(m.s.db, { ...PAID, number: 1004, payment_state: 'released' });
  for (const [o, error] of [[building, 'busy'], [delivered, 'wrong_stage'], [brief, 'wrong_stage'], [released, 'not_paid']] as const) {
    const res = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: String(o.number), feeToo: false });
    assertEquals([res.status, await res.json()], [409, { error }], error);
  }
  assertEquals([building.stage, building.payment_state, m.refunds.length, m.mail.length], ['building', 'captured', 0, 0]);
  assertEquals((await call(m.s, { orderId: crypto.randomUUID(), action: 'cancel_refund', confirm: '1001', feeToo: false })).status, 404);
});

Deno.test('cancel_refund: a build report that lands after the cancel changes nothing and raises no preview ready (Review Focus 4)', async () => {
  const m = money();
  const o = await seedOrder(m.s.db, PAID);
  // a build that slipped in while Stripe was refunding (start_build refuses a refunding order: this is the safety net)
  m.setRefund((_intent, _amount, ok) => {
    m.s.db.builds.push({
      id: 7, order_id: o.id, kind: 'build', from_stage: 'testing', started_by: 'owner', status: 'running', run_id: 70, note: null,
      preview_url: null, commit_sha: null, summary: null, started_at: '2026-12-06T09:00:00.000Z', finished_at: null, round_ids: [], purpose: null,
      draft_id: null,
    });
    return ok();
  });
  assertEquals((await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: false })).status, 200);
  assertEquals(m.s.db.builds[0].status, 'stopped');
  const KEY = 'studio-key-abcdefghijklmnopqrstuvwxyz0123456';
  const report = studioReport({ ...m.s.deps, env: (k: string) => (k === 'STUDIO_KEY' ? KEY : m.s.deps.env(k)) });
  const res = await report(new Request('https://x/fn', {
    method: 'POST', headers: { authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ buildId: 7, event: 'finished', ok: true, previewUrl: 'https://b7.nw-abcdefghij.pages.dev', commit: 'a'.repeat(40), summary: 'done' }),
  }));
  assertEquals([res.status, await res.json()], [200, { already: true }]);
  assertEquals([o.stage, o.payment_state, o.preview_url], ['declined', 'refunded', undefined]);
  assertEquals(m.s.db.ownerAlerts.length, 0, 'no new owner alerts: no build_ready, no refund_needed');
  assertEquals(m.mail.map((x) => x.subject), ['Your NinthWindow order is refunded'], 'exactly one email: the refund email');
});

Deno.test('delete_test: removes the storage objects, then the order, lowers the paid count and dispatches the clean-up', async () => {
  const m = money();
  const o = await seedOrder(m.s.db, { ...PAID, stage: 'declined', payment_state: 'refunded', test: true });
  const other = await seedOrder(m.s.db, { number: 1002, test: true });
  m.s.db.settings.paid_orders_count = 4;
  const mine = [`orders/${o.id}/0.jpg`, `orders/${o.id}/1.jpg`];
  for (const p of [...mine, `orders/${other.id}/0.jpg`]) m.s.db.objects.add(p);
  m.s.db.briefObjects.set(`${o.id}/v1-x.pdf`, new Uint8Array(1));
  m.s.db.briefObjects.set(`${other.id}/v1-y.pdf`, new Uint8Array(1));
  m.s.db.notePhotos.add(`${o.id}/a.jpg`);
  m.s.db.notePhotos.add(`${other.id}/b.jpg`);
  m.s.db.mockupObjects.set(`${o.id}/d1-b2/brief.pdf`, new Uint8Array(1));
  m.s.db.mockupObjects.set(`${o.id}/d1-b2/shot-1.png`, new Uint8Array(1));
  m.s.db.mockupObjects.set(`${other.id}/d3-b4/brief.pdf`, new Uint8Array(1));
  m.s.db.handoverZips.add('nw-abcdefghij/handover-b3.zip');
  m.s.db.handoverZips.add('nw-zzzzzzzzzz/handover-b4.zip');
  const res = await call(m.s, { orderId: o.id, action: 'delete_test', confirm: '1001' });
  assertEquals([res.status, await res.json()], [200, { deleted: true, cleanup: 'dispatched' }]);
  assertEquals([...m.s.db.objects], [`orders/${other.id}/0.jpg`]);
  assertEquals([...m.s.db.briefObjects.keys()], [`${other.id}/v1-y.pdf`]);
  assertEquals([...m.s.db.notePhotos], [`${other.id}/b.jpg`]);
  assertEquals([...m.s.db.mockupObjects.keys()], [`${other.id}/d3-b4/brief.pdf`], "the order's brief mockups go too");
  assertEquals([...m.s.db.handoverZips], ['nw-zzzzzzzzzz/handover-b4.zip']);
  assertEquals(m.s.db.orders.map((x) => x.id), [other.id]);
  assertEquals(m.s.db.settings.paid_orders_count, 3);
  assertEquals(m.s.db.cleanups.map((c) => [c.slug, c.reason, c.status]), [['nw-abcdefghij', 'deleted', 'running']]);
  assertEquals(m.dispatches, [JSON.stringify({ ref: 'main', inputs: { cleanup_id: '1' } })]);
  assertEquals((await call(m.s, { orderId: o.id, action: 'delete_test', confirm: '1001' })).status, 404);
});

Deno.test('delete_test: a live order is refused (not_test) and keeps every object; a wrong confirm is 400 confirm', async () => {
  const m = money();
  const live = await seedOrder(m.s.db, { ...PAID, test: false });
  m.s.db.objects.add(`orders/${live.id}/0.jpg`);
  m.s.db.handoverZips.add('nw-abcdefghij/handover-b3.zip');
  let res = await call(m.s, { orderId: live.id, action: 'delete_test', confirm: '1001' });
  assertEquals([res.status, await res.json()], [409, { error: 'not_test' }]);
  const test = await seedOrder(m.s.db, { number: 1002, test: true });
  m.s.db.objects.add(`orders/${test.id}/0.jpg`);
  for (const confirm of ['1001', '', 1001, undefined]) {
    res = await call(m.s, { orderId: test.id, action: 'delete_test', confirm });
    assertEquals([res.status, await res.json()], [400, { error: 'confirm' }]);
  }
  assertEquals([m.s.db.orders.length, m.s.db.objects.size, m.s.db.handoverZips.size, m.s.db.cleanups.length], [2, 2, 1, 0]);
});

Deno.test('delete_test: busy while a build is open (nothing removed); a storage failure keeps the order; a refused dispatch is left to the hourly job', async () => {
  const m = money({ github: 500 });
  const o = await seedOrder(m.s.db, { ...PAID, stage: 'approved', test: true });
  m.s.db.objects.add(`orders/${o.id}/0.jpg`);
  await m.s.db.startBuild(o.id, 'build', 'owner', null);
  let res = await call(m.s, { orderId: o.id, action: 'delete_test', confirm: '1001' });
  assertEquals([res.status, await res.json()], [409, { error: 'busy' }]);
  assertEquals([m.s.db.orders.length, m.s.db.objects.size], [1, 1]);
  await m.s.db.stopBuild(o.id);
  const real = m.s.db.removeOrderObjects.bind(m.s.db);
  m.s.db.removeOrderObjects = () => Promise.reject(new Error('storage_error'));
  res = await call(m.s, { orderId: o.id, action: 'delete_test', confirm: '1001' });
  assertEquals([res.status, await res.json()], [502, { error: 'storage_failed' }]);
  assertEquals(m.s.db.orders.length, 1);
  m.s.db.removeOrderObjects = real;
  res = await call(m.s, { orderId: o.id, action: 'delete_test', confirm: '1001' });
  assertEquals([res.status, await res.json()], [200, { deleted: true, cleanup: 'later' }]);
  assertEquals([m.s.db.orders.length, m.s.db.objects.size], [0, 0]);
  assertEquals(m.s.db.cleanups.map((c) => [c.status, c.attempts]), [['failed', 1]], 'the hourly job retries it within the hour');
});

// ---------- Plan 3a-3 Task 6: drafts, Redraft, examples, the preview's money ----------

const DECK = {
  headline: 'Water your plants on time', pitch: 'A calm phone app that tells you which plant is thirsty today.',
  why: 'You forget to water and plants suffer.', success: ['You never miss a watering', 'Every plant looks healthy', 'Checking takes seconds'],
  goals: ['See what to water today', 'Mark a plant as watered'], notNow: ['Sharing with friends'],
  failure: ['You still forget', 'The list is confusing'], steps: [{ title: 'Add plants', text: 'Add each plant once.' },
    { title: 'See today', text: 'The home screen shows what is thirsty.' }, { title: 'Water', text: 'Tap a plant when you water it.' }],
  screens: ['Today', 'Plants'],
};
const READY = { brief: '# Plant pal\n\nYou water on time.', buildPlan: '## Screens\n1. Today', fit: 'trimmed' as const, fitNote: 'Trimmed: sharing', title: 'Plant pal', model: 'claude-opus-5-5',
  estimateHours: 12, suggestions: [], deck: DECK };
/** A finished draft of the order: queued, claimed, then ready (or failed with an error code). */
async function draft(s: ReturnType<typeof setupOwner>, orderId: string, note: string | null, ok = true) {
  const { draftId } = await s.db.queueBriefDraft(orderId, note);
  await s.db.claimBriefDraft(draftId!);
  await s.db.finishBriefDraft(draftId!, ok ? READY : { error: 'claude_timeout', model: 'claude-opus-5-5' });
  return draftId!;
}
/** The owner kit, answering the brief-draft kick (recorded). */
function kicks() {
  const sent: { url: string; secret: string | null; body: unknown }[] = [];
  const s = setupOwner({
    env: { DAILY_CRON_SECRET: 'cron-secret' },
    other: (url, init) => {
      if (url !== 'https://proj.supabase.co/functions/v1/brief-draft') return undefined;
      sent.push({ url, secret: (init?.headers as Record<string, string>)['x-cron-secret'] ?? null, body: JSON.parse(String(init?.body)) });
      return Response.json({ ok: true });
    },
  });
  return { s, sent };
}

Deno.test('owner-order (3a-3): drafts (latest 5, newest first), addPreview, sketchUrl, sketches, previewRefund; briefs carry draftId and example', async () => {
  const s = setupOwner();
  const o = await seedOrder(s.db, { stage: 'submitted', add_preview: true, build_plan: 'Plan', preview_refund: null });
  let body = await (await call(s, { orderId: o.id })).json();
  assertEquals([body.drafts, body.addPreview, body.sketchUrl, body.sketches, body.previewRefund], [[], true, null, [], null]);

  const first = await draft(s, o.id, null);
  for (const note of ['simpler', 'three screens', 'no maps']) await draft(s, o.id, note);
  await draft(s, o.id, 'bolder', false);
  await s.db.startBuild(o.id, 'sketch', 'owner', null);
  await s.db.finishBuild(1, { ok: true, previewUrl: 'https://sketch.nw-abcdefghij.pages.dev', commit: 'a'.repeat(40), summary: null });
  await s.db.startBuild(o.id, 'sketch', 'owner', 'again');
  await s.db.sendBrief({ orderId: o.id, expectedVersion: 0, markdown: '# Sent', pdfPath: 'p.pdf', force: false, draftId: first });
  await s.db.setBriefExample(1, true);
  body = await (await call(s, { orderId: o.id })).json();
  assertEquals(body.drafts.length, 5);
  assertEquals(body.drafts.map((d: { n: number }) => d.n), [5, 4, 3, 2, 1]);
  assertEquals(body.drafts[0], {
    id: 5, n: 5, status: 'failed', fit: null, fitNote: null, title: null, brief: null, buildPlan: null, ownerNote: 'bolder', createdAt: T0ISO,
    estimateHours: null, suggestions: null, mockup: null,
  });
  assertEquals(body.drafts[4], {
    id: first, n: 1, status: 'ready', fit: 'trimmed', fitNote: 'Trimmed: sharing', title: 'Plant pal', brief: READY.brief, buildPlan: READY.buildPlan,
    ownerNote: null, createdAt: T0ISO, estimateHours: 12, suggestions: [], mockup: null,
  });
  assertEquals([body.addPreview, body.sketchUrl, body.previewRefund], [true, 'https://sketch.nw-abcdefghij.pages.dev', null]);
  assertEquals(body.sketches, [{ id: 2, status: 'starting', createdAt: T0ISO }, { id: 1, status: 'ok', createdAt: T0ISO }], 'newest first');
  assertEquals(body.briefs.map((b: { draftId: number | null; example: boolean }) => [b.draftId, b.example]), [[first, true]]);
  const plain = await seedOrder(s.db, { number: 2 });
  body = await (await call(s, { orderId: plain.id })).json();
  assertEquals([body.drafts, body.addPreview, body.sketchUrl, body.sketches, body.previewRefund], [[], false, null, [], null]);
});
const T0ISO = '2026-12-06T10:00:00.000Z';

Deno.test('owner-order: build ignores sketches (null with only sketches; the real build when both)', async () => {
  const s = setupOwner();
  const o = await seedOrder(s.db, { stage: 'submitted', add_preview: true, build_plan: 'Plan' });
  await s.db.startBuild(o.id, 'sketch', 'owner', null);
  await s.db.finishBuild(1, { ok: true, previewUrl: 'https://sketch.nw-abcdefghij.pages.dev', commit: 'a'.repeat(40), summary: null });
  await s.db.startBuild(o.id, 'sketch', 'owner', null);
  await s.db.finishBuild(2, { ok: false, previewUrl: null, commit: null, summary: 'nope' });
  let body = await (await call(s, { orderId: o.id })).json();
  assertEquals(body.build, null);
  assertEquals(body.sketches.map((x: { status: string }) => x.status), ['failed', 'ok']);
  o.stage = 'approved';
  assertEquals((await s.db.startBuild(o.id, 'build', 'owner', null)).buildId, 3);
  body = await (await call(s, { orderId: o.id })).json();
  assertEquals([body.build.id, body.build.kind, body.build.status], [3, 'build', 'starting']);
  assertEquals(body.sketches.map((x: { id: number }) => x.id), [2, 1]);
});

Deno.test('owner-order: build ignores mockups (0040): null with only a mockup', async () => {
  const s = setupOwner();
  const o = await seedOrder(s.db, { stage: 'submitted', payment_state: 'held' });
  const d = await draft(s, o.id, null);
  const id = (await s.db.startBuild(o.id, 'mockup', 'auto', null, d)).buildId!;
  await s.db.finishBuild(id, { ok: true, previewUrl: null, commit: null, summary: null,
    mockup: { pdf: 'p/brief.pdf', shots: ['p/shot-1.png', 'p/shot-2.png'], theme: { bg: '#ffffff', surface: '#ffffff', text: '#000000', muted: '#666666', accent: '#ff0000', font: 'system-sans' } } });
  const body = await (await call(s, { orderId: o.id })).json();
  assertEquals([body.build, body.sketches], [null, []]);
});

// ---------- Brief mockups (M6): the draft's mockup on the order view, and Try the mockup again ----------

const THEME = { bg: '#ffffff', surface: '#ffffff', text: '#000000', muted: '#666666', accent: '#ff0000', font: 'system-sans' } as const;
const GH_ENV = { STUDIO_REPO: 'acme/studio', STUDIO_GITHUB_TOKEN: 'ghp_x', STUDIO_KEY: 'k'.repeat(40) };
/** The owner kit with GitHub's dispatch answering `status` (recorded in s.calls). */
const withGh = (status = 204) => setupOwner({
  env: GH_ENV, other: (url) => url.startsWith('https://api.github.com/') ? new Response(null, { status }) : undefined,
});
const ghCalls = (s: ReturnType<typeof setupOwner>) => s.calls.filter((c) => c.url.startsWith('https://api.github.com/'));

Deno.test('owner-order (M6): each draft carries its mockup: null, running, failed, or ready with signed shots, the PDF and the screen names', async () => {
  const s = setupOwner();
  const o = await seedOrder(s.db, { plan: 'basic', stage: 'submitted', payment_state: 'held' });
  const d1 = await draft(s, o.id, null);
  let body = await (await call(s, { orderId: o.id })).json();
  assertEquals(body.drafts[0].mockup, null, 'never started');

  const b1 = (await s.db.startBuild(o.id, 'mockup', 'auto', null, d1)).buildId!;
  body = await (await call(s, { orderId: o.id })).json();
  assertEquals(body.drafts[0].mockup, { status: 'running', shots: [], pdfUrl: null, screens: ['Today', 'Plants'], fullShots: [], fullScreens: [] });

  await s.db.finishBuild(b1, { ok: false, previewUrl: null, commit: null, summary: 'nope' });
  body = await (await call(s, { orderId: o.id })).json();
  assertEquals(body.drafts[0].mockup, { status: 'failed', shots: [], pdfUrl: null, screens: ['Today', 'Plants'], fullShots: [], fullScreens: [] });

  const b2 = (await s.db.startBuild(o.id, 'mockup', 'owner', null, d1)).buildId!;
  const p = `${o.id}/d${d1}-b${b2}`;
  await s.db.finishBuild(b2, { ok: true, previewUrl: null, commit: null, summary: null,
    mockup: { pdf: `${p}/brief.pdf`, shots: [`${p}/shot-1.png`, `${p}/shot-2.png`], theme: THEME } });
  body = await (await call(s, { orderId: o.id })).json();
  assertEquals(body.drafts[0].mockup, {
    status: 'ready',
    shots: [`https://signed.test/brief-mockups/${p}/shot-1.png?expiresIn=600`, `https://signed.test/brief-mockups/${p}/shot-2.png?expiresIn=600`],
    pdfUrl: `https://signed.test/brief-mockups/${p}/brief.pdf?expiresIn=600`, screens: ['Today', 'Plants'], fullShots: [], fullScreens: [],
  });

  // the bigger version's 2 shots come apart from the screens' (owner 2026-12-17), named from deck.full
  const dd = s.db.briefDrafts.find((x) => x.id === d1)!;
  dd.deck = { ...dd.deck!, full: { kind: 'full', screens: ['Sign in', 'Shared list'], adds: ['a', 'b'] } };
  dd.mockup_shots = [...dd.mockup_shots!, `${p}/full-1.png`, `${p}/full-2.png`];
  body = await (await call(s, { orderId: o.id })).json();
  assertEquals(body.drafts[0].mockup.shots.length, 2);
  assertEquals(body.drafts[0].mockup.fullShots, [1, 2].map((i) => `https://signed.test/brief-mockups/${p}/full-${i}.png?expiresIn=600`));
  assertEquals(body.drafts[0].mockup.fullScreens, ['Sign in', 'Shared list']);
  dd.mockup_shots = dd.mockup_shots.slice(0, 2);

  // a shot that cannot be signed is left out, a PDF that cannot be signed is null; the order still loads
  s.db.signMockupUrl = (path) => path.endsWith('shot-2.png') || path.endsWith('.pdf') ? Promise.reject(new Error('storage_error'))
    : Promise.resolve(`https://signed.test/brief-mockups/${path}?expiresIn=600`);
  body = await (await call(s, { orderId: o.id })).json();
  assertEquals([body.drafts[0].mockup.shots.length, body.drafts[0].mockup.pdfUrl], [1, null]);
});

Deno.test('mockup (M6): Try the mockup again starts a mockup run for the newest draft and dispatches it; the stage stays', async () => {
  const s = withGh();
  const o = await seedOrder(s.db, { plan: 'basic', stage: 'submitted', payment_state: 'held' });
  await draft(s, o.id, null);
  const d2 = await draft(s, o.id, 'simpler');
  const res = await call(s, { orderId: o.id, action: 'mockup' });
  assertEquals([res.status, await res.json()], [200, { buildId: 1, draftId: d2 }]);
  assertEquals(s.db.builds.map((b) => [b.kind, b.started_by, b.draft_id, b.status]), [['mockup', 'owner', d2, 'starting']]);
  assertEquals(s.db.briefDrafts.find((d) => d.id === d2)!.mockup_status, 'running');
  assertEquals(ghCalls(s).length, 1);
  assertEquals(o.stage, 'submitted');
});

Deno.test('mockup (M6): 409 busy, no_draft, wrong_stage, wrong_plan and limit; 404 for an unknown order; 400 with reveal; nothing dispatched', async () => {
  const s = withGh();
  const none = await seedOrder(s.db, { plan: 'basic', stage: 'submitted', payment_state: 'held' });
  let res = await call(s, { orderId: none.id, action: 'mockup' });
  assertEquals([res.status, await res.json()], [409, { error: 'no_draft' }], 'no draft at all');
  await s.db.queueBriefDraft(none.id, null); // the newest draft is still queued
  res = await call(s, { orderId: none.id, action: 'mockup' });
  assertEquals([res.status, await res.json()], [409, { error: 'no_draft' }], 'not ready yet');

  const o = await seedOrder(s.db, { plan: 'basic', number: 2, stage: 'submitted', payment_state: 'held' });
  const d = await draft(s, o.id, null);
  await s.db.startBuild(o.id, 'mockup', 'auto', null, d);
  res = await call(s, { orderId: o.id, action: 'mockup' });
  assertEquals([res.status, await res.json()], [409, { error: 'busy' }]);

  const late = await seedOrder(s.db, { plan: 'basic', number: 3, stage: 'submitted', payment_state: 'held' });
  await draft(s, late.id, null);
  late.stage = 'brief';
  res = await call(s, { orderId: late.id, action: 'mockup' });
  assertEquals([res.status, await res.json()], [409, { error: 'wrong_stage' }]);

  const used = await seedOrder(s.db, { plan: 'basic', number: 4, stage: 'submitted', payment_state: 'held' });
  const du = await draft(s, used.id, null);
  for (let i = 0; i < 8; i++) {
    const id = (await s.db.startBuild(used.id, 'mockup', 'owner', null, du)).buildId!;
    await s.db.finishBuild(id, { ok: false, previewUrl: null, commit: null, summary: 'nope' });
  }
  res = await call(s, { orderId: used.id, action: 'mockup' });
  assertEquals([res.status, await res.json()], [409, { error: 'limit' }]);

  // mockups only for $39 orders (plan basic)
  const old = await seedOrder(s.db, { plan: 'two_weeks', number: 5, stage: 'submitted', payment_state: 'held' });
  await draft(s, old.id, null);
  res = await call(s, { orderId: old.id, action: 'mockup' });
  assertEquals([res.status, await res.json()], [409, { error: 'wrong_plan' }]);

  res = await call(s, { orderId: crypto.randomUUID(), action: 'mockup' });
  assertEquals(res.status, 404);
  assertEquals((await call(s, { orderId: o.id, action: 'mockup', reveal: true })).status, 400);
  assertEquals(ghCalls(s).length, 0);
});

Deno.test('mockup (M6): GitHub refusing the dispatch is 502 dispatch_failed; the run and the draft are failed and Mockup failed rings', async () => {
  const s = withGh(500);
  const o = await seedOrder(s.db, { plan: 'basic', stage: 'submitted', payment_state: 'held' });
  const d = await draft(s, o.id, null);
  const res = await call(s, { orderId: o.id, action: 'mockup' });
  assertEquals([res.status, await res.json()], [502, { error: 'dispatch_failed' }]);
  assertEquals(s.db.builds.map((b) => b.status), ['failed']);
  assertEquals(s.db.briefDrafts.find((x) => x.id === d)!.mockup_status, 'failed');
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.title]), [['build_failed', 'build_failed:1', 'Mockup failed: #1001']]);
});

Deno.test('redraft: queues a draft with the trimmed note and kicks brief-draft; 200 { draftId }', async () => {
  const { s, sent } = kicks();
  const o = await seedOrder(s.db, { plan: 'basic', stage: 'submitted' });
  await draft(s, o.id, null);
  const res = await call(s, { orderId: o.id, action: 'redraft', note: '  simpler, 3 screens  ' });
  assertEquals([res.status, await res.json()], [200, { draftId: 2 }]);
  const d = s.db.briefDrafts.find((x) => x.id === 2)!;
  assertEquals([d.n, d.status, d.owner_note], [2, 'queued', 'simpler, 3 screens']);
  assertEquals(sent, [{ url: 'https://proj.supabase.co/functions/v1/brief-draft', secret: 'cron-secret', body: { draftId: 2 } }]);
});

Deno.test('redraft: 409 busy while a draft is open, limit after 5, wrong_stage past the brief; nothing kicked', async () => {
  const { s, sent } = kicks();
  const o = await seedOrder(s.db, { stage: 'brief' });
  await s.db.queueBriefDraft(o.id, null); // draft 1, still queued
  let res = await call(s, { orderId: o.id, action: 'redraft', note: 'simpler' });
  assertEquals([res.status, await res.json()], [409, { error: 'busy' }]);
  await s.db.claimBriefDraft(1);
  await s.db.finishBriefDraft(1, READY);
  for (const note of ['a', 'b', 'c', 'd']) await draft(s, o.id, note);
  res = await call(s, { orderId: o.id, action: 'redraft', note: 'e' });
  assertEquals([res.status, await res.json()], [409, { error: 'limit' }]);
  const late = await seedOrder(s.db, { number: 2, stage: 'approved' });
  res = await call(s, { orderId: late.id, action: 'redraft', note: 'simpler' });
  assertEquals([res.status, await res.json()], [409, { error: 'wrong_stage' }]);
  res = await call(s, { orderId: crypto.randomUUID(), action: 'redraft', note: 'simpler' });
  assertEquals(res.status, 404);
  assertEquals(sent.length, 0);
});

Deno.test('redraft: the note must be 1 to 500 characters once trimmed (400 note), checked before the database', async () => {
  const { s, sent } = kicks();
  const o = await seedOrder(s.db, { plan: 'basic', stage: 'submitted' });
  for (const note of ['', '   ', 'x'.repeat(501), '🌱'.repeat(501)]) {
    const res = await call(s, { orderId: o.id, action: 'redraft', note });
    assertEquals([res.status, await res.json()], [400, { error: 'note' }], `${note.length}`);
  }
  for (const body of [{ orderId: o.id, action: 'redraft' }, { orderId: o.id, action: 'redraft', note: 5 }, { orderId: o.id, action: 'redraft', note: 'x', reveal: true }]) {
    assertEquals((await call(s, body)).status, 400, JSON.stringify(body));
  }
  assertEquals([s.db.briefDrafts.length, sent.length], [0, 0]);
  const ok = await call(s, { orderId: o.id, action: 'redraft', note: '🌱'.repeat(500) });
  assertEquals(ok.status, 200, 'counted in characters, as the database counts them');
});

Deno.test('example: turns Use as example on and off for a brief version; 404 unknown version, 409 pdf_only, 400 bad bodies', async () => {
  const s = setupOwner();
  const o = await seedOrder(s.db, { plan: 'basic', stage: 'submitted' });
  await s.db.sendBrief({ orderId: o.id, expectedVersion: 0, markdown: '# One', pdfPath: 'a.pdf', force: false });
  await s.db.sendBrief({ orderId: o.id, expectedVersion: 1, markdown: null, pdfPath: 'b.pdf', force: false });
  let res = await call(s, { orderId: o.id, action: 'example', briefVersion: 1, on: true });
  assertEquals([res.status, await res.json()], [200, { briefVersion: 1, example: true }]);
  assertEquals(s.db.briefs[0].example, true);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'brief_example').map((e) => e.detail), [{ version: 1, on: true }]);
  res = await call(s, { orderId: o.id, action: 'example', briefVersion: 1, on: false });
  assertEquals([res.status, await res.json()], [200, { briefVersion: 1, example: false }]);
  assertEquals(s.db.briefs[0].example, false);
  res = await call(s, { orderId: o.id, action: 'example', briefVersion: 2, on: true });
  assertEquals([res.status, await res.json()], [409, { error: 'pdf_only' }]);
  res = await call(s, { orderId: o.id, action: 'example', briefVersion: 3, on: true });
  assertEquals([res.status, await res.json()], [404, { error: 'not_found' }]);
  for (const body of [{ orderId: o.id, action: 'example', briefVersion: 1 }, { orderId: o.id, action: 'example', briefVersion: 0, on: true },
    { orderId: o.id, action: 'example', briefVersion: 1.5, on: true }, { orderId: o.id, action: 'example', briefVersion: '1', on: true },
    { orderId: o.id, action: 'example', briefVersion: 1, on: 'yes' }]) {
    assertEquals((await call(s, body)).status, 400, JSON.stringify(body));
  }
});

/** A paid order at approved whose fee payment also paid the $20 preview (the order_created event records it). */
async function previewOrder(m: ReturnType<typeof money>, over: Record<string, unknown> = {}) {
  const o = await seedOrder(m.s.db, { ...PAID, stage: 'approved', app_slug: null, add_preview: true, brief_version: 1, ...over });
  m.s.db.orderEvents.push({ order_id: o.id, kind: 'order_created', detail: { fee_cents: 1500, hold_cents: 8400, preview_cents: 2000 }, at: '2026-12-04T10:00:00Z' });
  return o;
}

Deno.test('cancel_refund feeToo, preview order, no sketch sent: the fee intent refunds fee + $20; the owed refund is recorded and its alert closed', async () => {
  const m = money();
  const o = await previewOrder(m, { preview_refund: 'owed' });
  await m.s.db.addOwnerAlert({ orderId: o.id, kind: 'preview_refund', dedupeKey: `preview_refund:${o.id}`, priority: 0, title: 't' });
  const res = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: true });
  assertEquals([res.status, await res.json()], [200, { stage: 'declined', paymentState: 'refunded', refundedCents: 11900, feeToo: true, cleanup: 'none' }]);
  assertEquals(m.refunds.map((r) => [r.intent, r.amount]), [['pi_hold_1', '8400'], ['pi_fee_1', '3500']]);
  assertEquals(o.preview_refund, 'refunded');
  assertEquals(m.s.db.ownerAlerts.filter((a) => !a.dismissed_at).length, 0);
  assert(m.mail[0].text.includes('refunded $119.00'), m.mail[0].text);
});

Deno.test('cancel_refund feeToo, preview order with the sketch sent: the $20 is kept (fee only)', async () => {
  const m = money();
  const o = await previewOrder(m, { sketch_url: 'https://sketch.nw-abcdefghij.pages.dev' });
  const res = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: true });
  assertEquals([res.status, (await res.json()).refundedCents], [200, 9900]);
  assertEquals(m.refunds.map((r) => [r.intent, r.amount]), [['pi_hold_1', '8400'], ['pi_fee_1', '1500']]);
  assertEquals(o.preview_refund ?? null, null);
});

Deno.test('cancel_refund feeToo, preview order whose $20 was refunded by hand (Done): only the fee is refunded now', async () => {
  const m = money();
  const o = await previewOrder(m, { preview_refund: 'refunded' });
  m.byHand('pi_fee_1', 2000); // the owner's refund in the Stripe dashboard
  const res = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: true });
  assertEquals([res.status, (await res.json()).refundedCents], [200, 9900]);
  assertEquals(m.refunds.map((r) => [r.intent, r.amount]), [['pi_hold_1', '8400'], ['pi_fee_1', '1500']], 'the fee intent ends fully refunded, the $20 once');
});

Deno.test('cancel_refund without feeToo never refunds the $20; a preview order not sent yet keeps its owed state', async () => {
  const m = money();
  const o = await previewOrder(m, { preview_refund: 'owed' });
  const res = await call(m.s, { orderId: o.id, action: 'cancel_refund', confirm: '1001', feeToo: false });
  assertEquals([res.status, (await res.json()).refundedCents], [200, 8400]);
  assertEquals(m.refunds.map((r) => [r.intent, r.amount]), [['pi_hold_1', '8400']]);
  assertEquals(o.preview_refund, 'owed');
});

// ---------- Plan 4a Task 8: Path 2 actions (start, ready, cancel) and the job on the order ----------

const P2 = {
  claudeCents: 1500, hostingCents: 0, hours: 6, rateCents: 4000, marginPct: 15, creditCents: 2400, laborCents: 24000,
  subtotalCents: 25500, marginCents: 3825, totalCents: 26900, halfCents: 13500, pastLine: false, kind: 'full' as const, items: ['Sign-in'],
};
const P2_SECRET = 'order-token-secret-0123456789abcdef';

/** The fake Stripe of setupOrder, behind the owner check, with Resend recorded. */
function setupPath2(opts: Parameters<typeof setupOrder>[0] = {}) {
  const s = setupOrder(opts);
  const emails: { to: string; subject: string; text: string }[] = [];
  const f = ((url: string, init: RequestInit = {}) => {
    if (url.endsWith('/auth/v1/user')) return Promise.resolve(Response.json({ id: OWNER_ID }));
    if (url === 'https://api.resend.com/emails') {
      const b = JSON.parse(String(init.body));
      emails.push({ to: b.to, subject: b.subject, text: b.text });
      return Promise.resolve(Response.json({ id: 'em_1' }));
    }
    return s.deps.fetch(url, init);
  }) as unknown as typeof fetch;
  const e: Record<string, string> = {
    SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_ANON_KEY: 'anon', OWNER_USER_ID: OWNER_ID, STRIPE_SECRET_KEY: 'sk_test_123',
    ORDER_TOKEN_SECRET: P2_SECRET, RESEND_API_KEY: 'rk', EMAIL_FROM: 'NinthWindow <hello@ninthwindow.app>',
  };
  return { ...s, emails, deps: { db: s.db, fetch: f, now: s.deps.now, env: (k: string) => e[k] } };
}
type P2Setup = ReturnType<typeof setupPath2>;
/** An order at full_build whose job is in `state`. */
async function p2Order(s: P2Setup, state: string, over: Parameters<typeof seedOrder>[1] = {}) {
  const o = await seedOrder(s.db, { plan: 'basic', stage: 'full_build', payment_state: 'released', number: 1000 + s.db.orders.length + 1, ...over });
  await s.db.offerPath2(o.id, 1, P2, '2026-12-19');
  s.db.path2Jobs.find((j) => j.order_id === o.id)!.state = state;
  return o;
}
const p2Call = async (s: P2Setup, body: unknown) => {
  const res = await makeHandler(s.deps)(ownerReq(body));
  return [res.status, await res.json()] as const;
};
const jobOf = (s: P2Setup, orderId: string) => s.db.path2Jobs.find((j) => j.order_id === orderId)!;

Deno.test('owner-order path2_start: a queued job with a free slot -> awaiting_first, the first-half session, "Your full build is starting"', async () => {
  const s = setupPath2();
  const o = await p2Order(s, 'queued');
  const [status, body] = await p2Call(s, { orderId: o.id, action: 'path2_start' });
  assertEquals([status, body.state, body.emailed], [200, 'awaiting_first', true]);
  assertEquals(jobOf(s, o.id).state, 'awaiting_first');
  assertEquals(s.sessions.length, 1);
  const f = s.sessions[0]!;
  assertEquals(f.get('line_items[0][price_data][unit_amount]'), '13500');
  assertEquals([f.get('metadata[kind]'), f.get('metadata[half]'), f.get('metadata[orderId]')], ['path2_half', 'first', o.id]);
  const link = orderLink(await orderToken(P2_SECRET, 'cs_1'));
  assertEquals(f.get('success_url'), link);
  assertEquals(s.calls.find((c) => c.path === '/checkout/sessions')!.key, `path2-first-${jobOf(s, o.id).id}-new`);
  assertEquals(jobOf(s, o.id).first_session, 'cs_p2_0');
  assertEquals(s.emails.length, 1);
  assertEquals([s.emails[0]!.to, s.emails[0]!.subject], ['ann@example.com', 'Your full build is starting']);
  assert(s.emails[0]!.text.includes('https://checkout.stripe.com/c/pay/cs_p2_0'));
  assert(s.emails[0]!.text.includes('$135.00'));
  assertEquals(s.db.orderEvents.filter((e) => e.order_id === o.id && e.kind === 'path2_started').length, 1);
  // a repeat tap: no second session, no second email
  const [again, b2] = await p2Call(s, { orderId: o.id, action: 'path2_start' });
  assertEquals([again, b2.state], [200, 'awaiting_first']);
  assertEquals([s.sessions.length, s.emails.length], [1, 1]);
});

Deno.test('owner-order path2_start: every slot taken -> 409 full, the job stays queued, no session, no email', async () => {
  const s = setupPath2();
  await p2Order(s, 'in_progress');
  await p2Order(s, 'awaiting_second');
  const o = await p2Order(s, 'queued');
  const [status, body] = await p2Call(s, { orderId: o.id, action: 'path2_start' });
  assertEquals([status, body], [409, { error: 'full' }]);
  assertEquals(jobOf(s, o.id).state, 'queued');
  assertEquals([s.sessions.length, s.emails.length], [0, 0]);
  // one more slot in Settings: it starts
  s.db.ownerSettings.path2.slots = 3;
  assertEquals((await p2Call(s, { orderId: o.id, action: 'path2_start' }))[0], 200);
  // a job not queued
  const busy = await p2Order(s, 'in_progress');
  assertEquals(await p2Call(s, { orderId: busy.id, action: 'path2_start' }), [409, { error: 'wrong_state' }]);
});

Deno.test('Review Focus 4: a queued job started weeks later: the first-half email at Start; order-view shows payUrl only once awaiting_first', async () => {
  const s = setupPath2();
  const first = await p2Order(s, 'in_progress');
  const second = await p2Order(s, 'in_progress');
  // the client chooses the full version while both slots are taken: queued, nothing charged
  const o = await seedOrder(s.db, { plan: 'basic', stage: 'brief', payment_state: 'released', number: 1100 });
  await s.db.offerPath2(o.id, 1, P2, '2026-12-19');
  assertEquals(await s.db.chooseFull(o.id), 'queued');
  // seedOrder gives every order the same token: only o keeps it
  for (const x of [first, second]) x.token_hash = 'other';
  const viewNow = async () => (await (await view(s.deps)(post({ orderToken: TOKEN }))).json()).path2;
  assertEquals([(await viewNow()).state, (await viewNow()).payUrl], ['queued', null]);
  assertEquals([s.sessions.length, s.emails.length], [0, 0]);
  // weeks later a job finishes
  jobOf(s, first.id).state = 'complete';
  const [status] = await p2Call(s, { orderId: o.id, action: 'path2_start' });
  assertEquals(status, 200);
  assertEquals(s.emails.map((e) => e.subject), ['Your full build is starting']);
  const shown = await viewNow();
  assertEquals([shown.state, shown.payUrl], ['awaiting_first', 'https://checkout.stripe.com/c/pay/cs_p2_0']);
});

const HALF = { previewUrl: 'https://preview.example.com/b1', done: 'Home screen\n  Log a plant  \n\n', left: 'Reminders\nShare with family' };

Deno.test('owner-order path2_halfway: in_progress -> awaiting_second, the check stored, the second-half session, "Your halfway check is ready"', async () => {
  const s = setupPath2();
  const o = await p2Order(s, 'in_progress');
  const [status, body] = await p2Call(s, { orderId: o.id, action: 'path2_halfway', ...HALF });
  assertEquals([status, body.state, body.emailed], [200, 'awaiting_second', true]);
  const j = jobOf(s, o.id);
  assertEquals([j.state, j.halfway_preview, j.halfway_done, j.halfway_left],
    ['awaiting_second', 'https://preview.example.com/b1', ['Home screen', 'Log a plant'], ['Reminders', 'Share with family']]);
  const f = s.sessions[0]!;
  assertEquals(f.get('line_items[0][price_data][unit_amount]'), '13400');
  assertEquals(f.get('metadata[half]'), 'second');
  assertEquals(s.calls.find((c) => c.path === '/checkout/sessions')!.key, `path2-second-${j.id}-new`);
  assertEquals(j.second_session, 'cs_p2_0');
  assertEquals(s.emails.map((e) => e.subject), ['Your halfway check is ready']);
  const text = s.emails[0]!.text;
  for (const want of ['$134.00', 'https://preview.example.com/b1', '- Log a plant', '- Share with family', 'https://checkout.stripe.com/c/pay/cs_p2_0',
    orderLink(await orderToken(P2_SECRET, 'cs_1'))]) assert(text.includes(want), want);
  assertEquals(s.db.orderEvents.filter((e) => e.order_id === o.id && e.kind === 'path2_halfway').length, 1);
  // a repeat tap: no second session, no second email, the check kept
  const [again, b2] = await p2Call(s, { orderId: o.id, action: 'path2_halfway', ...HALF, previewUrl: 'https://other.example.com' });
  assertEquals([again, b2.state, b2.emailed], [200, 'awaiting_second', false]);
  assertEquals([s.sessions.length, s.emails.length, jobOf(s, o.id).halfway_preview], [1, 1, 'https://preview.example.com/b1']);
  const q = await p2Order(s, 'queued');
  assertEquals(await p2Call(s, { orderId: q.id, action: 'path2_halfway', ...HALF }), [409, { error: 'wrong_state' }]);
  const none = await seedOrder(s.db, { number: 1999 });
  assertEquals(await p2Call(s, { orderId: none.id, action: 'path2_halfway', ...HALF }), [409, { error: 'no_job' }]);
});

Deno.test('owner-order phone check: nothing goes to the client until every item of the build is ticked (0049)', async () => {
  const s = setupPath2();
  const o = await p2Order(s, 'in_progress');
  o.build_plan = '## Screens';
  const url = 'https://b1.nw-abcdefghij.pages.dev';
  const started = await s.db.startBuild(o.id, 'build', 'owner', null);
  assertEquals(started.outcome, 'started');
  await s.db.finishBuild(started.buildId!, { ok: true, previewUrl: url, commit: null, summary: 'x' });
  await s.db.setQuality(started.buildId!, { tested: true, rounds: 1, tried: ['a'], phone: ['Hear it'], faults: [{ severity: 'serious', where: 'Edit', what: 'Wipes it' }] });
  assertEquals(await p2Call(s, { orderId: o.id, action: 'path2_halfway', ...HALF, previewUrl: url }), [409, { error: 'phone_check' }]);
  assertEquals(jobOf(s, o.id).state, 'in_progress');
  const [, shown] = await p2Call(s, { orderId: o.id });
  const check = (shown as unknown as { phoneCheck: { buildId: number; items: { id: string }[]; ticks: string[] } }).phoneCheck;
  const ids = check.items.map((x) => x.id);
  assertEquals([check.buildId, ids, check.ticks], [started.buildId, ['open', 'main', 'again', 'p0', 'f0'], []]);
  const tick = (ticks: unknown, buildId: unknown = started.buildId) => p2Call(s, { orderId: o.id, action: 'phone_check', buildId, ticks });
  assertEquals(await tick(['nope']), [400, { error: 'bad_request' }]);
  assertEquals(await tick(['open'], 999), [404, { error: 'not_found' }]);
  assertEquals(await tick(ids.slice(1)), [200, { ticks: ids.slice(1), done: false }]);
  assertEquals((await p2Call(s, { orderId: o.id, action: 'path2_halfway', ...HALF, previewUrl: url }))[0], 409);
  assertEquals(await tick(ids), [200, { ticks: ids, done: true }]);
  assertEquals((await p2Call(s, { orderId: o.id, action: 'path2_halfway', ...HALF, previewUrl: url }))[0], 200);
});

Deno.test('owner-order path2_halfway: the client stops while the pay link is being made: no "halfway check is ready" email', async () => {
  let o: Awaited<ReturnType<typeof p2Order>> | undefined;
  const s = setupPath2({
    session: () => {
      // the client's stop lands while Stripe makes the second half's page
      Object.assign(s.db.path2Jobs.find((j) => j.order_id === o!.id)!, { state: 'stopped', stopped_from: 'awaiting_second' });
      return { status: 200, body: { id: 'cs_p2_late', url: 'https://checkout.stripe.com/c/pay/cs_p2_late' } };
    },
  });
  o = await p2Order(s, 'in_progress');
  const [status, body] = await p2Call(s, { orderId: o.id, action: 'path2_halfway', ...HALF });
  assertEquals([status, body.state, body.emailed], [200, 'stopped', false]);
  assertEquals(s.emails.length, 0);
  assertEquals(jobOf(s, o.id).second_session, null, 'the late page is never saved on a stopped job');
});

Deno.test('owner-order path2_halfway: a bad preview link or list is 400 with the field, nothing written', async () => {
  const s = setupPath2();
  const o = await p2Order(s, 'in_progress');
  const cases: [Record<string, unknown>, string][] = [
    [{ previewUrl: 'http://preview.example.com' }, 'preview_url'],
    [{ previewUrl: `https://preview.example.com/${'a'.repeat(480)}` }, 'preview_url'],
    [{ previewUrl: 'https://a b.example.com' }, 'preview_url'],
    [{ previewUrl: 42 }, 'preview_url'],
    [{ done: '  \n ' }, 'done'],
    [{ done: Array.from({ length: 11 }, (_, i) => `Item ${i}`).join('\n') }, 'done'],
    [{ left: `Fine\n${'x'.repeat(161)}` }, 'left'],
    [{ left: ['Reminders'] }, 'left'],
  ];
  for (const [over, error] of cases) {
    assertEquals(await p2Call(s, { orderId: o.id, action: 'path2_halfway', ...HALF, ...over }), [400, { error }], JSON.stringify(over).slice(0, 50));
  }
  assertEquals([jobOf(s, o.id).state, s.sessions.length, s.emails.length], ['in_progress', 0, 0]);
  // 160 characters and 10 lines are fine
  const ok = { done: Array.from({ length: 10 }, () => 'y'.repeat(160)).join('\n') };
  assertEquals((await p2Call(s, { orderId: o.id, action: 'path2_halfway', ...HALF, ...ok }))[0], 200);
});

Deno.test('owner-order path2_ready is gone: 400 bad_request (the halfway check replaced it)', async () => {
  const s = setupPath2();
  const o = await p2Order(s, 'in_progress');
  assertEquals(await p2Call(s, { orderId: o.id, action: 'path2_ready' }), [400, { error: 'bad_request' }]);
  assertEquals(jobOf(s, o.id).state, 'in_progress');
});

Deno.test('owner-order path2_deliver: finishing -> complete, stage complete, the app link kept, "Your app is finished"', async () => {
  const s = setupPath2();
  const o = await p2Order(s, 'finishing');
  assertEquals(await p2Call(s, { orderId: o.id, action: 'path2_deliver', appUrl: 'ftp://app.example.com' }), [400, { error: 'app_url' }]);
  assertEquals(await p2Call(s, { orderId: o.id, action: 'path2_deliver' }), [400, { error: 'app_url' }]);
  const [status, body] = await p2Call(s, { orderId: o.id, action: 'path2_deliver', appUrl: ' https://app.example.com/b1 ' });
  assertEquals([status, body.state, body.emailed], [200, 'complete', true]);
  assertEquals([jobOf(s, o.id).state, jobOf(s, o.id).app_url, o.stage], ['complete', 'https://app.example.com/b1', 'complete']);
  assertEquals(s.emails.map((e) => e.subject), ['Your app is finished']);
  assert(s.emails[0]!.text.includes('Open your app: https://app.example.com/b1'));
  assertEquals(s.sessions.length, 0, 'nothing to pay');
  // a repeat: no second email
  const [again, b2] = await p2Call(s, { orderId: o.id, action: 'path2_deliver', appUrl: 'https://app.example.com/b1' });
  assertEquals([again, b2.state, b2.emailed, s.emails.length], [200, 'complete', false, 1]);
  const early = await p2Order(s, 'awaiting_second');
  assertEquals(await p2Call(s, { orderId: early.id, action: 'path2_deliver', appUrl: 'https://app.example.com/x' }), [409, { error: 'wrong_state' }]);
});

Deno.test('owner-order path2_cancel: before in_progress -> cancelled (stage declined at full_build; an open first session expired)', async () => {
  const s = setupPath2();
  const q = await p2Order(s, 'queued');
  assertEquals((await p2Call(s, { orderId: q.id, action: 'path2_cancel' }))[0], 200);
  assertEquals([jobOf(s, q.id).state, q.stage], ['cancelled', 'declined']);
  const a = await p2Order(s, 'awaiting_first');
  jobOf(s, a.id).first_session = 'cs_open';
  const [status, body] = await p2Call(s, { orderId: a.id, action: 'path2_cancel' });
  assertEquals([status, body.state], [200, 'cancelled']);
  assertEquals([jobOf(s, a.id).state, a.stage], ['cancelled', 'declined']);
  assert(s.calls.some((c) => c.method === 'POST' && c.path === '/checkout/sessions/cs_open/expire'));
  // an offer not yet chosen: withdrawn, the order stays at brief
  const offered = await p2Order(s, 'offered', { stage: 'brief', payment_state: 'held' });
  assertEquals((await p2Call(s, { orderId: offered.id, action: 'path2_cancel' }))[0], 200);
  assertEquals([jobOf(s, offered.id).state, offered.stage], ['cancelled', 'brief']);
  // once the first half is paid it is too late
  const p = await p2Order(s, 'in_progress');
  assertEquals(await p2Call(s, { orderId: p.id, action: 'path2_cancel' }), [409, { error: 'wrong_state' }]);
  assertEquals(jobOf(s, p.id).state, 'in_progress');
  // no job at all
  const none = await seedOrder(s.db, { number: 1999 });
  assertEquals(await p2Call(s, { orderId: none.id, action: 'path2_cancel' }), [409, { error: 'no_job' }]);
});

Deno.test('owner-order path2_cancel: a session made after the cancel began (order-full replaced it) is the one expired', async () => {
  const s = setupPath2();
  const a = await p2Order(s, 'awaiting_first');
  jobOf(s, a.id).first_session = 'cs_old';
  const racing = Object.create(s.deps.db);
  racing.path2Cancel = (id: string) => {
    jobOf(s, id).first_session = 'cs_new';
    return s.deps.db.path2Cancel(id);
  };
  const deps = { ...s.deps, db: racing };
  const res = await makeHandler(deps)(ownerReq({ orderId: a.id, action: 'path2_cancel' }));
  assertEquals(res.status, 200);
  const expired = s.calls.filter((c) => c.path.endsWith('/expire')).map((c) => c.path);
  assertEquals(expired, ['/checkout/sessions/cs_new/expire']);
});

Deno.test('owner-order: the order carries its Path 2 job and the Path 2 settings; the list takes stage full_build', async () => {
  const s = setupPath2();
  const o = await p2Order(s, 'queued');
  const [status, body] = await p2Call(s, { orderId: o.id });
  assertEquals(status, 200);
  assertEquals(body.path2, {
    state: 'queued', kind: 'full', items: ['Sign-in'], hours: 6, claudeCents: 1500, hostingCents: 0, totalCents: 26900, halfCents: 13500,
    lines: quoteLines(P2), eta: '2026-12-19', firstPaidAt: null, secondPaidAt: null,
    halfway: null, appUrl: null, deliveredAt: null, stoppedAt: null, stoppedFrom: null, alsoBuild: ['Sign-in'], headStart: null,
  });
  // the halfway check and the finished app, once there
  Object.assign(jobOf(s, o.id), {
    state: 'complete', halfway_preview: 'https://p.example.com', halfway_done: ['Home'], halfway_left: ['Settings'],
    halfway_at: '2026-12-10T10:00:00.000Z', app_url: 'https://app.example.com', delivered_at: '2026-12-12T10:00:00.000Z',
  });
  const later = (await p2Call(s, { orderId: o.id }))[1].path2;
  assertEquals([later.halfway, later.appUrl, later.deliveredAt, later.stoppedAt], [
    { previewUrl: 'https://p.example.com', done: ['Home'], left: ['Settings'], at: '2026-12-10T10:00:00.000Z' },
    'https://app.example.com', '2026-12-12T10:00:00.000Z', null,
  ]);
  // a stopped job says where the client stopped
  Object.assign(jobOf(s, o.id), { state: 'stopped', stopped_at: '2026-12-11T10:00:00.000Z', stopped_from: 'finishing' });
  const stopped = (await p2Call(s, { orderId: o.id }))[1].path2;
  assertEquals([stopped.state, stopped.stoppedAt, stopped.stoppedFrom], ['stopped', '2026-12-11T10:00:00.000Z', 'finishing']);
  assertEquals(body.path2Settings, {
    rateCents: 2500, marginPct: 5, baseCents: 15000, baseHours: 5, recBaseCents: 7500, recBaseHours: 3, paused: false, slots: 2, busy: 0,
  });
  const none = await seedOrder(s.db, { number: 1998 });
  assertEquals((await p2Call(s, { orderId: none.id }))[1].path2, null);
  const [ls, list] = await p2Call(s, { list: true, stage: 'full_build' });
  assertEquals([ls, list.orders.map((r: { id: string }) => r.id)], [200, [o.id]]);
});

// Reuse these answers and the test ideas: a fresh draft and its resume link (owner only, no email on the draft).
const withSecret = () => setupOwner({ env: { ORDER_TOKEN_SECRET: 'a'.repeat(32) } });

Deno.test('owner-order reuse: a test order gives a fresh draft with its answers and summary, and the resume link', async () => {
  const s = withSecret();
  const answers = { purpose: 'Plants', ref_links: [{ url: 'https://example.com/a', note: 'like this' }] };
  const summary = { cards: [{ id: 'goal', title: 'Goal', body: 'Plants' }], answersHash: 'h1' };
  const o = await seedOrder(s.db, { test: true, answers, summary });
  const res = await call(s, { orderId: o.id, action: 'reuse' });
  assertEquals(res.status, 200);
  const body = await res.json();
  assert(/^https:\/\/ninthwindow\.app\/#resume-[A-Za-z0-9_-]{43}$/.test(body.link), body.link);
  assertEquals(s.db.drafts.length, 1);
  const d = s.db.drafts[0]!;
  assertEquals(d.answers, answers);
  assertEquals(d.summary, summary);
  assertEquals(d.email, null);
  assertEquals(d.uploads, []);
  assertEquals(d.source, 'floor');
  assertEquals(body.expiresAt, d.expires_at);
});

Deno.test('owner-order reuse: a live order is refused (409 not_test) and nothing is written; unknown order 404', async () => {
  const s = withSecret();
  const o = await seedOrder(s.db, { answers: { purpose: 'x' } });
  const res = await call(s, { orderId: o.id, action: 'reuse' });
  assertEquals(res.status, 409);
  assertEquals((await res.json()).error, 'not_test');
  assertEquals(s.db.drafts.length, 0);
  assertEquals((await call(s, { orderId: crypto.randomUUID(), action: 'reuse' })).status, 404);
});

Deno.test('owner-order sample: each test idea gives a draft with its answers; an unknown one is a bad request', async () => {
  const s = withSecret();
  for (const id of ['plants', 'chores', 'workout']) {
    const res = await call(s, { sample: id });
    assertEquals(res.status, 200);
    assert((await res.json()).link.includes('#resume-'));
  }
  assertEquals(s.db.drafts.length, 3);
  assertEquals((s.db.drafts[0]!.answers as Record<string, string>).users, 'Just me');
  for (const bad of [{ sample: 'nope' }, { sample: 'toString' }, { sample: 1 }, { sample: 'plants', orderId: crypto.randomUUID() }]) {
    assertEquals((await call(s, bad)).status, 400);
  }
  assertEquals(s.db.drafts.length, 3);
});

Deno.test('owner-order sample and reuse: 401 without a session, and nothing is written', async () => {
  const s = setupOwner({ user: null, env: { ORDER_TOKEN_SECRET: 'a'.repeat(32) } });
  const o = await seedOrder(s.db, { test: true });
  assertEquals((await call(s, { sample: 'plants' })).status, 401);
  assertEquals((await call(s, { orderId: o.id, action: 'reuse' })).status, 401);
  assertEquals(s.db.drafts.length, 0);
});

Deno.test('owner-order: path2 carries the robot\'s head start (0043) and, once it is ok, the halfway check filled from it', async () => {
  const s = setupPath2();
  const o = await p2Order(s, 'in_progress', { build_plan: '## Screens' });
  const deck = { headline: 'H', pitch: 'P', why: 'W', success: [], goals: [], notNow: [], failure: [], steps: [], screens: ['Today', 'Plants'] };
  s.db.briefDrafts.push({ id: 77, order_id: o.id, n: 1, status: 'ready', deck } as never);
  s.db.briefs.push({ id: 1, order_id: o.id, version: 1, markdown: '# B', pdf_path: 'p', counted: true, created_at: 'x', draft_id: 77 } as never);
  assertEquals((await p2Call(s, { orderId: o.id }))[1].path2.headStart, null);
  const { buildId } = await s.db.startBuild(o.id, 'build', 'auto', null);
  const running = (await p2Call(s, { orderId: o.id }))[1];
  assertEquals([running.path2.headStart.status, running.path2.headStart.prefill, running.build], ['starting', null, null]);
  await s.db.finishBuild(buildId!, { ok: true, previewUrl: 'https://b1.nw-abcdefghij.pages.dev', commit: null, summary: 'Built the plant app' });
  const [, body] = await p2Call(s, { orderId: o.id });
  assertEquals(body.path2.alsoBuild, ['Sign-in']);
  assertEquals(body.path2.headStart, {
    id: buildId, status: 'ok', startedBy: 'auto', previewUrl: 'https://b1.nw-abcdefghij.pages.dev', summary: 'Built the plant app', report: null,
    startedAt: s.db.builds[0].started_at, finishedAt: s.db.builds[0].finished_at, count: 1,
    prefill: {
      previewUrl: 'https://b1.nw-abcdefghij.pages.dev', done: ['Built the plant app', 'Today screen', 'Plants screen'], left: ['Sign-in'],
    },
  });
  assertEquals(body.build, null, 'the head start is not the Build panel\'s build');
});
