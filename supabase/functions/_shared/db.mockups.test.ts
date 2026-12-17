import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { createDb, createFakeDb, type BriefDeck, type DraftResult } from './db.ts';
import type { MockupTheme } from './mockup.ts';
import { seedOrder } from './orderTestKit.ts';

// 0040 (task M2): mockup builds. The fake mirrors the SQL branch for branch; pgTAP (0040_brief_mockups.test.sql) is the
// source of truth.
const DECK: BriefDeck = {
  headline: 'Water your plants on time', pitch: 'A calm phone app that tells you which plant is thirsty today.',
  why: 'You forget to water.', success: ['Never miss', 'Healthy plants', 'Fast checks'], goals: ['See today', 'Mark watered'], notNow: [],
  failure: ['Still forget', 'Confusing'], steps: [{ title: 'Add', text: 'Add plants.' }, { title: 'See', text: 'See today.' },
    { title: 'Water', text: 'Tap when watered.' }],
  screens: ['Today', 'Plants'],
};
const DRAFT: DraftResult = { brief: '# Plant app', buildPlan: '## Screens', fit: 'fits', fitNote: 'Fits', title: 'Plant pal', model: 'claude-opus-5-5',
  estimateHours: 8, suggestions: [], deck: DECK };
const THEME: MockupTheme = { bg: '#f7f3ea', surface: '#ffffff', text: '#1d2b1f', muted: '#6b7a6d', accent: '#2e7d4f', font: 'system-rounded' };
const NONE = { ok: true, previewUrl: null, commit: 'sha', summary: 'ok' };
const FAIL = { ok: false, previewUrl: null, commit: null, summary: 'bad_mockup' };
const mockup = (prefix: string, shots = 2) => ({
  pdf: `${prefix}/brief.pdf`, shots: Array.from({ length: shots }, (_, i) => `${prefix}/shot-${i + 1}.png`), theme: THEME,
});

async function setup(over = {}) {
  let t = new Date('2026-12-16T10:00:00Z');
  const clock = { set: (iso: string) => { t = new Date(iso); } };
  const db = createFakeDb(() => t);
  const o = await seedOrder(db, { plan: 'basic', stage: 'submitted', payment_state: 'held', ...over });
  return { db, o, clock };
}

/** A finished draft (a Redraft note when `note` is given); deck null drops the deck. */
async function readyDraft(db: ReturnType<typeof createFakeDb>, orderId: string, note: string | null = null, deck: BriefDeck | null = DECK) {
  const id = (await db.queueBriefDraft(orderId, note)).draftId!;
  await db.claimBriefDraft(id);
  await db.finishBriefDraft(id, { ...DRAFT, deck: deck as BriefDeck });
  if (deck === null) db.briefDrafts.find((d) => d.id === id)!.deck = null;
  return id;
}

Deno.test('startBuild mockup: not_found, wrong_stage, no_draft for each reason, nothing opened', async () => {
  const { db, o } = await setup();
  const d1 = await readyDraft(db, o.id);
  assertEquals((await db.getBriefDraft(d1))!.mockup_status, 'none');
  assertEquals(await db.startBuild(crypto.randomUUID(), 'mockup', 'auto', null, d1), { outcome: 'not_found', buildId: null });
  o.stage = 'brief';
  assertEquals((await db.startBuild(o.id, 'mockup', 'auto', null, d1)).outcome, 'wrong_stage');
  o.stage = 'submitted';
  o.plan = 'two_weeks';
  assertEquals((await db.startBuild(o.id, 'mockup', 'auto', null, d1)).outcome, 'wrong_plan', 'mockups only for $39 orders');
  o.plan = 'basic';
  assertEquals((await db.startBuild(o.id, 'mockup', 'auto', null)).outcome, 'no_draft');
  const other = await seedOrder(db, { plan: 'basic', stage: 'submitted', number: 1002 });
  const od = await readyDraft(db, other.id);
  assertEquals((await db.startBuild(o.id, 'mockup', 'auto', null, od)).outcome, 'no_draft', "another order's draft");
  // a Redraft still running: the ready draft 1 is not the newest, and the newest is not ready
  const d2 = (await db.queueBriefDraft(o.id, 'simpler')).draftId!;
  await db.claimBriefDraft(d2);
  assertEquals((await db.startBuild(o.id, 'mockup', 'auto', null, d1)).outcome, 'no_draft', 'not the newest');
  assertEquals((await db.startBuild(o.id, 'mockup', 'auto', null, d2)).outcome, 'no_draft', 'the newest is not ready');
  // the newest draft has no deck (made before 0040)
  const n = await seedOrder(db, { plan: 'basic', stage: 'submitted', number: 1003 });
  const nd = await readyDraft(db, n.id, null, null);
  assertEquals((await db.startBuild(n.id, 'mockup', 'auto', null, nd)).outcome, 'no_draft', 'no deck');
  assertEquals(db.builds.length, 0);
  assertEquals(o.app_slug ?? null, null);
});

