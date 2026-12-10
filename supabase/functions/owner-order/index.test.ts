import { assert, assertEquals } from 'jsr:@std/assert@1';
import { ownerReq, seedOrder, setupOwner } from '../_shared/orderTestKit.ts';
import { makeHandler } from './index.ts';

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
    briefVersion: 2, briefChanges: 1, secondChanceUntil: null,
  });
  // the second chance's window, once open (0018)
  o.second_chance_until = '2026-12-09T10:00:00.000Z';
  assertEquals((await (await call(s, { orderId: o.id })).json()).order.secondChanceUntil, '2026-12-09T10:00:00.000Z');
  assertEquals(body.summary[0].key, 'purpose');
  assertEquals(body.refLinks, [{ url: 'https://example.com/a', note: 'like this' }]);
  assertEquals(body.briefs, [
    { version: 1, markdown: '# One', pdfUrl: 'https://signed.test/briefs/x/v1.pdf?expiresIn=600', counted: false, createdAt: '2026-12-05T10:00:00Z' },
    { version: 2, markdown: null, pdfUrl: 'https://signed.test/briefs/x/v2.pdf?expiresIn=600', counted: true, createdAt: '2026-12-05T12:00:00Z' },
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
    [null, 'Make it blue', 'nw-abcdefghij', '2026-12-09T10:00:00.000Z', '2026-12-07T10:00:00.000Z', 6]);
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

Deno.test('owner-order: handover is null until ready; then readyAt, the auto-send time, the zip and the final address', async () => {
  const s = setupOwner();
  const o = await seedOrder(s.db, {
    stage: 'delivered', payment_state: 'captured', build_plan: 'p', app_slug: 'nw-abcdefghij', delivered_at: '2026-12-01T10:00:00.000Z', rounds_max: 3,
  });
  assertEquals((await (await call(s, { orderId: o.id })).json()).handover, null);
  await s.db.closeJob(o.id, 'owner');
  await s.db.startBuild(o.id, 'handover', 'owner', null);
  await s.db.finishBuild(1, { ok: true, previewUrl: 'https://handover.nw-abcdefghij.pages.dev', commit: 'a'.repeat(40), summary: null });
  s.db.settings.handover_auto_hours = 8;
  let body = await (await call(s, { orderId: o.id })).json();
  assertEquals(body.handover, {
    readyAt: '2026-12-06T10:00:00.000Z', autoSendAt: '2026-12-06T18:00:00.000Z', sentAt: null, zipPath: 'nw-abcdefghij/handover-b1.zip',
    finalUrl: 'https://handover.nw-abcdefghij.pages.dev',
  });
  assertEquals(body.closingAt, '2026-12-06T10:00:00.000Z');
  o.handover_sent_at = '2026-12-06T12:00:00.000Z';
  body = await (await call(s, { orderId: o.id })).json();
  assertEquals([body.handover.autoSendAt, body.handover.sentAt], [null, '2026-12-06T12:00:00.000Z']);
});
