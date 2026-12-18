import { assert, assertEquals } from 'jsr:@std/assert@1';
import { post, seedOrder, setupOwner } from '../_shared/orderTestKit.ts';
import { makeHandler } from './index.ts';
import { HOUSE_STYLE } from '../_shared/houseStyle.ts';
import type { BriefDeck, DraftResult } from '../_shared/db.ts';

const KEY = 'studio-key-abcdefghijklmnopqrstuvwxyz0123456';
const req = (body: unknown, key = KEY) => {
  const r = post(body);
  return new Request(r.url, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
};
const setup = () => setupOwner({ env: { STUDIO_KEY: KEY } });
const seed = (s: ReturnType<typeof setup>) => seedOrder(s.db, {
  stage: 'approved', phone: '+15551234567', app_slug: 'nw-abcdefghij', build_plan: 'Make it blue',
  uploads: [{ path: 'orders/ID/photo one.jpg' }, { path: 'orders/other/leak.jpg' }],
  answers: { ref_links: [{ url: 'https://example.com/look', note: 'like this' }] },
});

Deno.test('studio-order: the wrong key is 401', async () => {
  const s = setup();
  await seed(s);
  assertEquals((await makeHandler(s.deps)(req({ buildId: 1 }, 'wrong'))).status, 401);
});

Deno.test('studio-order: a running build gives exactly the robot\'s brief and no client details', async () => {
  const s = setup();
  const o = await seed(s);
  (o.uploads as { path: string }[])[0].path = `orders/${o.id}/photo one.jpg`;
  s.db.briefs.push({ id: 1, order_id: o.id, version: 1, markdown: 'old', pdf_path: 'p1', counted: true, created_at: 'x' },
    { id: 2, order_id: o.id, version: 2, markdown: '# Latest brief', pdf_path: 'p2', counted: true, created_at: 'x' });
  await s.db.startBuild(o.id, 'build', 'owner', 'bigger logo');
  const res = await makeHandler(s.deps)(req({ buildId: 1 }));
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body, {
    buildId: 1, kind: 'build', slug: 'nw-abcdefghij', plan: 'two_weeks', firstBuild: true,
    brief: { markdown: '# Latest brief', pdfUrl: null }, buildPlan: 'Make it blue', sendBackNote: 'bigger logo',
    refs: [{ name: 'photo one.jpg', url: `https://signed.test/uploads/orders/${o.id}/photo one.jpg?expiresIn=300` }],
    links: [{ url: 'https://example.com/look', note: 'like this' }],
    houseStyle: HOUSE_STYLE, fromSketch: false,
  });
  const text = JSON.stringify(body);
  for (const secret of ['ann@example.com', 'Ann', '5551234567', '1001']) assert(!text.includes(secret), secret);
});

Deno.test('studio-order: an uploaded-PDF brief comes as a signed link', async () => {
  const s = setup();
  const o = await seed(s);
  s.db.briefs.push({ id: 1, order_id: o.id, version: 1, markdown: null, pdf_path: 'briefs/b.pdf', counted: true, created_at: 'x' });
  await s.db.startBuild(o.id, 'build', 'owner', null);
  const body = await (await makeHandler(s.deps)(req({ buildId: 1 }))).json();
  assertEquals(body.brief, { markdown: null, pdfUrl: 'https://signed.test/briefs/briefs/b.pdf?expiresIn=600' });
  assertEquals(body.sendBackNote, null);
});

Deno.test('studio-order: a build that is not open is 409 not_running; unknown is 404; bad body 400', async () => {
  const s = setup();
  const o = await seed(s);
  const h = makeHandler(s.deps);
  await s.db.startBuild(o.id, 'build', 'owner', null);
  await s.db.finishBuild(1, { ok: true, previewUrl: 'https://nw-abcdefghij.pages.dev', commit: null, summary: null });
  const res = await h(req({ buildId: 1 }));
  assertEquals([res.status, await res.json()], [409, { error: 'not_running' }]);
  assertEquals((await h(req({ buildId: 99 }))).status, 404);
  assertEquals((await h(req({ buildId: '1' }))).status, 400);
});