Deno.test('startBuild mockup: started (stage kept, slug once, draft running), busy; finish ok: mockup_ready on the draft only', async () => {
  const { db, o } = await setup();
  const d1 = await readyDraft(db, o.id);
  const r = await db.startBuild(o.id, 'mockup', 'auto', null, d1);
  assertEquals(r.outcome, 'started');
  assertEquals(o.stage, 'submitted');
  assert(/^nw-[a-z]{10}$/.test(o.app_slug!));
  const b = (await db.getBuild(r.buildId!))!;
  assertEquals([b.kind, b.draft_id, b.from_stage, b.status, b.started_by], ['mockup', d1, 'submitted', 'starting', 'auto']);
  let d = (await db.getBriefDraft(d1))!;
  assertEquals([d.mockup_status, d.mockup_build_id], ['running', r.buildId]);
  assertEquals((await db.startBuild(o.id, 'mockup', 'owner', null, d1)).outcome, 'busy');
  assertEquals(db.orderEvents.filter((e) => e.kind === 'build_started').map((e) => e.detail),
    [{ build: r.buildId, kind: 'mockup', by: 'auto', purpose: null, rounds: [], draft: d1 }]);

  const m = mockup(`${o.id}/d${d1}-b${r.buildId}`);
  assertEquals(await db.finishBuild(r.buildId!, { ...NONE, mockup: m }), 'mockup_ready');
  d = (await db.getBriefDraft(d1))!;
  assertEquals([d.mockup_status, d.mockup_pdf_path, d.mockup_shots, d.mockup_theme], ['ready', m.pdf, m.shots, THEME]);
  assertEquals([o.stage, o.sketch_url ?? null, o.preview_url ?? null], ['submitted', null, null]);
  assertEquals((await db.getBuild(r.buildId!))!.status, 'ok');
  assertEquals(db.orderEvents.filter((e) => ['mockup_ok', 'mockup_failed', 'build_ok', 'build_failed'].includes(e.kind))
    .map((e) => [e.kind, e.detail.draft, e.detail.shots]), [['mockup_ok', d1, 2]]);
  assertEquals(await db.finishBuild(r.buildId!, FAIL), 'already');
  assertEquals((await db.getBriefDraft(d1))!.mockup_status, 'ready');
  // the stored theme is a copy
  m.theme.accent = '#000000';
  assertEquals((await db.getBriefDraft(d1))!.mockup_theme?.accent, '#2e7d4f');
});

Deno.test('mockup Retry clears the old results; a failure is reverted, mockup_failed, the stage kept; the 9th mockup: limit', async () => {
  const { db, o } = await setup();
  const d1 = await readyDraft(db, o.id);
  const a = (await db.startBuild(o.id, 'mockup', 'auto', null, d1)).buildId!;
  await db.finishBuild(a, { ...NONE, mockup: mockup('p') });
  const b = (await db.startBuild(o.id, 'mockup', 'owner', null, d1)).buildId!;
  let d = (await db.getBriefDraft(d1))!;
  assertEquals([d.mockup_status, d.mockup_build_id, d.mockup_pdf_path, d.mockup_shots, d.mockup_theme], ['running', b, null, null, null]);
  assertEquals(await db.finishBuild(b, FAIL), 'reverted');
  d = (await db.getBriefDraft(d1))!;
  assertEquals([d.mockup_status, o.stage], ['failed', 'submitted']);
  assertEquals(db.orderEvents.filter((e) => e.order_id === o.id).map((e) => e.kind), ['draft_queued', 'draft_started', 'draft_ready',
    'build_started', 'mockup_ok', 'build_started', 'mockup_failed']);
  assertEquals(db.orderEvents.at(-1)!.detail, { build: b, kind: 'mockup', summary: 'bad_mockup', draft: d1 });
  for (let i = 3; i <= 8; i++) {
    const id = (await db.startBuild(o.id, 'mockup', 'owner', null, d1)).buildId!;
    await db.finishBuild(id, FAIL);
  }
  assertEquals(db.builds.filter((x) => x.kind === 'mockup').length, 8);
  assertEquals((await db.startBuild(o.id, 'mockup', 'owner', null, d1)).outcome, 'limit');
});

