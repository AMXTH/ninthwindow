import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createDb, createFakeDb, type BriefDeck, type BriefDraftRow, type DraftResult } from './db.ts';
import { seedOrder } from './orderTestKit.ts';

// 0029: brief drafts, example briefs, the preview add-on and sketch builds (the fake mirrors the SQL; pgTAP is the source of truth)
const DECK: BriefDeck = {
  headline: 'Water your plants on time', pitch: 'A calm phone app that tells you which plant is thirsty today.',
  why: 'You forget to water and plants suffer.', success: ['You never miss a watering', 'Every plant looks healthy', 'Checking takes seconds'],
  goals: ['See what to water today', 'Mark a plant as watered'], notNow: ['Sharing with friends'],
  failure: ['You still forget', 'The list is confusing'], steps: [{ title: 'Add plants', text: 'Add each plant once.' },
    { title: 'See today', text: 'The home screen shows what is thirsty.' }, { title: 'Water', text: 'Tap a plant when you water it.' }],
  screens: ['Today', 'Plants'],
};
const DRAFT: DraftResult = { brief: '# Plant app', buildPlan: '## Screens', fit: 'trimmed', fitNote: 'Trimmed: sharing', title: 'Plant pal', model: 'claude-opus-5-5',
  estimateHours: 12, suggestions: [], deck: DECK };

async function setup(over = {}) {
  let t = new Date('2026-12-12T10:00:00Z');
  const clock = { set: (iso: string) => { t = new Date(iso); } };
  const db = createFakeDb(() => t);
  const o = await seedOrder(db, { stage: 'submitted', payment_state: 'fee_paid', ...over });
  return { db, o, clock };
}

Deno.test('queueBriefDraft: automatic twice is busy with draft 1; Redraft busy while open; limit at 5; wrong_stage, not_found', async () => {
  const { db, o } = await setup();
  const q1 = await db.queueBriefDraft(o.id, null);
  assertEquals(q1.outcome, 'queued');
  assertEquals(await db.queueBriefDraft(o.id, null), { outcome: 'busy', draftId: q1.draftId });
  assertEquals(await db.queueBriefDraft(o.id, 'simpler'), { outcome: 'busy', draftId: q1.draftId });
  assertEquals(await db.claimBriefDraft(q1.draftId!), true);
  assertEquals(await db.claimBriefDraft(q1.draftId!), false);
  assertEquals((await db.queueBriefDraft(o.id, 'simpler')).outcome, 'busy');
  assertEquals(await db.finishBriefDraft(q1.draftId!, DRAFT), 'alert');
  for (let n = 2; n <= 5; n++) {
    const q = await db.queueBriefDraft(o.id, `again ${n}`);
    assertEquals(q.outcome, 'queued');
    assertEquals(await db.queueBriefDraft(o.id, null), { outcome: 'busy', draftId: q1.draftId });
    await db.claimBriefDraft(q.draftId!);
    await db.finishBriefDraft(q.draftId!, { error: 'claude_refusal', model: 'claude-opus-5-5' });
  }
  assertEquals(await db.queueBriefDraft(o.id, 'one more'), { outcome: 'limit', draftId: null });
  assertEquals((await db.latestBriefDrafts(o.id, 5)).map((d) => `${d.n}:${d.status}`), ['5:failed', '4:failed', '3:failed', '2:failed', '1:ready']);
  assertEquals((await db.latestBriefDrafts(o.id, 2)).map((d) => d.owner_note), ['again 5', 'again 4']);
  assertEquals(db.orderEvents.filter((e) => e.kind === 'draft_queued').length, 5);
  o.stage = 'approved';
  assertEquals(await db.queueBriefDraft(o.id, null), { outcome: 'wrong_stage', draftId: null });
  assertEquals(await db.queueBriefDraft(crypto.randomUUID(), null), { outcome: 'not_found', draftId: null });
});