Deno.test('studio-order: firstBuild is false once an earlier build is ok', async () => {
  const s = setup();
  const o = await seed(s);
  await s.db.startBuild(o.id, 'build', 'owner', null);
  await s.db.finishBuild(1, { ok: true, previewUrl: 'https://nw-abcdefghij.pages.dev', commit: null, summary: null });
  await s.db.startBuild(o.id, 'build', 'owner', 'again');
  const body = await (await makeHandler(s.deps)(req({ buildId: 2 }))).json();
  assertEquals(body.firstBuild, false);
});

Deno.test('studio-order: a build in running status (the robot has reported its run) is served too', async () => {
  const s = setup();
  const o = await seed(s);
  await s.db.startBuild(o.id, 'build', 'owner', null);
  await s.db.buildRunStarted(1, 77);
  assertEquals(s.db.builds[0].status, 'running');
  const res = await makeHandler(s.deps)(req({ buildId: 1 }));
  assertEquals([res.status, (await res.json()).buildId], [200, 1]);
});

// ---- rounds, deliver, handover, clean-up (Plan 3a-2 Task 12) ----

type FakeDb = ReturnType<typeof setup>['db'];
const OK = (url = 'https://b1.nw-abcdefghij.pages.dev') => ({ ok: true, previewUrl: url, commit: null, summary: null });
const FAIL = { ok: false, previewUrl: null, commit: null, summary: 'boom' };
let noteSeq = 0;
function addRound(db: FakeDb, orderId: string, number: number, rawWords: string | null = null): FakeDb['rounds'][number] {
  const r: FakeDb['rounds'][number] = {
    id: db.rounds.length + 1, order_id: orderId, number, status: 'queued', sent_at: 'x', due_at: null, delivered_at: null,
    counted: true, raw_words: rawWords,
  };
  db.rounds.push(r);
  return r;
}
function addNote(db: FakeDb, round: { id: number; order_id: string }, text: string, over: Partial<FakeDb['notes'][number]> = {}) {
  const position = db.notes.filter((n) => n.round_id === round.id).length + 1;
  db.notes.push({
    id: ++noteSeq, round_id: round.id, order_id: round.order_id, position, text, kind: 'change', tag: 'style', flagged: false,
    flag_reason: null, ruling: null, ruling_reason: null, photo_path: null, ...over,
  });
}
/** b1 build ok, b2 deliver first: the order is delivered. */
async function delivered(s: ReturnType<typeof setup>) {
  const o = await seed(s);
  s.db.briefs.push({ id: 1, order_id: o.id, version: 1, markdown: '# **Pip** the Plant Pal\n\nWater reminders.', pdf_path: 'p1', counted: true, created_at: 'x' });
  await s.db.startBuild(o.id, 'build', 'owner', null);
  await s.db.finishBuild(1, OK());
  await s.db.startBuild(o.id, 'deliver', 'owner', null);
  await s.db.finishBuild(2, OK('https://nw-abcdefghij.pages.dev'));
  assertEquals(o.stage, 'delivered');
  return o;
}
const ask = async (s: ReturnType<typeof setup>, body: unknown) => {
  const res = await makeHandler(s.deps)(req(body));
  return [res.status, await res.json()] as const;
};

Deno.test('studio-order: a round gives its accepted notes only: no struck note, no unruled flag, no raw words', async () => {
  const s = setup();
  const o = await delivered(s);
  const r1 = addRound(s.db, o.id, 1, 'SECRET RAW WORDS one');
  addNote(s.db, r1, 'Make the button blue');
  addNote(s.db, r1, 'Can it sync to my laptop?', { kind: 'question', tag: 'other' });
  addNote(s.db, r1, 'STRUCK line', { ruling: 'struck', ruling_reason: 'STRUCK REASON', photo_path: `${o.id}/struck.jpg` });
  addNote(s.db, r1, 'FLAGGED unruled', { flagged: true, flag_reason: 'FLAG REASON' });
  addNote(s.db, r1, 'Add a tiny game', { flagged: true, flag_reason: 'FLAG REASON two', ruling: 'let_through', photo_path: `${o.id}/game sketch.jpg` });
  addNote(s.db, r1, 'STRUCK flagged', { flagged: true, ruling: 'struck' });
  const r2 = addRound(s.db, o.id, 2, 'SECRET RAW WORDS two');
  addNote(s.db, r2, 'Bigger title', { photo_path: 'another-order/leak.jpg' });
  await s.db.startBuild(o.id, 'round', 'owner', 'more contrast');
  const r3 = addRound(s.db, o.id, 3); // sent after the build started: not in it
  addNote(s.db, r3, 'NOT IN THIS BUILD');

  const [status, body] = await ask(s, { buildId: 3 });
  assertEquals(status, 200);
  assertEquals(body, {
    buildId: 3, kind: 'round', slug: 'nw-abcdefghij', plan: 'two_weeks', firstBuild: false,
    brief: { markdown: '# **Pip** the Plant Pal\n\nWater reminders.', pdfUrl: null }, buildPlan: 'Make it blue', sendBackNote: 'more contrast',
    refs: [], links: [{ url: 'https://example.com/look', note: 'like this' }], houseStyle: HOUSE_STYLE,
    roundNumbers: [1, 2],
    notes: [
      { round: 1, text: 'Make the button blue', kind: 'change', applied: false },
      { round: 1, text: 'Can it sync to my laptop?', kind: 'question', applied: false },
      { round: 1, text: 'Add a tiny game', kind: 'change', applied: false },
      { round: 2, text: 'Bigger title', kind: 'change', applied: false },
    ],
    notePhotos: [{ name: 'game sketch.jpg', url: `https://signed.test/note-photos/${o.id}/game sketch.jpg?expiresIn=300` }],
  });
  const text = JSON.stringify(body);
  for (const secret of ['SECRET RAW', 'STRUCK', 'FLAGGED', 'FLAG REASON', 'NOT IN THIS', 'leak.jpg', 'raw_words', 'ann@example.com', '5551234567']) {
    assert(!text.includes(secret), secret);
  }
});