Deno.test('a Redraft while a mockup runs: the old run fills the old draft only; then the newest draft is due and starts its own', async () => {
  const { db, o } = await setup();
  const d1 = await readyDraft(db, o.id);
  const a = (await db.startBuild(o.id, 'mockup', 'auto', null, d1)).buildId!;
  const d2 = await readyDraft(db, o.id, 'simpler');
  assertEquals(await db.mockupDue(), []);
  assertEquals(await db.finishBuild(a, { ...NONE, mockup: mockup('old') }), 'mockup_ready');
  assertEquals([(await db.getBriefDraft(d1))!.mockup_status, (await db.getBriefDraft(d1))!.mockup_pdf_path], ['ready', 'old/brief.pdf']);
  assertEquals([(await db.getBriefDraft(d2))!.mockup_status, (await db.getBriefDraft(d2))!.mockup_pdf_path], ['none', null]);
  assertEquals((await db.mockupDue()).map(({ orderId, number, draftId }) => ({ orderId, number, draftId })),
    [{ orderId: o.id, number: o.number, draftId: d2 }]);
  assertEquals((await db.startBuild(o.id, 'mockup', 'owner', null, d1)).outcome, 'no_draft');
  assertEquals((await db.startBuild(o.id, 'mockup', 'auto', null, d2)).outcome, 'started');
  assertEquals([(await db.getBriefDraft(d1))!.mockup_status, (await db.getBriefDraft(d2))!.mockup_status], ['ready', 'running']);
});

Deno.test('a brief sent while a mockup runs: the late report only updates its draft; an order that moved on drops it', async () => {
  const { db, o } = await setup();
  const d1 = await readyDraft(db, o.id);
  const a = (await db.startBuild(o.id, 'mockup', 'auto', null, d1)).buildId!;
  assertEquals((await db.sendBrief({ orderId: o.id, expectedVersion: 0, markdown: '# B', pdfPath: `${o.id}/v1.pdf`, force: false, draftId: d1 })).outcome, 'sent');
  assertEquals(await db.finishBuild(a, { ...NONE, mockup: mockup('late', 3) }), 'mockup_ready');
  assertEquals([o.stage, o.brief_version, (await db.getBriefDraft(d1))!.mockup_status, (await db.getBriefDraft(d1))!.mockup_shots?.length],
    ['brief', 1, 'ready', 3]);
  assertEquals(db.briefs.length, 1);

  const p = await seedOrder(db, { plan: 'basic', stage: 'submitted', number: 1002 });
  const pd = await readyDraft(db, p.id);
  const b = (await db.startBuild(p.id, 'mockup', 'auto', null, pd)).buildId!;
  p.stage = 'declined';
  assertEquals(await db.finishBuild(b, { ...NONE, mockup: mockup('gone') }), 'already');
  const bb = (await db.getBuild(b))!;
  const dd = (await db.getBriefDraft(pd))!;
  assertEquals([bb.status, bb.summary, dd.mockup_status, dd.mockup_pdf_path], ['failed', 'stage_changed', 'failed', null]);
  assertEquals(db.orderEvents.filter((e) => e.order_id === p.id && e.kind === 'build_dropped').map((e) => e.detail.draft), [pd]);
});