Deno.test('finishBriefDraft stores the draft; quiet after a brief was sent or a decline (Review Focus 4); already when not running', async () => {
  const { db, o } = await setup({ payment_state: 'held' });
  const id = (await db.queueBriefDraft(o.id, null)).draftId!;
  assertEquals(await db.finishBriefDraft(id, DRAFT), 'already');
  await db.claimBriefDraft(id);
  assertEquals((await db.sendBrief({ orderId: o.id, expectedVersion: 0, markdown: '# Mine', pdfPath: 'p', force: false })).outcome, 'sent');
  assertEquals(await db.finishBriefDraft(id, DRAFT), 'quiet');
  const d = (await db.getBriefDraft(id))!;
  assertEquals([d.status, d.brief_md, d.build_plan, d.fit, d.fit_note, d.title, d.model, d.attempts],
    ['ready', '# Plant app', '## Screens', 'trimmed', 'Trimmed: sharing', 'Plant pal', 'claude-opus-5-5', 1]);
  assertEquals([d.estimate_hours, d.suggestions], [12, []]);
  assertEquals(db.orderEvents.find((e) => e.kind === 'draft_ready')!.detail, { draft: id, n: 1, fit: 'trimmed', model: 'claude-opus-5-5' });

  const s2 = await setup({ stage: 'brief', payment_state: 'held', app_slug: 'nw-dddddddddd' });
  const id2 = (await s2.db.queueBriefDraft(s2.o.id, 'redo')).draftId!;
  await s2.db.claimBriefDraft(id2);
  assertEquals((await s2.db.claimDecline(s2.o.id))!.newState, 'releasing');
  assertEquals(await s2.db.finishBriefDraft(id2, { error: 'timeout', model: 'claude-opus-5-5' }), 'quiet');
  assertEquals([(await s2.db.getBriefDraft(id2))!.status, (await s2.db.getBriefDraft(id2))!.error_code], ['failed', 'timeout']);
  // R6: the decline queued the clean-up of the slug
  assertEquals((await s2.db.getCleanupBySlug('nw-dddddddddd'))?.reason, 'declined');
  assertEquals(await s2.db.getBriefDraft(999), null);
});

Deno.test('sendBrief records a draft of the same order only', async () => {
  const { db, o } = await setup({ payment_state: 'held' });
  const other = await seedOrder(db, { stage: 'submitted', payment_state: 'held', number: 1002 });
  const mine = (await db.queueBriefDraft(o.id, null)).draftId!;
  const theirs = (await db.queueBriefDraft(other.id, null)).draftId!;
  await db.sendBrief({ orderId: o.id, expectedVersion: 0, markdown: '# a', pdfPath: 'p1', force: false, draftId: mine });
  await db.sendBrief({ orderId: other.id, expectedVersion: 0, markdown: '# b', pdfPath: 'p2', force: false, draftId: mine });
  assertEquals((await db.listBriefs(o.id)).map((b) => [b.draft_id, b.example]), [[mine, false]]);
  assertEquals((await db.listBriefs(other.id)).map((b) => b.draft_id), [null]);
  assert(theirs !== mine);
});

Deno.test('staleBriefDrafts: retries a stuck draft once, then fails it', async () => {
  const { db, o, clock } = await setup();
  const id = (await db.queueBriefDraft(o.id, null)).draftId!;
  await db.claimBriefDraft(id);
  clock.set('2026-12-12T10:10:00Z');
  assertEquals(await db.staleBriefDrafts(), []);
  clock.set('2026-12-12T10:20:00Z');
  assertEquals(await db.staleBriefDrafts(), [{ id, orderId: o.id, attempts: 1, failed: false, alert: false }]);
  assertEquals((await db.getBriefDraft(id))!.status, 'queued');
  assertEquals(await db.staleBriefDrafts(), []);
  assertEquals(await db.claimBriefDraft(id), true);
  assertEquals((await db.getBriefDraft(id))!.attempts, 2);
  clock.set('2026-12-12T10:40:00Z');
  assertEquals(await db.staleBriefDrafts(), [{ id, orderId: o.id, attempts: 2, failed: true, alert: true }]);
  const d = (await db.getBriefDraft(id))!;
  assertEquals([d.status, d.error_code], ['failed', 'stale']);
  assertEquals(db.orderEvents.filter((e) => e.kind === 'draft_failed').map((e) => e.detail.error), ['stale']);
});