Deno.test('studio-order: a note photo that cannot be signed is left out', async () => {
  const s = setup();
  const o = await delivered(s);
  const r1 = addRound(s.db, o.id, 1);
  addNote(s.db, r1, 'Blue', { photo_path: `${o.id}/a.jpg` });
  await s.db.startBuild(o.id, 'round', 'owner', null);
  s.db.createNotePhotoUrl = () => Promise.reject(new Error('storage'));
  const [status, body] = await ask(s, { buildId: 3 });
  assertEquals([status, body.notes.length, body.notePhotos], [200, 1, []]);
});

Deno.test('studio-order: deliver first carries the last ok first build\'s tag and the panel', async () => {
  const s = setup();
  const o = await seed(s);
  await s.db.startBuild(o.id, 'build', 'owner', null);
  await s.db.finishBuild(1, OK());
  await s.db.startBuild(o.id, 'build', 'owner', 'send back');
  await s.db.finishBuild(2, OK());
  await s.db.startBuild(o.id, 'build', 'owner', 'again');
  await s.db.finishBuild(3, FAIL); // back to testing at b2
  await s.db.startBuild(o.id, 'deliver', 'owner', null);
  assertEquals(await ask(s, { buildId: 4 }), [200, { buildId: 4, kind: 'deliver', slug: 'nw-abcdefghij', tag: 'nw-abcdefghij-b2', panel: true }]);
});

Deno.test('studio-order: deliver rounds carries the rounds\' last ok round build (a Send back), with the panel', async () => {
  const s = setup();
  const o = await delivered(s);
  addNote(s.db, addRound(s.db, o.id, 1), 'Blue');
  await s.db.startBuild(o.id, 'round', 'owner', null); // b3
  await s.db.finishBuild(3, OK());
  await s.db.startBuild(o.id, 'round', 'owner', 'bluer'); // b4: send back
  await s.db.finishBuild(4, OK());
  await s.db.startBuild(o.id, 'deliver', 'owner', null); // b5
  assertEquals(await ask(s, { buildId: 5 }), [200, { buildId: 5, kind: 'deliver', slug: 'nw-abcdefghij', tag: 'nw-abcdefghij-b4', panel: true }]);
});

/** delivered, round 1 at b3 (delivered by b4), round 2 at b5 then Send back b6 (delivered by b7), a returned round 3. */
async function readyForHandover(s: ReturnType<typeof setup>) {
  const o = await delivered(s);
  addNote(s.db, addRound(s.db, o.id, 1), 'Blue');
  await s.db.startBuild(o.id, 'round', 'owner', null);
  await s.db.finishBuild(3, OK());
  await s.db.startBuild(o.id, 'deliver', 'owner', null);
  await s.db.finishBuild(4, OK());
  addNote(s.db, addRound(s.db, o.id, 2), 'Green');
  await s.db.startBuild(o.id, 'round', 'owner', null);
  await s.db.finishBuild(5, OK());
  await s.db.startBuild(o.id, 'round', 'owner', 'greener');
  await s.db.finishBuild(6, OK());
  await s.db.startBuild(o.id, 'deliver', 'owner', null);
  await s.db.finishBuild(7, OK());
  addRound(s.db, o.id, 3).status = 'returned';
  return o;
}