Deno.test('stopBuild fails a mockup\'s draft and keeps the stage; failStaleBuilds reverts a stale mockup', async () => {
  const { db, o, clock } = await setup();
  const d1 = await readyDraft(db, o.id);
  await db.startBuild(o.id, 'mockup', 'owner', null, d1);
  assertEquals((await db.stopBuild(o.id)).outcome, 'stopped');
  assertEquals([(await db.getBriefDraft(d1))!.mockup_status, o.stage], ['failed', 'submitted']);
  const id = (await db.startBuild(o.id, 'mockup', 'owner', null, d1)).buildId!;
  clock.set('2026-12-16T14:00:00Z');
  assertEquals(await db.failStaleBuilds(3), [{ orderId: o.id, buildId: id, number: o.number, plan: o.plan }]);
  assertEquals((await db.getBriefDraft(d1))!.mockup_status, 'failed');
});

Deno.test('mockupDue: lists a paid submitted order whose newest draft is ready with a deck and none; omits each other case', async () => {
  const { db, o } = await setup({ number: 1001 });
  const due = await readyDraft(db, o.id);
  const mk = async (number: number, over = {}) => {
    const x = await seedOrder(db, { plan: 'basic', stage: 'submitted', payment_state: 'held', number, ...over });
    return { x, d: await readyDraft(db, x.id) };
  };
  const failed = await mk(1002, { payment_state: 'hold_failed' });
  const expired = await mk(1003, { payment_state: 'hold_expired' });
  const running = await mk(1004);
  const failedStatus = await mk(1005);
  const notNewest = await mk(1006);
  const sent = await mk(1007);
  const unpaid = await mk(1008, { payment_state: 'fee_paid' });
  const noDeck = await seedOrder(db, { plan: 'basic', stage: 'submitted', payment_state: 'held', number: 1009 });
  await readyDraft(db, noDeck.id, null, null);
  const limited = await mk(1010);
  const oldPlan = await mk(1011, { plan: 'two_weeks' }); // mockups only for $39 orders

  await db.startBuild(running.x.id, 'mockup', 'auto', null, running.d);
  const fb = (await db.startBuild(failedStatus.x.id, 'mockup', 'auto', null, failedStatus.d)).buildId!;
  await db.finishBuild(fb, FAIL);
  const q = (await db.queueBriefDraft(notNewest.x.id, 'simpler')).draftId!;
  await db.claimBriefDraft(q);
  await db.sendBrief({ orderId: sent.x.id, expectedVersion: 0, markdown: '# B', pdfPath: 'p.pdf', force: false, draftId: sent.d });
  for (let i = 0; i < 8; i++) {
    db.builds.push({ ...db.builds[0], id: 100 + i, order_id: limited.x.id, status: 'failed', draft_id: limited.d });
  }
  assertEquals((await db.mockupDue()).map((r) => [r.number, r.draftId]),
    [[1001, due], [1002, failed.d], [1003, expired.d]]);
  // dueAt: the draft's auto-send time (its finish + brief_auto_hours, 3 by default)
  const fin = (await db.getBriefDraft(due))!.finished_at!;
  assertEquals((await db.mockupDue())[0], {
    orderId: o.id, number: 1001, draftId: due, dueAt: new Date(new Date(fin).getTime() + 3 * 3_600_000).toISOString(),
  });
  // unpaid and the rest stay out
  assert(!(await db.mockupDue()).some((r) => r.orderId === unpaid.x.id));
  assert(!(await db.mockupDue()).some((r) => r.orderId === oldPlan.x.id));
});

Deno.test('a mockup is not a build: hadOkBuild and autoBuildCandidates ignore it', async () => {
  const { db, o } = await setup();
  const d1 = await readyDraft(db, o.id);
  const id = (await db.startBuild(o.id, 'mockup', 'auto', null, d1)).buildId!;
  await db.finishBuild(id, { ...NONE, mockup: mockup('x') });
  assertEquals(await db.hadOkBuild(o.id, id + 1), false);
  Object.assign(o, { stage: 'approved', approved_at: '2026-12-16T00:00:00.000Z', build_plan: 'Make it.' });
  assertEquals((await db.autoBuildCandidates()).map((r) => r.orderId), [o.id]);
});

