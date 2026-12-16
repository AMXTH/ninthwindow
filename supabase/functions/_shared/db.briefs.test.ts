import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createDb, createFakeDb } from './db.ts';
import { seedOrder, T0 } from './orderTestKit.ts';
import { priceQuote } from './quote.ts';

Deno.test('uploadBriefPdf writes a new object to the private briefs bucket (no upsert)', async () => {
  const calls: { url: string; method: string; upsert: string | null; type: string | null }[] = [];
  const f = ((input: Request | string, init?: RequestInit) => {
    const r = new Request(input, init);
    calls.push({ url: r.url, method: r.method, upsert: r.headers.get('x-upsert'), type: r.headers.get('content-type') });
    return Promise.resolve(Response.json({ Key: 'briefs/o/v1.pdf' }));
  }) as unknown as typeof fetch;
  const db = createDb('https://proj.supabase.co', 'service-key', f);
  await db.uploadBriefPdf('11111111-2222-3333-4444-555555555555/v2-abc.pdf', new TextEncoder().encode('%PDF-1.7'));
  assertEquals(calls.length, 1);
  assertEquals(calls[0]!.url, 'https://proj.supabase.co/storage/v1/object/briefs/11111111-2222-3333-4444-555555555555/v2-abc.pdf');
  assertEquals(calls[0]!.upsert, 'false');
  assertEquals(calls[0]!.type, 'application/pdf');
});

// Plan 4a Task 6: the Path 2 offer (0032; pgTAP is the source of truth, the fake mirrors it)
const quote = (totalCents: number, hours = 6) => ({
  ...priceQuote({ claudeCents: 1500, hostingCents: 0, hours, baseCents: 15000, baseHours: 5, rateCents: 2500, marginPct: 5, creditCents: 2400 }),
  totalCents, kind: 'full' as const, items: [],
});

Deno.test('fake offerPath2: inserts offered, replaces offered or cancelled, never a row past offered; cancel only offered', async () => {
  const db = createFakeDb(() => T0);
  const a = await seedOrder(db);
  const b = await seedOrder(db, { number: 1002 });
  assertEquals(await db.path2Job(a.id), null);
  await db.offerPath2(a.id, 1, quote(26900), '2026-12-18');
  const j = (await db.path2Job(a.id))!;
  assertEquals([j.orderId, j.state, j.quote.totalCents, j.eta, j.firstSession, j.secondSession], [a.id, 'offered', 26900, '2026-12-18', null, null]);
  await db.offerPath2(a.id, 2, quote(33000), '2026-12-19');
  assertEquals((await db.path2Job(a.id))!.quote.totalCents, 33000);
  assertEquals(db.path2Jobs.length, 1);
  assertEquals(db.path2Jobs[0]!.brief_id, 2);
  // the client chose: the row is frozen
  db.path2Jobs[0]!.state = 'queued';
  await db.offerPath2(a.id, 3, quote(99900), '2027-01-05');
  assertEquals([(await db.path2Job(a.id))!.quote.totalCents, (await db.path2Job(a.id))!.eta], [33000, '2026-12-19']);
  assertEquals(await db.cancelPath2Offer(a.id), false);
  assertEquals((await db.path2Job(a.id))!.state, 'queued');
  // cancelled, then offered again
  await db.offerPath2(b.id, 4, quote(12000), '2026-12-30');
  assertEquals(await db.cancelPath2Offer(b.id), true);
  assertEquals((await db.path2Job(b.id))!.state, 'cancelled');
  await db.offerPath2(b.id, 5, quote(13000), '2026-12-31');
  assertEquals([(await db.path2Job(b.id))!.state, (await db.path2Job(b.id))!.quote.totalCents], ['offered', 13000]);
  assertEquals(db.orderEvents.filter((e) => e.kind === 'path2_offered').length, 4);
  assertEquals(db.orderEvents.filter((e) => e.kind === 'path2_cancelled').length, 1);
});

Deno.test('fake path2HoursAhead: the hours of every job with work left (queued, awaiting_first, in_progress, awaiting_second, finishing)', async () => {
  const db = createFakeDb(() => T0);
  assertEquals(await db.path2HoursAhead(), 0);
  const states = ['offered', 'queued', 'awaiting_first', 'in_progress', 'awaiting_second', 'finishing', 'complete', 'stopped', 'cancelled'];
  for (const [i, state] of states.entries()) {
    const o = await seedOrder(db, { number: 1100 + i });
    await db.offerPath2(o.id, i + 1, quote(10000, i + 1), '2026-12-20');
    db.path2Jobs.at(-1)!.state = state;
  }
  assertEquals(await db.path2HoursAhead(), 2 + 3 + 4 + 5 + 6);
});