Deno.test('studio-order: a handover gives each delivered version\'s tag oldest first, the app title and a fresh upload address, each time asked', async () => {
  const s = setup();
  const o = await readyForHandover(s);
  assertEquals((await s.db.startBuild(o.id, 'handover', 'owner', null)).buildId, 8);
  const want = {
    buildId: 8, kind: 'handover', slug: 'nw-abcdefghij', tags: ['nw-abcdefghij-b1', 'nw-abcdefghij-b3', 'nw-abcdefghij-b6'],
    appTitle: 'Pip the Plant Pal',
    uploadUrl: 'https://proj.supabase.co/storage/v1/object/upload/sign/handovers/nw-abcdefghij/handover-b8.zip?token=t&upsert=true',
  };
  assertEquals(await ask(s, { buildId: 8 }), [200, want]);
  await s.db.buildRunStarted(8, 99);
  assertEquals(await ask(s, { buildId: 8 }), [200, want]); // the publish job asks again while running
});

Deno.test('studio-order: a handover title is "Your app" for a PDF brief or one with no heading', async () => {
  for (const markdown of [null, 'Just words, no heading.']) {
    const s = setup();
    const o = await readyForHandover(s);
    s.db.briefs.push({ id: 2, order_id: o.id, version: 2, markdown, pdf_path: 'p2', counted: true, created_at: 'x' });
    await s.db.startBuild(o.id, 'handover', 'owner', null);
    const [, body] = await ask(s, { buildId: 8 });
    assertEquals(body.appTitle, 'Your app');
  }
});

Deno.test('studio-order: the final deliver carries the last delivered version without the panel', async () => {
  const s = setup();
  const o = await readyForHandover(s);
  await s.db.startBuild(o.id, 'handover', 'owner', null);
  await s.db.finishBuild(8, OK('https://handover.nw-abcdefghij.pages.dev'));
  await s.db.startBuild(o.id, 'deliver', 'owner', null);
  assertEquals(s.db.builds[8].purpose, 'final');
  assertEquals(await ask(s, { buildId: 9 }), [200, { buildId: 9, kind: 'deliver', slug: 'nw-abcdefghij', tag: 'nw-abcdefghij-b6', panel: false }]);
});

Deno.test('studio-order: a deliver with no ok version to send is 409 no_version', async () => {
  const s = setup();
  const o = await seed(s);
  o.stage = 'testing';
  await s.db.startBuild(o.id, 'deliver', 'owner', null);
  assertEquals(await ask(s, { buildId: 1 }), [409, { error: 'no_version' }]);
});

Deno.test('studio-order: a clean-up gives its slug while running; otherwise 409 not_running; unknown 404; bad ids 400', async () => {
  const s = setup();
  s.db.cleanups.push(
    { id: 1, slug: 'nw-aaaaaaaaaa', reason: 'deleted', status: 'running', attempts: 1, created_at: 'x', tried_at: 'x' },
    { id: 2, slug: 'nw-bbbbbbbbbb', reason: 'refunded', status: 'pending', attempts: 0, created_at: 'x', tried_at: null },
  );
  assertEquals(await ask(s, { cleanupId: 1 }), [200, { cleanupId: 1, kind: 'cleanup', slug: 'nw-aaaaaaaaaa' }]);
  assertEquals(await ask(s, { cleanupId: 2 }), [409, { error: 'not_running' }]);
  assertEquals((await ask(s, { cleanupId: 9 }))[0], 404);
  for (const body of [{ cleanupId: 0 }, { cleanupId: '1' }, { cleanupId: 1, buildId: 1 }, {}]) assertEquals((await ask(s, body))[0], 400);
});

Deno.test('studio-order: a clean-up request with the wrong key is 401', async () => {
  const s = setup();
  s.db.cleanups.push({ id: 1, slug: 'nw-aaaaaaaaaa', reason: 'deleted', status: 'running', attempts: 1, created_at: 'x', tried_at: 'x' });
  assertEquals((await makeHandler(s.deps)(req({ cleanupId: 1 }, 'nope'))).status, 401);
});