Deno.test('other kinds keep working without a draft: a build ignores draftId and stores none', async () => {
  const { db, o } = await setup({ stage: 'approved', build_plan: 'Make it.' });
  const r = await db.startBuild(o.id, 'build', 'owner', null);
  assertEquals(r.outcome, 'started');
  assertEquals((await db.getBuild(r.buildId!))!.draft_id, null);
  assertEquals(db.orderEvents.at(-1)!.detail, { build: r.buildId, kind: 'build', by: 'owner', purpose: null, rounds: [] });
});

Deno.test('fake mockup storage: upload URL, exists, download, signed URL', async () => {
  const { db } = await setup();
  const up = await db.createMockupUploadUrl('o1/d1-b2/brief.pdf');
  assert(up.includes('/brief-mockups/o1/d1-b2/brief.pdf'), up);
  assertEquals(await db.mockupObjectExists('o1/d1-b2/brief.pdf'), false);
  db.mockupObjects.set('o1/d1-b2/brief.pdf', new Uint8Array([37, 80, 68, 70]));
  assertEquals(await db.mockupObjectExists('o1/d1-b2/brief.pdf'), true);
  assertEquals(await db.downloadMockup('o1/d1-b2/brief.pdf'), new Uint8Array([37, 80, 68, 70]));
  await assertRejects(() => db.downloadMockup('o1/d1-b2/shot-1.png'), Error, 'storage_error');
  assertEquals(await db.signMockupUrl('o1/d1-b2/shot-1.png'), 'https://signed.test/brief-mockups/o1/d1-b2/shot-1.png?expiresIn=600');
});