Deno.test('staleBriefDrafts: a draft never claimed is re-kicked once, then failed whatever its attempts', async () => {
  const { db, o, clock } = await setup();
  const id = (await db.queueBriefDraft(o.id, null)).draftId!;
  clock.set('2026-12-12T10:20:00Z');
  assertEquals(await db.staleBriefDrafts(), [{ id, orderId: o.id, attempts: 0, failed: false, alert: false }]);
  assertEquals((await db.getBriefDraft(id))!.status, 'queued');
  clock.set('2026-12-12T10:40:00Z');
  assertEquals(await db.staleBriefDrafts(), [{ id, orderId: o.id, attempts: 0, failed: true, alert: true }]);
  const d = (await db.getBriefDraft(id))!;
  assertEquals([d.status, d.error_code, d.attempts], ['failed', 'stale', 0]);
  assertEquals(db.orderEvents.filter((e) => e.kind === 'draft_failed').map((e) => e.detail.error), ['stale']);
  assertEquals(await db.staleBriefDrafts(), []);
});

Deno.test('sketch builds: no_preview, no_plan, wrong_stage, started (stage kept), busy, sketch_ready, limit', async () => {
  const { db, o } = await setup({ build_plan: 'Plan' });
  assertEquals((await db.startBuild(o.id, 'sketch', 'owner', null)).outcome, 'no_preview');
  o.add_preview = true;
  o.build_plan = ' ';
  assertEquals((await db.startBuild(o.id, 'sketch', 'owner', null)).outcome, 'no_plan');
  o.build_plan = 'Plan';
  const b1 = await db.startBuild(o.id, 'sketch', 'owner', 'look');
  assertEquals(b1.outcome, 'started');
  assertEquals(o.stage, 'submitted');
  const slug = o.app_slug;
  assert(/^nw-[a-z]{10}$/.test(slug!));
  assertEquals((await db.startBuild(o.id, 'sketch', 'owner', null)).outcome, 'busy');
  assertEquals(await db.finishBuild(b1.buildId!, { ok: true, previewUrl: 'https://sketch.x.pages.dev', commit: 'c', summary: 's' }), 'sketch_ready');
  assertEquals([o.stage, o.sketch_url, o.preview_url ?? null], ['submitted', 'https://sketch.x.pages.dev', null]);
  const b2 = (await db.startBuild(o.id, 'sketch', 'owner', null)).buildId!;
  assertEquals(await db.finishBuild(b2, { ok: false, previewUrl: null, commit: null, summary: 'boom' }), 'reverted');
  assertEquals([o.stage, o.app_slug, o.sketch_url], ['submitted', slug, 'https://sketch.x.pages.dev']);
  const b3 = (await db.startBuild(o.id, 'sketch', 'owner', null)).buildId!;
  o.stage = 'approved';
  assertEquals(await db.finishBuild(b3, { ok: true, previewUrl: 'https://late', commit: 'c', summary: 's' }), 'already');
  assertEquals(o.sketch_url, 'https://sketch.x.pages.dev');
  assertEquals((await db.startBuild(o.id, 'sketch', 'owner', null)).outcome, 'wrong_stage');
  o.stage = 'brief';
  assertEquals((await db.startBuild(o.id, 'sketch', 'owner', null)).outcome, 'limit');
  assertEquals(db.orderEvents.filter((e) => e.kind.startsWith('sketch_')).map((e) => e.kind), ['sketch_ok', 'sketch_failed']);
});