Deno.test('studio-order: a round already built (a Send back) marks its notes applied; a new round\'s are not', async () => {
  const s = setup();
  const o = await delivered(s);
  addNote(s.db, addRound(s.db, o.id, 1), 'Blue');
  await s.db.startBuild(o.id, 'round', 'owner', null); // b3 covers round 1
  await s.db.finishBuild(3, OK());
  addNote(s.db, addRound(s.db, o.id, 2), 'Green'); // round 1 is testing; round 2 is new
  await s.db.startBuild(o.id, 'round', 'owner', 'bluer'); // b4: round 1 again, plus round 2
  const [status, body] = await ask(s, { buildId: 4 });
  assertEquals(status, 200);
  assertEquals((body as { notes: unknown }).notes, [
    { round: 1, text: 'Blue', kind: 'change', applied: true },
    { round: 2, text: 'Green', kind: 'change', applied: false },
  ]);
});

// ---- Plan 3a-3 Task 7: sketches and the house style ----

const previewSeed = (s: ReturnType<typeof setup>) => seed(s).then((o) => Object.assign(o, { stage: 'submitted', add_preview: true }));
const SKETCH = 'https://sketch.nw-abcdefghij.pages.dev';

Deno.test('studio-order: a sketch is answered like a build: kind sketch, the house style, firstBuild until a sketch was ok', async () => {
  const s = setup();
  const o = await previewSeed(s);
  await s.db.startBuild(o.id, 'sketch', 'owner', 'brighter');
  const [status, body] = await ask(s, { buildId: 1 });
  assertEquals(status, 200);
  assertEquals([body.kind, body.slug, body.firstBuild, body.buildPlan, body.sendBackNote, body.houseStyle],
    ['sketch', 'nw-abcdefghij', true, 'Make it blue', 'brighter', HOUSE_STYLE]);
  assertEquals('fromSketch' in body, false);
  for (const secret of ['ann@example.com', 'Ann', '5551234567', '1001']) assert(!JSON.stringify(body).includes(secret), secret);
  await s.db.finishBuild(1, FAIL);
  await s.db.startBuild(o.id, 'sketch', 'owner', null);
  assertEquals((await ask(s, { buildId: 2 }))[1].firstBuild, true, 'a failed sketch left nothing to change');
  await s.db.finishBuild(2, OK(SKETCH));
  await s.db.startBuild(o.id, 'sketch', 'owner', 'again');
  assertEquals((await ask(s, { buildId: 3 }))[1].firstBuild, false, 'a Make again changes the ok sketch');
});

Deno.test('studio-order: the first build after an ok sketch is a first build from the sketch (fromSketch); a later one is not', async () => {
  const s = setup();
  const o = await previewSeed(s);
  await s.db.startBuild(o.id, 'sketch', 'owner', null);
  await s.db.finishBuild(1, OK(SKETCH));
  o.stage = 'approved';
  await s.db.startBuild(o.id, 'build', 'owner', null);
  const [, first] = await ask(s, { buildId: 2 });
  assertEquals([first.kind, first.firstBuild, first.fromSketch, first.houseStyle], ['build', true, true, HOUSE_STYLE]);
  await s.db.finishBuild(2, OK());
  await s.db.startBuild(o.id, 'build', 'owner', 'Send back');
  const [, again] = await ask(s, { buildId: 3 });
  assertEquals([again.firstBuild, again.fromSketch], [false, false]);
});

Deno.test('studio-order: a build from the sketch carries the ok sketches\' Make again notes (sketchNotes)', async () => {
  const s = setup();
  const o = await previewSeed(s);
  const run = async (kind: 'sketch' | 'build', note: string | null, result: Parameters<typeof s.db.finishBuild>[1] | null) => {
    const { outcome, buildId } = await s.db.startBuild(o.id, kind, 'owner', note);
    assertEquals(outcome, 'started', `${kind} ${note}`);
    if (result) await s.db.finishBuild(buildId!, result);
    return buildId!;
  };
  // three sketches at most: the first has no note, a failed one's note never counts, notes are trimmed
  await run('sketch', null, OK(SKETCH));
  await run('sketch', 'This one failed', FAIL);
  await run('sketch', '  Make the header green  ', OK(SKETCH));
  o.stage = 'approved';
  const id = await run('build', null, null);
  const [st, body] = await ask(s, { buildId: id });
  assertEquals(st, 200, JSON.stringify(body));
  assertEquals([body.fromSketch, body.sketchNotes], [true, ['Make the header green']]);
  await s.db.finishBuild(id, OK());
  const again = (await ask(s, { buildId: await run('build', 'Send back', null) }))[1];
  assertEquals([again.fromSketch, 'sketchNotes' in again], [false, false], 'only the build from the sketch');
});