Deno.test('createDb: start_build and finish_build pass the mockup args only when given; mockup_due; mockup storage', async () => {
  const calls: { method: string; path: string; search: string; headers: Headers; body: unknown }[] = [];
  const f = (async (input: Request | string, init?: RequestInit) => {
    const r = new Request(input, init);
    const u = new URL(r.url);
    const text = r.method === 'GET' ? '' : await r.text();
    calls.push({ method: r.method, path: u.pathname, search: u.search, headers: r.headers, body: text ? JSON.parse(text) : null });
    if (u.pathname === '/rest/v1/rpc/start_build') return Response.json([{ outcome: 'started', build_id: 4 }]);
    if (u.pathname === '/rest/v1/rpc/finish_build') return Response.json('mockup_ready');
    if (u.pathname === '/rest/v1/rpc/mockup_due') {
      return Response.json([{ order_id: 'o1', number: 1001, draft_id: 7, due_at: '2026-12-16T13:00:00+00:00' }]);
    }
    if (u.pathname === '/storage/v1/object/upload/sign/brief-mockups/o1/d7-b4/brief.pdf') {
      return Response.json({ url: '/object/upload/sign/brief-mockups/o1/d7-b4/brief.pdf?token=w' });
    }
    if (u.pathname === '/storage/v1/object/sign/brief-mockups/o1/d7-b4/shot-1.png') {
      return Response.json({ signedURL: '/object/sign/brief-mockups/o1/d7-b4/shot-1.png?token=r' });
    }
    if (u.pathname === '/storage/v1/object/list/brief-mockups') return Response.json([{ name: 'shot-1.png', id: 'x' }, { name: 'shot-1.png.bak', id: 'y' }]);
    if (u.pathname === '/storage/v1/object/brief-mockups/o1/d7-b4/brief.pdf') return new Response(new Uint8Array([1, 2, 3]));
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  const db = createDb('https://proj.supabase.co', 'service-key', f);
  assertEquals(await db.startBuild('o1', 'build', 'owner', null), { outcome: 'started', buildId: 4 });
  assertEquals(await db.startBuild('o1', 'mockup', 'auto', null, 7), { outcome: 'started', buildId: 4 });
  assertEquals(await db.finishBuild(4, NONE), 'mockup_ready');
  assertEquals(await db.finishBuild(4, { ...NONE, mockup: mockup('o1/d7-b4') }), 'mockup_ready');
  assertEquals(await db.mockupDue(), [{ orderId: 'o1', number: 1001, draftId: 7, dueAt: '2026-12-16T13:00:00.000Z' }]);
  const bodies = (name: string) => calls.filter((c) => c.path === `/rest/v1/rpc/${name}`).map((c) => c.body);
  assertEquals(bodies('start_build'), [
    { p_order: 'o1', p_kind: 'build', p_by: 'owner', p_note: null },
    { p_order: 'o1', p_kind: 'mockup', p_by: 'auto', p_note: null, p_draft: 7 },
  ]);
  assertEquals(bodies('finish_build'), [
    { p_build: 4, p_ok: true, p_preview: null, p_commit: 'sha', p_summary: 'ok' },
    { p_build: 4, p_ok: true, p_preview: null, p_commit: 'sha', p_summary: 'ok', p_pdf: 'o1/d7-b4/brief.pdf',
      p_shots: ['o1/d7-b4/shot-1.png', 'o1/d7-b4/shot-2.png'], p_theme: THEME },
  ]);
  assertEquals(bodies('mockup_due'), [{}]);

  const up = await db.createMockupUploadUrl('o1/d7-b4/brief.pdf');
  assert(up.startsWith('https://proj.supabase.co/storage/v1/object/upload/sign/brief-mockups/o1/d7-b4/brief.pdf?token=w'), up);
  assertEquals(calls.at(-1)!.headers.get('x-upsert'), 'true');
  assertEquals(await db.signMockupUrl('o1/d7-b4/shot-1.png'),
    'https://proj.supabase.co/storage/v1/object/sign/brief-mockups/o1/d7-b4/shot-1.png?token=r');
  assertEquals(calls.at(-1)!.body, { expiresIn: 600 });
  assertEquals(await db.mockupObjectExists('o1/d7-b4/shot-1.png'), true);
  assertEquals((calls.at(-1)!.body as { prefix: string; search: string }).prefix, 'o1/d7-b4');
  assertEquals((calls.at(-1)!.body as { prefix: string; search: string }).search, 'shot-1.png');
  assertEquals(await db.mockupObjectExists('o1/d7-b4/shot-2.png'), false);
  assertEquals(await db.downloadMockup('o1/d7-b4/brief.pdf'), new Uint8Array([1, 2, 3]));
  await assertRejects(() => db.downloadMockup('o1/d7-b4/missing.pdf'), Error, 'storage_error');
});

Deno.test('createDb removeOrderObjects: clears the brief mockups a run folder at a time (two levels), with the other buckets', async () => {
  const store: Record<string, string[]> = {
    uploads: ['orders/o1/0.jpg'], briefs: ['o1/v1.pdf'], 'note-photos': [],
    'brief-mockups': ['o1/d1-b2/brief.pdf', 'o1/d1-b2/shot-1.png', 'o1/d3-b4/brief.pdf', 'o2/d5-b6/brief.pdf'],
  };
  const removed: string[] = [];
  const f = (async (input: Request | string, init?: RequestInit) => {
    const r = new Request(input, init);
    const u = new URL(r.url);
    const list = /^\/storage\/v1\/object\/list\/(.+)$/.exec(u.pathname);
    if (list) {
      const bucket = decodeURIComponent(list[1]!);
      const prefix = String((await r.json()).prefix).replace(/\/$/, '');
      const names = new Map<string, string | null>();
      for (const p of store[bucket] ?? []) {
        if (!p.startsWith(`${prefix}/`)) continue;
        const rest = p.slice(prefix.length + 1).split('/');
        names.set(rest[0]!, rest.length > 1 ? null : 'id'); // a folder has id null
      }
      return Response.json([...names].map(([name, id]) => ({ name, id })));
    }
    const rm = /^\/storage\/v1\/object\/(.+)$/.exec(u.pathname);
    if (rm && r.method === 'DELETE') {
      const bucket = decodeURIComponent(rm[1]!);
      const paths: string[] = (await r.json()).prefixes;
      store[bucket] = (store[bucket] ?? []).filter((p) => !paths.includes(p));
      removed.push(...paths.map((p) => `${bucket}:${p}`));
      return Response.json(paths.map((name) => ({ name })));
    }
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  const db = createDb('https://proj.supabase.co', 'service-key', f);
  assertEquals(await db.removeOrderObjects('o1'), 5);
  assertEquals(store['brief-mockups'], ['o2/d5-b6/brief.pdf'], "another order's mockups stay");
  assert(removed.includes('brief-mockups:o1/d1-b2/shot-1.png') && removed.includes('brief-mockups:o1/d3-b4/brief.pdf'));
});