Deno.test('createDb: offer_path2 and cancel_path2_offer rpc; path2_jobs reads', async () => {
  const calls: { path: string; search: string; body: unknown; method: string }[] = [];
  const job = {
    id: 9, order_id: 'o1', state: 'queued', quote: quote(26900), eta: '2026-12-18', first_session: null, second_session: 'cs_2',
  };
  const f = (async (input: Request | string, init?: RequestInit) => {
    const r = new Request(input, init);
    const u = new URL(r.url);
    calls.push({ path: u.pathname, search: decodeURIComponent(u.search), method: r.method, body: r.method === 'POST' ? await r.json() : null });
    if (u.pathname === '/rest/v1/rpc/offer_path2' || u.pathname === '/rest/v1/rpc/cancel_path2_offer') return Response.json(true);
    if (u.pathname === '/rest/v1/path2_jobs') {
      if (u.searchParams.has('order_id')) return Response.json([job]);
      return Response.json([{ quote: { hours: 6 } }, { quote: { hours: 2.5 } }, { quote: {} }]);
    }
    return Response.json(null);
  }) as unknown as typeof fetch;
  const db = createDb('https://proj.supabase.co', 'service-key', f);
  await db.offerPath2('o1', 3, quote(26900), '2026-12-18');
  assertEquals(await db.cancelPath2Offer('o1'), true);
  assertEquals(await db.path2Job('o1'), {
    id: 9, orderId: 'o1', state: 'queued', quote: quote(26900), eta: '2026-12-18', firstSession: null, secondSession: 'cs_2',
    firstPaidAt: null, secondPaidAt: null, halfway: null, appUrl: null, deliveredAt: null, stoppedAt: null, stoppedFrom: null,
  });
  assertEquals(await db.path2HoursAhead(), 8.5);
  const bodies = (name: string) => calls.filter((c) => c.path === `/rest/v1/rpc/${name}`).map((c) => c.body);
  assertEquals(bodies('offer_path2'), [{ p_order: 'o1', p_brief: 3, p_quote: quote(26900), p_eta: '2026-12-18' }]);
  assertEquals(bodies('cancel_path2_offer'), [{ p_order: 'o1' }]);
  const reads = calls.filter((c) => c.path === '/rest/v1/path2_jobs').map((c) => c.search);
  assert(reads[0]!.includes('order_id=eq.o1'), reads[0]);
  assert(reads[1]!.includes('state=in.(queued,awaiting_first,in_progress,awaiting_second,finishing)'), reads[1]);
});

// Plan 4a Task 7: the client chooses the full version (choose_full, 0030) and the first half's Checkout session
Deno.test('fake chooseFull mirrors choose_full: awaiting_first while a slot is free, queued when full, repeat answers the state', async () => {
  const db = createFakeDb(() => T0);
  const a = await seedOrder(db, { plan: 'basic' });
  assertEquals(await db.chooseFull(a.id), 'no_offer');
  await db.offerPath2(a.id, 1, quote(26900), '2026-12-18');
  assertEquals(await db.chooseFull(a.id), 'awaiting_first');
  assertEquals([a.stage, db.path2Jobs[0]!.state], ['full_build', 'awaiting_first']);
  assertEquals(await db.chooseFull(a.id), 'awaiting_first', 'a double tap answers the current state');
  assertEquals(db.orderEvents.filter((e) => e.kind === 'full_chosen').length, 1);
  // two jobs in progress fill the default two slots
  const b = await seedOrder(db, { plan: 'basic', number: 1002 });
  await db.offerPath2(b.id, 2, quote(26900), '2026-12-18');
  db.path2Jobs.at(-1)!.state = 'in_progress';
  const c = await seedOrder(db, { plan: 'basic', number: 1003 });
  await db.offerPath2(c.id, 3, quote(26900), '2026-12-18');
  assertEquals(await db.chooseFull(c.id), 'queued');
  const d = await seedOrder(db, { plan: 'basic', number: 1004, stage: 'approved' });
  assertEquals(await db.chooseFull(d.id), 'wrong_stage');
});