Deno.test('examples and preview refunds', async () => {
  const { db, o } = await setup({ stage: 'brief', build_plan: 'plan a', add_preview: true, brief_version: 1 });
  db.briefs.push(
    { id: 1, order_id: o.id, version: 1, markdown: '# old', pdf_path: 'p1', counted: false, created_at: '2026-12-10T10:00:00.000Z' },
    { id: 2, order_id: o.id, version: 2, markdown: '# new', pdf_path: 'p2', counted: true, created_at: '2026-12-11T10:00:00.000Z' },
    { id: 3, order_id: o.id, version: 3, markdown: null, pdf_path: 'p3', counted: true, created_at: '2026-12-12T09:00:00.000Z' },
  );
  assertEquals(await db.setBriefExample(1, true), true);
  assertEquals(await db.setBriefExample(2, true), true);
  assertEquals(await db.setBriefExample(3, true), false);
  assertEquals(await db.setBriefExample(9, true), false);
  assertEquals(await db.exampleBriefs(3), [
    { markdown: '# new', build_plan: 'plan a', first_name: o.first_name }, { markdown: '# old', build_plan: 'plan a', first_name: o.first_name },
  ]);
  assertEquals(await db.exampleBriefs(1), [{ markdown: '# new', build_plan: 'plan a', first_name: o.first_name }]);
  await db.setBriefExample(2, false);
  assertEquals((await db.exampleBriefs(3)).map((e) => e.markdown), ['# old']);

  assertEquals(await db.setPreviewRefund(o.id, 'refunded'), false);
  assertEquals(await db.setPreviewRefund(o.id, 'owed'), true);
  assertEquals(await db.setPreviewRefund(o.id, 'owed'), false);
  assertEquals(await db.setPreviewRefund(o.id, 'refunded'), true);
  assertEquals(o.preview_refund, 'refunded');
  const sent = await seedOrder(db, { add_preview: true, sketch_url: 'https://s', brief_version: 1 });
  assertEquals(await db.setPreviewRefund(sent.id, 'owed'), false);
  const none = await seedOrder(db, { add_preview: false });
  assertEquals(await db.setPreviewRefund(none.id, 'owed'), false);
});

Deno.test('closeForClient and closeBriefOnly queue the clean-up of a slug (R6)', async () => {
  const { db, o } = await setup({ stage: 'brief', payment_state: 'held', app_slug: 'nw-eeeeeeeeee' });
  assert(await db.closeForClient(o.id));
  assertEquals((await db.getCleanupBySlug('nw-eeeeeeeeee'))?.reason, 'declined');
  const b = await seedOrder(db, {
    stage: 'brief', payment_state: 'hold_expired', app_slug: 'nw-ffffffffff', second_chance_until: '2026-12-12T09:00:00.000Z',
  });
  assertEquals(await db.closeBriefOnly(b.id), true);
  assertEquals((await db.getCleanupBySlug('nw-ffffffffff'))?.reason, 'declined');
  const c = await seedOrder(db, { stage: 'brief', payment_state: 'held' });
  await db.claimDecline(c.id);
  assertEquals(db.cleanups.length, 2);
});