Deno.test('studio-order: a first build after only failed sketches starts from the template (fromSketch false)', async () => {
  const s = setup();
  const o = await previewSeed(s);
  await s.db.startBuild(o.id, 'sketch', 'owner', null);
  await s.db.finishBuild(1, FAIL);
  o.stage = 'approved';
  await s.db.startBuild(o.id, 'build', 'owner', null);
  const [, body] = await ask(s, { buildId: 2 });
  assertEquals([body.firstBuild, body.fromSketch], [true, false]);
});

Deno.test('studio-order: a round carries the house style; deliver and handover do not', async () => {
  const s = setup();
  const o = await delivered(s);
  addNote(s.db, addRound(s.db, o.id, 1), 'Make the button blue');
  await s.db.startBuild(o.id, 'round', 'owner', null);
  const [, round] = await ask(s, { buildId: 3 });
  assertEquals([round.kind, round.houseStyle, 'fromSketch' in round], ['round', HOUSE_STYLE, false]);
  await s.db.finishBuild(3, OK());
  await s.db.startBuild(o.id, 'deliver', 'owner', null);
  const [, deliver] = await ask(s, { buildId: 4 });
  assertEquals([deliver.kind, 'houseStyle' in deliver], ['deliver', false]);
});

// ---- Plan 2026-12-16-brief-mockups Task M3: a mockup run ----

const DECK: BriefDeck = {
  headline: 'Water your plants on time', pitch: 'A calm app.', why: 'You forget.', success: ['Never miss'], goals: ['See today'],
  notNow: [], failure: ['Still forget'], steps: [{ title: 'Add', text: 'Add plants.' }], screens: ['Today', 'Plants', 'Settings'],
};
const DRAFT: DraftResult = { brief: '# Plant app (draft)', buildPlan: '## Screens (draft)', fit: 'fits', fitNote: 'Fits', title: 'Plant pal',
  model: 'claude-opus-5-5', estimateHours: 8, suggestions: [], deck: DECK };
/** A submitted order with a ready draft and a mockup build for it (build 1 unless sketches came first). */
async function mockupSeed(s: ReturnType<typeof setup>, deck: BriefDeck = DECK) {
  const o = await seed(s);
  Object.assign(o, { plan: 'basic', stage: 'submitted', payment_state: 'held' });
  const draftId = (await s.db.queueBriefDraft(o.id, null)).draftId!;
  await s.db.claimBriefDraft(draftId);
  await s.db.finishBriefDraft(draftId, { ...DRAFT, deck });
  const { outcome, buildId } = await s.db.startBuild(o.id, 'mockup', 'auto', null, draftId);
  assertEquals(outcome, 'started');
  return { o, draftId, buildId: buildId! };
}

Deno.test('studio-order: a mockup is answered from its own draft (brief, build plan, deck, draftId), not the order', async () => {
  const s = setup();
  const { o, draftId, buildId } = await mockupSeed(s);
  s.db.briefs.push({ id: 1, order_id: o.id, version: 1, markdown: '# The order\'s brief', pdf_path: 'p1', counted: true, created_at: 'x' });
  const [status, body] = await ask(s, { buildId });
  assertEquals(status, 200);
  assertEquals({ ...body, refs: undefined, links: undefined }, {
    buildId, kind: 'mockup', slug: 'nw-abcdefghij', plan: 'basic', firstBuild: true,
    brief: { markdown: '# Plant app (draft)', pdfUrl: null }, buildPlan: '## Screens (draft)', sendBackNote: null,
    refs: undefined, links: undefined, houseStyle: HOUSE_STYLE, deck: DECK, draftId,
  });
  assertEquals('fromSketch' in body, false);
  for (const secret of ['ann@example.com', 'Ann', '5551234567', '1001']) assert(!JSON.stringify(body).includes(secret), secret);
});