Deno.test('fake chooseFull mirrors choose_full (0033): busy while the $39 capture (or a release) is in flight, nothing written', async () => {
  const db = createFakeDb(() => T0);
  for (const [i, ps] of ['capturing', 'captured', 'releasing'].entries()) {
    const o = await seedOrder(db, { plan: 'basic', number: 1100 + i, payment_state: ps });
    await db.offerPath2(o.id, 10 + i, quote(26900), '2026-12-18');
    assertEquals(await db.chooseFull(o.id), 'busy', ps);
    assertEquals([o.stage, db.path2Jobs.at(-1)!.state], ['brief', 'offered']);
  }
  assertEquals(db.orderEvents.filter((e) => e.kind === 'full_chosen').length, 0);
  // a repeat after the choice went through still answers the job's state, whatever the release is doing
  const r = await seedOrder(db, { plan: 'basic', number: 1200 });
  await db.offerPath2(r.id, 20, quote(26900), '2026-12-18');
  assertEquals(await db.chooseFull(r.id), 'awaiting_first');
  r.payment_state = 'releasing';
  assertEquals(await db.chooseFull(r.id), 'awaiting_first');
});

Deno.test('fake setPath2Session: saves only over the session the caller saw, and only while the job waits on that half', async () => {
  const db = createFakeDb(() => T0);
  const a = await seedOrder(db);
  await db.offerPath2(a.id, 1, quote(26900), '2026-12-18');
  assertEquals(await db.setPath2Session(a.id, 'first', 'cs_a', null), false, 'offered: not waiting on the first half');
  db.path2Jobs.at(-1)!.state = 'awaiting_first';
  assertEquals(await db.setPath2Session(a.id, 'first', 'cs_a', null), true);
  assertEquals(await db.setPath2Session(a.id, 'first', 'cs_b', null), false);
  assertEquals((await db.path2Job(a.id))!.firstSession, 'cs_a');
  assertEquals(await db.setPath2Session(a.id, 'first', 'cs_c', 'cs_a'), true);
  assertEquals(await db.setPath2Session(a.id, 'second', 'cs_d', null), false, 'awaiting_first: not waiting on the second half');
  db.path2Jobs.at(-1)!.state = 'awaiting_second';
  assertEquals(await db.setPath2Session(a.id, 'second', 'cs_d', null), true);
  const j = (await db.path2Job(a.id))!;
  assertEquals([j.firstSession, j.secondSession], ['cs_c', 'cs_d']);
  // stopped (or cancelled) meanwhile: no new session is saved
  db.path2Jobs.at(-1)!.state = 'stopped';
  assertEquals(await db.setPath2Session(a.id, 'second', 'cs_e', 'cs_d'), false);
  assertEquals((await db.path2Job(a.id))!.secondSession, 'cs_d');
});

Deno.test('createDb: choose_full rpc; setPath2Session updates where the column still holds the old session', async () => {
  const calls: { path: string; search: string; body: unknown; method: string }[] = [];
  const f = (async (input: Request | string, init?: RequestInit) => {
    const r = new Request(input, init);
    const u = new URL(r.url);
    calls.push({ path: u.pathname, search: decodeURIComponent(u.search), method: r.method, body: ['POST', 'PATCH'].includes(r.method) ? await r.json() : null });
    if (u.pathname === '/rest/v1/rpc/choose_full') return Response.json('queued');
    if (u.pathname === '/rest/v1/path2_jobs') return Response.json(u.search.includes('cs_old') ? [] : [{ id: 9 }]);
    return Response.json(null);
  }) as unknown as typeof fetch;
  const db = createDb('https://proj.supabase.co', 'service-key', f);
  assertEquals(await db.chooseFull('o1'), 'queued');
  assertEquals(calls[0]!.body, { p_order: 'o1' });
  assertEquals(await db.setPath2Session('o1', 'first', 'cs_new', null), true);
  const patch = calls.at(-1)!;
  assertEquals([patch.method, (patch.body as Record<string, unknown>).first_session], ['PATCH', 'cs_new']);
  assert(patch.search.includes('order_id=eq.o1') && patch.search.includes('first_session=is.null'), patch.search);
  assert(patch.search.includes('state=eq.awaiting_first'), patch.search);
  assertEquals(await db.setPath2Session('o1', 'second', 'cs_new', 'cs_old'), false);
  assert(calls.at(-1)!.search.includes('second_session=eq.cs_old'), calls.at(-1)!.search);
  assert(calls.at(-1)!.search.includes('state=eq.awaiting_second'), calls.at(-1)!.search);
});