Deno.test('createDb: draft and preview rpc names, arguments and row mapping', async () => {
  const calls: { path: string; search: string; body: unknown }[] = [];
  const row: BriefDraftRow = {
    id: 7, order_id: 'o1', n: 2, status: 'ready', brief_md: '# B', build_plan: '## P', fit: 'fits', fit_note: 'Fits', title: 'T',
    owner_note: 'simpler', model: 'claude-opus-5-5', error_code: null, attempts: 1, created_at: 'c', started_at: 's', finished_at: 'f',
    estimate_hours: 8, suggestions: ['**A**: b', '**C**: d'], deck: DECK,
    mockup_status: 'none', mockup_build_id: null, mockup_pdf_path: null, mockup_shots: null, mockup_theme: null,
  };
  const replies: Record<string, unknown> = {
    queue_brief_draft: [{ outcome: 'busy', draft_id: 7 }],
    claim_brief_draft: true,
    finish_brief_draft: 'alert',
    stale_brief_drafts: [{ id: 7, order_id: 'o1', attempts: 1, failed: false, alert: false }, { id: 8, order_id: 'o2', attempts: 0, failed: true, alert: true }],
    set_brief_example: true,
    example_briefs: [{ markdown: '# B', build_plan: '## P', first_name: 'Ann' }, { markdown: '# C', build_plan: '', first_name: null }],
    set_preview_refund: false,
    send_brief: [{ outcome: 'sent', version: 1, changes: 0 }],
    brief_drafts: [row],
  };
  const f = (async (input: Request | string, init?: RequestInit) => {
    const r = new Request(input, init);
    const u = new URL(r.url);
    calls.push({ path: u.pathname, search: u.search, body: r.method === 'POST' ? await r.json() : null });
    const reply = replies[u.pathname.split('/').at(-1)!] ?? null;
    // a single-row read (maybeSingle) asks for an object
    if (u.pathname === '/rest/v1/brief_drafts' && r.headers.get('accept')?.includes('vnd.pgrst.object')) return Response.json(row);
    return Response.json(reply);
  }) as unknown as typeof fetch;
  const db = createDb('https://proj.supabase.co', 'service-key', f);
  assertEquals(await db.queueBriefDraft('o1', null), { outcome: 'busy', draftId: 7 });
  assertEquals(await db.claimBriefDraft(7), true);
  assertEquals(await db.finishBriefDraft(7, DRAFT), 'alert');
  assertEquals(await db.finishBriefDraft(7, { error: 'claude_refusal', model: 'claude-sonnet-5-5' }), 'alert');
  assertEquals(await db.staleBriefDrafts(), [{ id: 7, orderId: 'o1', attempts: 1, failed: false, alert: false }, { id: 8, orderId: 'o2', attempts: 0, failed: true, alert: true }]);
  assertEquals(await db.setBriefExample(3, true), true);
  assertEquals(await db.exampleBriefs(3), [{ markdown: '# B', build_plan: '## P', first_name: 'Ann' }, { markdown: '# C', build_plan: '', first_name: null }]);
  assertEquals(await db.setPreviewRefund('o1', 'owed'), false);
  assertEquals(await db.latestBriefDrafts('o1', 5), [row]);
  assertEquals(await db.getBriefDraft(7), row);
  await db.sendBrief({ orderId: 'o1', expectedVersion: 0, markdown: '# B', pdfPath: 'p', force: false, draftId: 7 });
  await db.sendBrief({ orderId: 'o1', expectedVersion: 1, markdown: '# B', pdfPath: 'p', force: false });
  const bodies = (name: string) => calls.filter((c) => c.path === `/rest/v1/rpc/${name}`).map((c) => c.body);
  assertEquals(bodies('queue_brief_draft'), [{ p_order: 'o1', p_note: null }]);
  assertEquals(bodies('claim_brief_draft'), [{ p_id: 7 }]);
  assertEquals(bodies('finish_brief_draft'), [
    { p_id: 7, p_ok: true, p_brief: '# Plant app', p_plan: '## Screens', p_fit: 'trimmed', p_fit_note: 'Trimmed: sharing', p_title: 'Plant pal', p_model: 'claude-opus-5-5', p_error: null,
      p_estimate_hours: 12, p_suggestions: [], p_deck: DECK },
    { p_id: 7, p_ok: false, p_brief: null, p_plan: null, p_fit: null, p_fit_note: null, p_title: null, p_model: 'claude-sonnet-5-5', p_error: 'claude_refusal',
      p_estimate_hours: null, p_suggestions: null, p_deck: null },
  ]);
  assertEquals(bodies('stale_brief_drafts'), [{}]);
  assertEquals(bodies('set_brief_example'), [{ p_brief: 3, p_on: true }]);
  assertEquals(bodies('example_briefs'), [{ p_limit: 3 }]);
  assertEquals(bodies('set_preview_refund'), [{ p_order: 'o1', p_state: 'owed' }]);
  assertEquals(bodies('send_brief').map((b) => (b as { p_draft: unknown }).p_draft), [7, null]);
  const reads = calls.filter((c) => c.path === '/rest/v1/brief_drafts').map((c) => decodeURIComponent(c.search));
  assert(reads[0].includes('order_id=eq.o1') && reads[0].includes('order=n.desc') && reads[0].includes('limit=5'), reads[0]);
  assert(reads[1].includes('id=eq.7'), reads[1]);
  assert(reads[1].includes('estimate_hours') && reads[1].includes('suggestions') && reads[1].includes('deck'), reads[1]);
});