Deno.test('studio-order: a mockup\'s firstBuild is true until an earlier mockup of the order was ok', async () => {
  const s = setup();
  const { o, draftId, buildId } = await mockupSeed(s);
  await s.db.finishBuild(buildId, { ok: true, previewUrl: null, commit: null, summary: null });
  const again = await s.db.startBuild(o.id, 'mockup', 'owner', null, draftId);
  assertEquals(again.outcome, 'started');
  assertEquals((await ask(s, { buildId: again.buildId! }))[1].firstBuild, false);
});

Deno.test('studio-order: uploads for a running mockup are fresh signed URLs for brief.pdf and one shot per screen, in order', async () => {
  const s = setup();
  const { o, draftId, buildId } = await mockupSeed(s);
  const [status, body] = await ask(s, { buildId, uploads: true });
  assertEquals(status, 200);
  const prefix = `${o.id}/d${draftId}-b${buildId}`;
  const paths = { pdf: `${prefix}/brief.pdf`, shots: [1, 2, 3].map((i) => `${prefix}/shot-${i}.png`), full: [] as string[] };
  const url = (p: string) => `https://proj.supabase.co/storage/v1/object/upload/sign/brief-mockups/${p}?token=t&upsert=true`;
  assertEquals(body, { buildId, uploads: { pdf: url(paths.pdf), shots: paths.shots.map(url), full: [] }, paths });
  assert(/^[0-9a-f-]{36}\/d[1-9][0-9]*-b[1-9][0-9]*\/brief\.pdf$/.test(body.paths.pdf), 'lowercase uuid prefix');
  // the robot asks again (a retried ship job): fresh URLs for the same paths
  assertEquals((await ask(s, { buildId, uploads: true }))[1].paths, paths);
});

// The quoted bigger version's 2 preview screens (owner 2026-12-17)
const FULL = { kind: 'full' as const, screens: ['Sign in', 'Shared list'], adds: ['Each kid signs in', 'Lists stay in step'] };

Deno.test('studio-order: a deck with full keeps it for a $39 order with offers on, and the uploads add full-1 and full-2', async () => {
  const s = setup();
  const { o, draftId, buildId } = await mockupSeed(s);
  s.db.briefDrafts.find((x) => x.id === draftId)!.deck = { ...DECK, full: FULL };
  assertEquals((await ask(s, { buildId }))[1].deck, { ...DECK, full: FULL });
  const [, body] = await ask(s, { buildId, uploads: true });
  const prefix = `${o.id}/d${draftId}-b${buildId}`;
  assertEquals(body.paths.full, [`${prefix}/full-1.png`, `${prefix}/full-2.png`]);
  assertEquals(body.uploads.full.length, 2);
  assertEquals(body.uploads.shots.length, 3);
  assert(body.uploads.full[0].includes('/full-1.png?'));
});

Deno.test('studio-order: full is left out of the deck and the uploads when full-version offers are paused or the order is not $39', async () => {
  for (const which of ['paused', 'plan'] as const) {
    const s = setup();
    const { o, draftId, buildId } = await mockupSeed(s);
    s.db.briefDrafts.find((x) => x.id === draftId)!.deck = { ...DECK, full: FULL };
    if (which === 'paused') s.db.ownerSettings.path2.paused = true;
    else s.db.orders.find((x) => x.id === o.id)!.plan = 'two_weeks';
    assertEquals((await ask(s, { buildId }))[1].deck, DECK, which);
    const [, body] = await ask(s, { buildId, uploads: true });
    assertEquals([body.paths.full, body.uploads.full], [[], []], which);
  }
});

Deno.test('studio-order: uploads refused for a finished build, for a build that is not a mockup, and with a bad flag', async () => {
  const s = setup();
  const { buildId } = await mockupSeed(s);
  assertEquals(await ask(s, { buildId, uploads: 'yes' }), [400, { error: 'bad_request' }]);
  assertEquals(await ask(s, { cleanupId: 1, uploads: true }), [400, { error: 'bad_request' }]);
  await s.db.finishBuild(buildId, { ok: false, previewUrl: null, commit: null, summary: 'boom' });
  assertEquals(await ask(s, { buildId, uploads: true }), [409, { error: 'not_running' }]);
  const s2 = setup();
  const o2 = await seed(s2);
  await s2.db.startBuild(o2.id, 'build', 'owner', null);
  assertEquals(await ask(s2, { buildId: 1, uploads: true }), [409, { error: 'wrong_kind' }]);
});