// Plan 4a Task 8: the owner moves the job along (0034) and the webhook records the halves
Deno.test('createDb: path2_start, path2_halfway, path2_stop, path2_deliver, path2_cancel, path2_paid rpc; path2Busy counts the slots in use; the job read', async () => {
  const calls: { path: string; search: string; body: unknown; method: string; prefer: string | null }[] = [];
  const f = (async (input: Request | string, init?: RequestInit) => {
    const r = new Request(input, init);
    const u = new URL(r.url);
    calls.push({ path: u.pathname, search: decodeURIComponent(u.search), method: r.method, prefer: r.headers.get('prefer'),
      body: r.method === 'POST' ? await r.json() : null });
    const answers: Record<string, string> = {
      '/rest/v1/rpc/path2_start': 'full', '/rest/v1/rpc/path2_halfway': 'sent', '/rest/v1/rpc/path2_stop': 'stopped',
      '/rest/v1/rpc/path2_deliver': 'delivered', '/rest/v1/rpc/path2_cancel': 'cancelled', '/rest/v1/rpc/path2_paid': 'mismatch',
    };
    if (answers[u.pathname]) return Response.json(answers[u.pathname]);
    if (u.pathname === '/rest/v1/path2_jobs' && r.method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-range': '*/3' } });
    if (u.pathname === '/rest/v1/path2_jobs') {
      return Response.json([{ id: 9, order_id: 'o1', state: 'awaiting_second', quote: quote(26900), eta: null, first_session: 'cs_1', second_session: null,
        first_paid_at: '2026-12-10T10:00:00+00:00', second_paid_at: null, halfway_preview: 'https://p.example.com', halfway_done: ['Home'],
        halfway_left: ['Settings'], halfway_at: '2026-12-11T10:00:00+00:00', app_url: null, delivered_at: null, stopped_at: null,
        stopped_from: null }]);
    }
    return Response.json(null);
  }) as unknown as typeof fetch;
  const db = createDb('https://proj.supabase.co', 'service-key', f);
  assertEquals(await db.path2Start('o1'), 'full');
  assertEquals(await db.path2Halfway('o1', { previewUrl: 'https://p.example.com', done: ['Home'], left: ['Settings'] }), 'sent');
  assertEquals(await db.path2Stop('o1', 'awaiting_second'), 'stopped');
  assertEquals(await db.path2Deliver('o1', 'https://app.example.com'), 'delivered');
  assertEquals(await db.path2Cancel('o1'), 'cancelled');
  assertEquals(await db.path2Paid('o1', 'first', 13500, 'cs_1'), 'mismatch');
  assertEquals(await db.path2Busy(), 3);
  const job = (await db.path2Job('o1'))!;
  assertEquals(job.firstPaidAt, '2026-12-10T10:00:00+00:00');
  assertEquals(job.halfway, { previewUrl: 'https://p.example.com', done: ['Home'], left: ['Settings'], at: '2026-12-11T10:00:00+00:00' });
  assertEquals([job.appUrl, job.deliveredAt, job.stoppedAt, job.stoppedFrom], [null, null, null, null]);
  const bodies = (name: string) => calls.filter((c) => c.path === `/rest/v1/rpc/${name}`).map((c) => c.body);
  assertEquals([bodies('path2_start'), bodies('path2_cancel')], [[{ p_order: 'o1' }], [{ p_order: 'o1' }]]);
  assertEquals(bodies('path2_stop'), [{ p_order: 'o1', p_from: 'awaiting_second' }]);
  assertEquals(bodies('path2_halfway'), [{ p_order: 'o1', p_preview: 'https://p.example.com', p_done: ['Home'], p_left: ['Settings'] }]);
  assertEquals(bodies('path2_deliver'), [{ p_order: 'o1', p_url: 'https://app.example.com' }]);
  assertEquals(bodies('path2_paid'), [{ p_order: 'o1', p_half: 'first', p_amount: 13500, p_session: 'cs_1' }]);
  const busy = calls.find((c) => c.method === 'HEAD')!;
  assert(busy.search.includes('state=in.(awaiting_first,in_progress,awaiting_second,finishing)'), busy.search);
  const read = calls.find((c) => c.path === '/rest/v1/path2_jobs' && c.method === 'GET')!;
  for (const col of ['first_paid_at', 'second_paid_at', 'halfway_preview', 'halfway_done', 'halfway_left', 'halfway_at', 'app_url', 'delivered_at', 'stopped_at',
    'stopped_from']) {
    assert(read.search.includes(col), col);
  }
});

Deno.test('fake path2Start mirrors path2_start: started under the slots, full at them, already, wrong_state, no_job', async () => {
  const db = createFakeDb(() => T0);
  const job = async (state: string, n: number) => {
    const o = await seedOrder(db, { number: n, stage: 'full_build' });
    await db.offerPath2(o.id, n, quote(26900), '2026-12-20');
    db.path2Jobs.at(-1)!.state = state;
    return o;
  };
  const a = await job('in_progress', 1);
  const b = await job('queued', 2);
  const c = await job('queued', 3);
  assertEquals(await db.path2Start(b.id), 'started');
  assertEquals(await db.path2Busy(), 2);
  assertEquals(await db.path2Start(c.id), 'full');
  assertEquals(await db.path2Start(b.id), 'already');
  assertEquals(await db.path2Start(a.id), 'wrong_state');
  assertEquals(await db.path2Start('nope'), 'no_job');
  assertEquals(db.orderEvents.filter((e) => e.kind === 'path2_started').length, 1);
});

// The halfway check (0038; pgTAP is the source of truth, the fake mirrors it)
const CHECK = { previewUrl: 'https://preview.example.com/a', done: ['Home', 'Log a plant'], left: ['Reminders'] };

Deno.test('fake path2Halfway mirrors path2_halfway: bad_input, sent (the check stored), already, wrong_state, no_job', async () => {
  const db = createFakeDb(() => T0);
  const o = await seedOrder(db, { stage: 'full_build' });
  await db.offerPath2(o.id, 1, quote(26900), '2026-12-20');
  db.path2Jobs.at(-1)!.state = 'in_progress';
  for (const bad of [
    { ...CHECK, previewUrl: 'http://preview.example.com' }, { ...CHECK, previewUrl: `https://x.example.com/${'a'.repeat(480)}` },
    { ...CHECK, previewUrl: 'https://a b' }, { ...CHECK, done: [] }, { ...CHECK, left: Array.from({ length: 11 }, (_, i) => `${i}`) },
    { ...CHECK, done: ['Home', 'x'.repeat(161)] }, { ...CHECK, left: ['  '] },
  ]) assertEquals(await db.path2Halfway(o.id, bad), 'bad_input', JSON.stringify(bad).slice(0, 60));
  assertEquals(db.path2Jobs.at(-1)!.state, 'in_progress');
  assertEquals(await db.path2Halfway(o.id, CHECK), 'sent');
  const j = (await db.path2Job(o.id))!;
  assertEquals([j.state, j.halfway], ['awaiting_second', { ...CHECK, at: T0.toISOString() }]);
  assertEquals(await db.path2Halfway(o.id, { ...CHECK, previewUrl: 'https://other.example.com' }), 'already');
  assertEquals((await db.path2Job(o.id))!.halfway!.previewUrl, CHECK.previewUrl);
  assertEquals(db.orderEvents.filter((e) => e.kind === 'path2_halfway').length, 1);
  const q = await seedOrder(db, { number: 1002, stage: 'full_build' });
  await db.offerPath2(q.id, 2, quote(26900), '2026-12-20');
  db.path2Jobs.at(-1)!.state = 'queued';
  assertEquals(await db.path2Halfway(q.id, CHECK), 'wrong_state');
  assertEquals(await db.path2Halfway('nope', CHECK), 'no_job');
});

Deno.test('fake path2Stop mirrors path2_stop: any point after the start -> stopped (stopped_from kept), stage complete; a payment after it is wrong_state', async () => {
  const db = createFakeDb(() => T0);
  const due = quote(26900).totalCents - quote(26900).halfCents;
  let n = 1000;
  for (const from of ['in_progress', 'awaiting_second', 'finishing']) {
    const o = await seedOrder(db, { number: n++, stage: 'full_build' });
    await db.offerPath2(o.id, 1, quote(26900), '2026-12-20');
    db.path2Jobs.at(-1)!.state = from;
    assertEquals(await db.path2Stop(o.id, from), 'stopped', from);
    const j = (await db.path2Job(o.id))!;
    assertEquals([j.state, j.stoppedAt, j.stoppedFrom, o.stage], ['stopped', T0.toISOString(), from, 'complete']);
    assertEquals(db.orderEvents.filter((e) => e.order_id === o.id && e.kind === 'path2_stopped').map((e) => [e.detail.by, e.detail.from]),
      [['client', from]]);
    assertEquals(await db.path2Stop(o.id, from), 'already');
    assertEquals(db.orderEvents.filter((e) => e.order_id === o.id && e.kind === 'path2_stopped').length, 1);
    assertEquals(await db.path2Paid(o.id, 'second', due, 'cs_late'), 'wrong_state');
    assertEquals([(await db.path2Job(o.id))!.state, o.stage], ['stopped', 'complete']);
  }
  for (const before of ['offered', 'queued', 'awaiting_first', 'complete', 'cancelled']) {
    const o = await seedOrder(db, { number: n++, stage: 'full_build' });
    await db.offerPath2(o.id, 1, quote(26900), '2026-12-20');
    db.path2Jobs.at(-1)!.state = before;
    assertEquals(await db.path2Stop(o.id, before), 'wrong_state', before);
    assertEquals([(await db.path2Job(o.id))!.state, o.stage], [before, 'full_build']);
  }
  assertEquals(await db.path2Stop('nope', 'in_progress'), 'no_job');
});

Deno.test('fake path2Stop mirrors path2_stop: a state other than the one the page showed is changed, nothing written', async () => {
  const db = createFakeDb(() => T0);
  const o = await seedOrder(db, { stage: 'full_build' });
  await db.offerPath2(o.id, 1, quote(26900), '2026-12-20');
  // the pay-vs-stop race: the second half was paid (finishing) while the page still showed the halfway check
  db.path2Jobs.at(-1)!.state = 'finishing';
  for (const shown of ['awaiting_second', 'in_progress', null]) {
    assertEquals(await db.path2Stop(o.id, shown as string), 'changed', String(shown));
  }
  assertEquals([(await db.path2Job(o.id))!.state, o.stage], ['finishing', 'full_build']);
  assertEquals(db.orderEvents.filter((e) => e.kind === 'path2_stopped').length, 0);
  // delivered while the page showed finishing: changed too (not wrong_state), so the page refreshes
  db.path2Jobs.at(-1)!.state = 'complete';
  assertEquals(await db.path2Stop(o.id, 'finishing'), 'changed');
});

Deno.test('fake path2Paid: the second half -> finishing (stage stays full_build); finishing takes a slot; path2Deliver -> complete', async () => {
  const db = createFakeDb(() => T0);
  const o = await seedOrder(db, { stage: 'full_build' });
  await db.offerPath2(o.id, 1, quote(26900), '2026-12-20');
  db.path2Jobs.at(-1)!.state = 'awaiting_second';
  const due = quote(26900).totalCents - quote(26900).halfCents;
  assertEquals(await db.path2Paid(o.id, 'second', due, 'cs_2'), 'paid');
  assertEquals([(await db.path2Job(o.id))!.state, o.stage], ['finishing', 'full_build']);
  assertEquals(await db.path2Busy(), 1);
  // the slots: one taken by the finishing job, so with 1 slot a queued job cannot start
  db.ownerSettings.path2.slots = 1;
  const q = await seedOrder(db, { number: 1002, stage: 'full_build' });
  await db.offerPath2(q.id, 2, quote(26900), '2026-12-20');
  db.path2Jobs.at(-1)!.state = 'queued';
  assertEquals(await db.path2Start(q.id), 'full');
  // deliver
  assertEquals(await db.path2Deliver(o.id, 'http://app.example.com'), 'bad_input');
  assertEquals(await db.path2Deliver(q.id, 'https://app.example.com'), 'wrong_state');
  assertEquals(await db.path2Deliver(o.id, 'https://app.example.com/o'), 'delivered');
  const j = (await db.path2Job(o.id))!;
  assertEquals([j.state, j.appUrl, j.deliveredAt, o.stage], ['complete', 'https://app.example.com/o', T0.toISOString(), 'complete']);
  assertEquals(await db.path2Deliver(o.id, 'https://app.example.com/other'), 'already');
  assertEquals(db.orderEvents.filter((e) => e.kind === 'path2_delivered').length, 1);
  assertEquals(await db.path2Deliver('nope', 'https://app.example.com'), 'no_job');
  // complete frees the slot
  assertEquals(await db.path2Start(q.id), 'started');
});