Deno.test('claimBriefDraft and staleBriefDrafts fail a draft nobody needs (declined, or a brief sent): not_needed, no alert', async () => {
  const { db, o, clock } = await setup({ stage: 'brief', payment_state: 'held' });
  const id = (await db.queueBriefDraft(o.id, 'redo')).draftId!;
  await db.claimDecline(o.id);
  assertEquals(await db.claimBriefDraft(id), false);
  const d = (await db.getBriefDraft(id))!;
  assertEquals([d.status, d.error_code, d.attempts], ['failed', 'not_needed', 0]);
  assertEquals(db.orderEvents.filter((e) => e.kind === 'draft_failed').map((e) => e.detail.error), ['not_needed']);

  const s = await seedOrder(db, { stage: 'submitted', payment_state: 'held', number: 1002 });
  const sid = (await db.queueBriefDraft(s.id, null)).draftId!;
  clock.set('2026-12-12T10:01:00Z');
  await db.sendBrief({ orderId: s.id, expectedVersion: 0, markdown: '# By hand', pdfPath: 'p', force: false });
  assertEquals(await db.claimBriefDraft(sid), false);
  assertEquals((await db.getBriefDraft(sid))!.error_code, 'not_needed');

  // stale: a queued draft of an order declined meanwhile is failed, not re-kicked, and does not alert
  const t = await seedOrder(db, { stage: 'brief', payment_state: 'held', number: 1003 });
  const tid = (await db.queueBriefDraft(t.id, 'again')).draftId!;
  await db.claimDecline(t.id);
  clock.set('2026-12-12T10:30:00Z');
  assertEquals(await db.staleBriefDrafts(), [{ id: tid, orderId: t.id, attempts: 0, failed: true, alert: false }]);
  assertEquals([(await db.getBriefDraft(tid))!.status, (await db.getBriefDraft(tid))!.error_code], ['failed', 'not_needed']);
  assertEquals(await db.staleBriefDrafts(), []);
});

Deno.test('a clean-up waits while the order has a build open (a sketch running past a decline)', async () => {
  const { db, o } = await setup({ stage: 'brief', payment_state: 'held', add_preview: true, build_plan: 'plan' });
  const b = await db.startBuild(o.id, 'sketch', 'owner', null);
  assertEquals(b.outcome, 'started');
  await db.claimDecline(o.id);
  const slug = (await db.getOrder(o.id))!.app_slug!;
  const c = (await db.getCleanupBySlug(slug))!;
  assertEquals(c.status, 'pending');
  assertEquals(await db.cleanupsDue(), []);
  assertEquals(await db.claimCleanup(c.id), false);
  assertEquals(await db.finishBuild(b.buildId!, { ok: true, previewUrl: 'https://late', commit: 'c', summary: 's' }), 'already');
  assertEquals((await db.cleanupsDue()).map((x) => x.slug), [slug]);
  assertEquals(await db.claimCleanup(c.id), true);
});