Deno.test('studio-order: a mockup whose draft has no deck of 2-3 screens, or is gone, is 409 no_draft', async () => {
  const s = setup();
  const { draftId, buildId } = await mockupSeed(s);
  const d = s.db.briefDrafts.find((x) => x.id === draftId)!;
  d.deck = { ...DECK, screens: ['Only one'] };
  assertEquals(await ask(s, { buildId, uploads: true }), [409, { error: 'no_draft' }]);
  assertEquals(await ask(s, { buildId }), [409, { error: 'no_draft' }]);
  d.deck = null;
  assertEquals(await ask(s, { buildId, uploads: true }), [409, { error: 'no_draft' }]);
  s.db.briefDrafts.splice(s.db.briefDrafts.indexOf(d), 1);
  assertEquals(await ask(s, { buildId }), [409, { error: 'no_draft' }]);
});

Deno.test('studio-order: a first build after an ok mockup is fromSketch, and the mockup\'s note is never a sketch note', async () => {
  const s = setup();
  const { o, draftId, buildId } = await mockupSeed(s);
  await s.db.finishBuild(buildId, OK(SKETCH));
  const again = await s.db.startBuild(o.id, 'mockup', 'owner', 'Try warmer colours', draftId);
  await s.db.finishBuild(again.buildId!, OK(SKETCH));
  o.stage = 'approved';
  const { buildId: id } = await s.db.startBuild(o.id, 'build', 'owner', null);
  const [st, body] = await ask(s, { buildId: id! });
  assertEquals(st, 200, JSON.stringify(body));
  assertEquals([body.firstBuild, body.fromSketch, body.sketchNotes], [true, true, []]);
});

Deno.test('studio-order: a first build after only a failed mockup starts from the template', async () => {
  const s = setup();
  const { o, buildId } = await mockupSeed(s);
  await s.db.finishBuild(buildId, FAIL);
  o.stage = 'approved';
  const { buildId: id } = await s.db.startBuild(o.id, 'build', 'owner', null);
  const body = (await ask(s, { buildId: id! }))[1];
  assertEquals([body.firstBuild, body.fromSketch], [true, false]);
});

// ---- 0043: the robot's head start on the full version ----

Deno.test('studio-order: a head start is a build with headStart and the full version\'s extras under the build plan', async () => {
  const s = setup();
  const o = await seed(s);
  Object.assign(o, { plan: 'basic', stage: 'submitted' });
  const draftId = (await s.db.queueBriefDraft(o.id, null)).draftId!;
  await s.db.claimBriefDraft(draftId);
  await s.db.finishBriefDraft(draftId, DRAFT);
  Object.assign(o, { stage: 'full_build', payment_state: 'released', build_plan: '## Screens\n- Today' });
  s.db.briefDrafts.find((x) => x.id === draftId)!.deck = { ...DECK, full: FULL };
  s.db.briefs.push({
    id: 1, order_id: o.id, version: 1, markdown: '# Plants\n\n## Later, if you want it\n\n- Photos of each plant\n', pdf_path: 'p1',
    counted: true, created_at: 'x', draft_id: draftId, example: false, designed: true, mockup_shots: null,
  } as never);
  await s.db.offerPath2(o.id, 1, { totalCents: 26900, halfCents: 13500, kind: 'full', items: ['Each kid signs in'] } as never, '2026-12-19');
  s.db.path2Jobs.find((j) => j.order_id === o.id)!.state = 'in_progress';
  const { outcome, buildId } = await s.db.startBuild(o.id, 'build', 'auto', null);
  assertEquals(outcome, 'started');
  const [status, body] = await ask(s, { buildId });
  assertEquals([status, body.kind, body.headStart, body.firstBuild], [200, 'build', true, true]);
  assertEquals(body.buildPlan, '## Screens\n- Today\n\n## Full version: also build\n\n'
    + 'The client paid for the full version. Build everything in the plan above, and also these, in the same look:\n\n'
    + '- Each kid signs in\n- Lists stay in step\n- Photos of each plant\n');
  assertEquals(body.brief.markdown, '# Plants\n\n## Later, if you want it\n\n- Photos of each plant\n');
});

Deno.test('studio-order: a Path 1 build has no headStart and its plan as stored', async () => {
  const s = setup();
  const o = await seed(s);
  const { buildId } = await s.db.startBuild(o.id, 'build', 'owner', null);
  const [, body] = await ask(s, { buildId });
  assertEquals(['headStart' in body, body.buildPlan], [false, 'Make it blue']);
});
