import { assertEquals } from 'jsr:@std/assert@1';
import { ownerReq, seedOrder, setupOwner } from '../_shared/orderTestKit.ts';
import type { AlertKind, NoteRuling, RoundStatus } from '../_shared/db.ts';
import { makeHandler } from './index.ts';

const ENV = { STUDIO_REPO: 'acme/studio', STUDIO_GITHUB_TOKEN: 'ghp_x', STUDIO_KEY: 'k'.repeat(40) };
const gh = (status: number) => (url: string) => url.startsWith('https://api.github.com/') ? new Response(null, { status }) : undefined;
const ghCalls = (s: ReturnType<typeof setupOwner>) => s.calls.filter((c) => c.url.startsWith('https://api.github.com/'));
const approved = (s: ReturnType<typeof setupOwner>, over = {}) =>
  seedOrder(s.db, { stage: 'approved', payment_state: 'captured', build_plan: 'Make it blue', app_slug: 'nw-abcdefghij', ...over });
const alert = (orderId: string, kind: 'build_failed' | 'build_ready', id: number) => ({
  id, order_id: orderId, kind, dedupe_key: `${kind}:old${id}`, priority: 1 as const, title: 't', created_at: '2026-12-06T00:00:00Z', sent_at: null,
  send_attempts: 0, dismissed_at: null,
});

Deno.test('owner-build: 401 and 403 for the wrong caller, nothing dispatched', async () => {
  for (const [user, status] of [[null, 401], ['someone-else', 403]] as const) {
    const s = setupOwner({ user, env: ENV, other: gh(204) });
    const o = await approved(s);
    assertEquals((await makeHandler(s.deps)(ownerReq({ orderId: o.id, action: 'start' }))).status, status);
    assertEquals([o.stage, ghCalls(s).length, s.db.builds.length], ['approved', 0, 0]);
  }
});

Deno.test('owner-build: start dispatches once, moves to building and dismisses the build alerts; a second start is busy', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const o = await approved(s);
  s.db.ownerAlerts.push(alert(o.id, 'build_failed', 1), alert(o.id, 'build_ready', 2));
  const h = makeHandler(s.deps);
  const res = await h(ownerReq({ orderId: o.id, action: 'start', note: '  Make the logo bigger ' }));
  assertEquals([res.status, await res.json()], [200, { stage: 'building', buildId: 1 }]);
  assertEquals(o.stage, 'building');
  assertEquals(s.db.builds[0].note, 'Make the logo bigger');
  assertEquals(ghCalls(s).length, 1);
  assertEquals(JSON.parse(String(ghCalls(s)[0].init?.body)).inputs.build_id, '1');
  assertEquals(s.db.ownerAlerts.map((a) => !!a.dismissed_at), [true, true]);
  const again = await h(ownerReq({ orderId: o.id, action: 'start' }));
  assertEquals([again.status, await again.json()], [409, { error: 'busy' }]);
  assertEquals(ghCalls(s).length, 1);
});

Deno.test('owner-build: start without a plan is no_plan, at stage brief it is wrong_stage, unknown is 404; none dispatch', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const h = makeHandler(s.deps);
  const noPlan = await approved(s, { build_plan: null });
  const brief = await seedOrder(s.db, { build_plan: 'x', number: 2 });
  for (const [o, want] of [[noPlan, 'no_plan'], [brief, 'wrong_stage']] as const) {
    const res = await h(ownerReq({ orderId: o.id, action: 'start' }));
    assertEquals([res.status, await res.json()], [409, { error: want }]);
  }
  assertEquals((await h(ownerReq({ orderId: crypto.randomUUID(), action: 'start' }))).status, 404);
  assertEquals([ghCalls(s).length, s.db.builds.length], [0, 0]);
});

Deno.test('owner-build: a refused dispatch is 502, the stage goes back, the build failed, one build_failed alert', async () => {
  const s = setupOwner({ env: ENV, other: gh(401) });
  const o = await approved(s);
  const res = await makeHandler(s.deps)(ownerReq({ orderId: o.id, action: 'start' }));
  assertEquals([res.status, await res.json()], [502, { error: 'dispatch_failed' }]);
  assertEquals([o.stage, s.db.builds[0].status, s.db.builds[0].summary], ['approved', 'failed', 'dispatch_failed']);
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key]), [['build_failed', 'build_failed:1']]);
});

Deno.test('owner-build: a Stop landing between the start and a refused dispatch raises no build_failed alert', async () => {
  const s = setupOwner({ env: ENV, other: (url: string) => {
    if (!url.startsWith('https://api.github.com/')) return undefined;
    s.db.stopBuild(o.id); // the owner's Stop, while the dispatch is in flight
    return new Response(null, { status: 500 });
  } });
  const o = await approved(s);
  const res = await makeHandler(s.deps)(ownerReq({ orderId: o.id, action: 'start' }));
  assertEquals([res.status, s.db.builds[0].status, s.db.ownerAlerts.length], [502, 'stopped', 0]);
});

Deno.test('owner-build: stop cancels the run and puts the stage back; with nothing open it is 409 not_building', async () => {
  const s = setupOwner({ env: ENV, other: gh(202) });
  const o = await approved(s);
  const h = makeHandler(s.deps);
  assertEquals((await h(ownerReq({ orderId: o.id, action: 'stop' }))).status, 409);
  await s.db.startBuild(o.id, 'build', 'owner', null);
  await s.db.buildRunStarted(1, 77);
  const res = await h(ownerReq({ orderId: o.id, action: 'stop' }));
  assertEquals([res.status, await res.json()], [200, { stage: 'approved', cancelled: true }]);
  assertEquals(ghCalls(s).map((c) => c.url), ['https://api.github.com/repos/acme/studio/actions/runs/77/cancel']);
  assertEquals(await (await h(ownerReq({ orderId: o.id, action: 'stop' }))).json(), { error: 'not_building' });
});

Deno.test('owner-build: stop before the run started cancels nothing', async () => {
  const s = setupOwner({ env: ENV, other: gh(202) });
  const o = await approved(s);
  await s.db.startBuild(o.id, 'build', 'owner', null);
  assertEquals(await (await makeHandler(s.deps)(ownerReq({ orderId: o.id, action: 'stop' }))).json(), { stage: 'approved', cancelled: false });
  assertEquals(ghCalls(s).length, 0);
});

Deno.test('owner-build: plan saves trimmed text, a blank one clears it, refuses 20 001 characters and the wrong stage', async () => {
  const s = setupOwner({ env: ENV });
  const o = await approved(s);
  const h = makeHandler(s.deps);
  assertEquals((await h(ownerReq({ orderId: o.id, action: 'plan', text: 'x'.repeat(20_001) }))).status, 400);
  assertEquals((await h(ownerReq({ orderId: o.id, action: 'plan' }))).status, 400);
  const res = await h(ownerReq({ orderId: o.id, action: 'plan', text: '  New plan ' }));
  assertEquals([res.status, await res.json(), o.build_plan], [200, { saved: true }, 'New plan']);
  assertEquals((await h(ownerReq({ orderId: o.id, action: 'plan', text: 'x'.repeat(20_000) }))).status, 200);
  const blank = await h(ownerReq({ orderId: o.id, action: 'plan', text: '   ' }));
  assertEquals([blank.status, await blank.json(), o.build_plan], [200, { saved: true }, null]);
  const declined = await seedOrder(s.db, { stage: 'declined', number: 2 });
  const no = await h(ownerReq({ orderId: declined.id, action: 'plan', text: 'x' }));
  assertEquals([no.status, await no.json()], [409, { error: 'wrong_stage' }]);
});

Deno.test('owner-build: bad bodies are 400', async () => {
  const s = setupOwner({ env: ENV });
  const o = await approved(s);
  const h = makeHandler(s.deps);
  for (const body of [{}, { orderId: 'nope', action: 'start' }, { orderId: o.id }, { orderId: o.id, action: 'burn' },
    { orderId: o.id, action: 'start', note: 5 }, { orderId: o.id, action: 'start', note: 'x'.repeat(2001) },
    { orderId: o.id, action: 'rule' }, { orderId: o.id, action: 'rule', noteId: 1, ruling: 'maybe' }, { orderId: o.id, action: 'rule', noteId: 1, ruling: null },
    { orderId: o.id, action: 'rule', noteId: 0, ruling: 'struck' }, { orderId: o.id, action: 'rule', noteId: '1', ruling: 'struck' },
    { orderId: o.id, action: 'rule', noteId: 1, ruling: 'struck', reason: 'x'.repeat(501) }, { orderId: o.id, action: 'rule', noteId: 1, ruling: 'struck', reason: 3 }]) {
    assertEquals((await h(ownerReq(body))).status, 400);
  }
});

// Plan 3a-2: rounds, deliver, close job and the handover.
const workflow = (s: ReturnType<typeof setupOwner>) => ghCalls(s).map((c) => /workflows\/([a-z]+\.yml)/.exec(c.url)?.[1]);
const delivered = (s: ReturnType<typeof setupOwner>, over = {}) => seedOrder(s.db, {
  stage: 'delivered', payment_state: 'captured', build_plan: 'p', app_slug: 'nw-abcdefghij', app_url: 'https://nw-abcdefghij.pages.dev',
  delivered_at: '2026-12-05T10:00:00Z', plan_ends_at: '2026-12-19T10:00:00Z', rounds_max: 14, ...over,
});
function addRound(s: ReturnType<typeof setupOwner>, orderId: string, status: RoundStatus, notes: { flagged?: boolean; ruling?: NoteRuling | null }[] = [{}]) {
  const id = s.db.rounds.length + 1;
  s.db.rounds.push({ id, order_id: orderId, number: id, status, sent_at: '2026-12-06T09:00:00Z', due_at: '2026-12-07T09:00:00Z', delivered_at: null, counted: true, raw_words: null });
  for (const [i, n] of notes.entries()) {
    s.db.notes.push({
      id: s.db.notes.length + 1, round_id: id, order_id: orderId, position: i + 1, text: `change ${i + 1}`, kind: 'change', tag: 'style',
      flagged: n.flagged ?? false, flag_reason: n.flagged ? 'new feature' : null, ruling: n.ruling ?? null, ruling_reason: null, photo_path: null,
    });
  }
  return id;
}
const kindAlert = (orderId: string, kind: AlertKind, id: number) => ({ ...alert(orderId, 'build_ready', id), kind, dedupe_key: `${kind}:x${id}` });

Deno.test('owner-build: start on a delivered order builds its queued rounds (build.yml), the stage stays, round_received is settled', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const o = await delivered(s);
  const h = makeHandler(s.deps);
  const none = await h(ownerReq({ orderId: o.id, action: 'start' }));
  assertEquals([none.status, await none.json()], [409, { error: 'no_rounds' }]);
  addRound(s, o.id, 'delivered');
  addRound(s, o.id, 'queued');
  s.db.ownerAlerts.push(kindAlert(o.id, 'round_received', 1));
  const res = await h(ownerReq({ orderId: o.id, action: 'start' }));
  assertEquals([res.status, await res.json()], [200, { stage: 'delivered', buildId: 1 }]);
  assertEquals([s.db.builds[0].kind, s.db.builds[0].round_ids, s.db.rounds.map((r) => r.status)], ['round', [2], ['delivered', 'building']]);
  assertEquals(workflow(s), ['build.yml']);
  assertEquals(s.db.ownerAlerts[0].dismissed_at !== null, true);
});

Deno.test('owner-build: a round build is 409 unruled while a queued or testing round has a flagged note without a ruling', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const o = await delivered(s);
  const h = makeHandler(s.deps);
  addRound(s, o.id, 'delivered', [{ flagged: true }]); // a delivered round's old flag never blocks
  addRound(s, o.id, 'queued', [{}, { flagged: true }]);
  const res = await h(ownerReq({ orderId: o.id, action: 'start' }));
  assertEquals([res.status, await res.json(), s.db.builds.length, ghCalls(s).length], [409, { error: 'unruled' }, 0, 0]);
  const rule = await h(ownerReq({ orderId: o.id, action: 'rule', noteId: 3, ruling: 'let_through' }));
  assertEquals([rule.status, await rule.json()], [200, { ruling: 'let_through' }]);
  assertEquals((await h(ownerReq({ orderId: o.id, action: 'start' }))).status, 200);
  // a round in testing (a round Send back) counts too
  const t = setupOwner({ env: ENV, other: gh(204) });
  const o2 = await delivered(t);
  addRound(t, o2.id, 'testing', [{ flagged: true }]);
  assertEquals(await (await makeHandler(t.deps)(ownerReq({ orderId: o2.id, action: 'start', note: 'again' }))).json(), { error: 'unruled' });
});

Deno.test('owner-build: deliver sends the tested preview live (ops.yml) and settles build_ready; refusals are 409', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const h = makeHandler(s.deps);
  const early = await approved(s);
  const refused = await h(ownerReq({ orderId: early.id, action: 'deliver' }));
  assertEquals([refused.status, await refused.json()], [409, { error: 'wrong_stage' }]);
  const o = await approved(s, { stage: 'testing', number: 2 });
  s.db.ownerAlerts.push(alert(o.id, 'build_ready', 1));
  const res = await h(ownerReq({ orderId: o.id, action: 'deliver' }));
  assertEquals([res.status, await res.json()], [200, { stage: 'testing', buildId: 1 }]);
  assertEquals([s.db.builds[0].kind, s.db.builds[0].purpose, workflow(s)], ['deliver', 'first', ['ops.yml']]);
  assertEquals(!!s.db.ownerAlerts[0].dismissed_at, true);
  assertEquals(await (await h(ownerReq({ orderId: o.id, action: 'deliver' }))).json(), { error: 'busy' });
  const quiet = await delivered(s, { number: 3 });
  assertEquals(await (await h(ownerReq({ orderId: quiet.id, action: 'deliver' }))).json(), { error: 'nothing_to_deliver' });
  assertEquals((await h(ownerReq({ orderId: crypto.randomUUID(), action: 'deliver' }))).status, 404);
});

Deno.test('owner-build: deliver waits for the phone check of the build (0049)', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const h = makeHandler(s.deps);
  const o = await approved(s);
  assertEquals((await h(ownerReq({ orderId: o.id, action: 'start' }))).status, 200);
  await s.db.finishBuild(1, { ok: true, previewUrl: 'https://b1.nw-abcdefghij.pages.dev', commit: null, summary: null });
  const no = await h(ownerReq({ orderId: o.id, action: 'deliver' }));
  assertEquals([no.status, await no.json(), s.db.builds.length], [409, { error: 'phone_check' }, 1]);
  await s.db.setPhoneCheck(1, ['open', 'main', 'again', 'senses', 'untested']);
  assertEquals((await h(ownerReq({ orderId: o.id, action: 'deliver' }))).status, 200);
});

Deno.test('owner-build: close closes the job and starts the handover when no round is open', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const o = await delivered(s);
  const res = await makeHandler(s.deps)(ownerReq({ orderId: o.id, action: 'close' }));
  assertEquals([res.status, await res.json()], [200, { closing: true, handover: 'started', buildId: 1 }]);
  assertEquals([!!o.closing_at, s.db.builds[0].kind, workflow(s)], [true, 'handover', ['ops.yml']]);
  assertEquals(s.db.orderEvents.find((e) => e.kind === 'job_closing')?.detail, { by: 'owner' });
});

Deno.test('owner-build: close with a round open waits (rounds_open); closing again later starts the handover', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const o = await delivered(s);
  const h = makeHandler(s.deps);
  addRound(s, o.id, 'queued');
  const res = await h(ownerReq({ orderId: o.id, action: 'close' }));
  assertEquals([res.status, await res.json(), !!o.closing_at, ghCalls(s).length], [200, { closing: true, handover: 'rounds_open' }, true, 0]);
  s.db.rounds[0].status = 'delivered';
  const again = await h(ownerReq({ orderId: o.id, action: 'close' }));
  assertEquals([again.status, await again.json()], [200, { closing: true, handover: 'started', buildId: 1 }]);
});

Deno.test('owner-build: close restarts a failed handover (close_job already), and says busy or wrong_stage when it cannot', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const o = await delivered(s);
  const h = makeHandler(s.deps);
  await h(ownerReq({ orderId: o.id, action: 'close' }));
  assertEquals(await (await h(ownerReq({ orderId: o.id, action: 'close' }))).json(), { closing: true, handover: 'busy' });
  await s.db.finishBuild(1, { ok: false, previewUrl: null, commit: null, summary: 'failed' });
  assertEquals(await (await h(ownerReq({ orderId: o.id, action: 'close' }))).json(), { closing: true, handover: 'started', buildId: 2 });
  await s.db.finishBuild(2, { ok: true, previewUrl: 'https://handover.nw-abcdefghij.pages.dev', commit: 'a'.repeat(40), summary: null });
  assertEquals(await (await h(ownerReq({ orderId: o.id, action: 'close' }))).json(), { closing: true, handover: 'wrong_stage' });
  assertEquals(workflow(s), ['ops.yml', 'ops.yml']);
});

Deno.test('owner-build: close before delivery is 409 wrong_stage, an unknown order 404, a refused dispatch 502', async () => {
  const s = setupOwner({ env: ENV, other: gh(500) });
  const h = makeHandler(s.deps);
  const t = await approved(s, { stage: 'testing' });
  const res = await h(ownerReq({ orderId: t.id, action: 'close' }));
  assertEquals([res.status, await res.json(), t.closing_at ?? null], [409, { error: 'wrong_stage' }, null]);
  assertEquals((await h(ownerReq({ orderId: crypto.randomUUID(), action: 'close' }))).status, 404);
  const o = await delivered(s, { number: 2 });
  const failed = await h(ownerReq({ orderId: o.id, action: 'close' }));
  assertEquals([failed.status, await failed.json(), !!o.closing_at, s.db.builds[0].status], [502, { error: 'dispatch_failed' }, true, 'failed']);
  assertEquals(s.db.ownerAlerts.map((a) => a.title), ['Handover failed: #2 two_weeks']);
});

Deno.test('owner-build: send_handover is the final deliver of a ready handover and settles its alerts; else 409 wrong_stage', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const h = makeHandler(s.deps);
  const o = await delivered(s);
  const early = await h(ownerReq({ orderId: o.id, action: 'send_handover' }));
  assertEquals([early.status, await early.json()], [409, { error: 'wrong_stage' }]);
  o.closing_at = '2026-12-06T08:00:00Z';
  o.handover_ready_at = '2026-12-06T09:00:00Z';
  o.handover_zip_path = 'nw-abcdefghij/handover-b9.zip';
  s.db.ownerAlerts.push(kindAlert(o.id, 'handover_ready', 1), kindAlert(o.id, 'handover_soon', 2), kindAlert(o.id, 'promise_missed', 3));
  const res = await h(ownerReq({ orderId: o.id, action: 'send_handover' }));
  assertEquals([res.status, await res.json()], [200, { stage: 'delivered', buildId: 1 }]);
  assertEquals([s.db.builds[0].kind, s.db.builds[0].purpose, workflow(s)], ['deliver', 'final', ['ops.yml']]);
  assertEquals(s.db.ownerAlerts.map((a) => !!a.dismissed_at), [true, true, false]);
  o.handover_sent_at = '2026-12-06T10:00:00Z';
  o.stage = 'complete';
  assertEquals((await h(ownerReq({ orderId: o.id, action: 'send_handover' }))).status, 409);
  assertEquals((await h(ownerReq({ orderId: crypto.randomUUID(), action: 'send_handover' }))).status, 404);
});

Deno.test('owner-build: rule strikes or lets through this order\'s notes only, with a trimmed reason; striking a whole queued round returns it', async () => {
  const s = setupOwner({ env: ENV });
  const h = makeHandler(s.deps);
  const o = await delivered(s);
  const other = await delivered(s, { number: 2 });
  addRound(s, o.id, 'queued', [{ flagged: true }]);
  addRound(s, other.id, 'queued', [{ flagged: true }]);
  const foreign = await h(ownerReq({ orderId: o.id, action: 'rule', noteId: 2, ruling: 'struck' }));
  assertEquals([foreign.status, await foreign.json(), s.db.notes[1].ruling], [404, { error: 'not_found' }, null]);
  assertEquals((await h(ownerReq({ orderId: o.id, action: 'rule', noteId: 99, ruling: 'struck' }))).status, 404);
  const res = await h(ownerReq({ orderId: o.id, action: 'rule', noteId: 1, ruling: 'struck', reason: '  A new screen is a new app.  ' }));
  assertEquals([res.status, await res.json()], [200, { ruling: 'struck' }]);
  assertEquals([s.db.notes[0].ruling, s.db.notes[0].ruling_reason, s.db.rounds[0].status], ['struck', 'A new screen is a new app.', 'returned']);
  assertEquals((await h(ownerReq({ orderId: o.id, action: 'rule', noteId: 1, ruling: 'let_through', reason: 'x'.repeat(500) }))).status, 409, 'a returned round is closed');
});

Deno.test('owner-build: revoke_keys disconnects every paired device of the order', async () => {
  const s = setupOwner({ env: ENV });
  const h = makeHandler(s.deps);
  const o = await delivered(s);
  for (const n of [1, 2]) {
    s.db.notesKeys.push({ id: n, order_id: o.id, key_hash: `h${n}`, created_at: 'x', last_used_at: null, revoked_at: null, last_check: null });
  }
  const res = await h(ownerReq({ orderId: o.id, action: 'revoke_keys' }));
  assertEquals([res.status, await res.json(), s.db.notesKeys.every((k) => k.revoked_at)], [200, { revoked: 2 }, true]);
  assertEquals(await (await h(ownerReq({ orderId: o.id, action: 'revoke_keys' }))).json(), { revoked: 0 });
  assertEquals((await h(ownerReq({ orderId: crypto.randomUUID(), action: 'revoke_keys' }))).status, 404);
});

Deno.test('owner-build: deliver of a ready, unsent handover is 409 use_send_handover and starts nothing', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const o = await delivered(s, { closing_at: '2026-12-06T08:00:00Z', handover_ready_at: '2026-12-06T09:00:00Z', handover_zip_path: 'z.zip' });
  const res = await makeHandler(s.deps)(ownerReq({ orderId: o.id, action: 'deliver' }));
  assertEquals([res.status, await res.json(), s.db.builds.length, ghCalls(s).length], [409, { error: 'use_send_handover' }, 0, 0]);
});

Deno.test('owner-build: rule only on queued or testing rounds (409 round_closed otherwise), one note lookup', async () => {
  const s = setupOwner({ env: ENV });
  const h = makeHandler(s.deps);
  const o = await delivered(s);
  addRound(s, o.id, 'delivered', [{ flagged: true }]);
  addRound(s, o.id, 'building', [{ flagged: true }]);
  addRound(s, o.id, 'testing', [{ flagged: true }]);
  for (const noteId of [1, 2]) {
    const res = await h(ownerReq({ orderId: o.id, action: 'rule', noteId, ruling: 'let_through' }));
    assertEquals([res.status, await res.json(), s.db.notes[noteId - 1].ruling], [409, { error: 'round_closed' }, null]);
  }
  let lists = 0;
  const real = s.db.listNotes.bind(s.db);
  s.db.listNotes = (id) => (lists++, real(id));
  assertEquals((await h(ownerReq({ orderId: o.id, action: 'rule', noteId: 3, ruling: 'let_through' }))).status, 200);
  assertEquals(lists, 0, 'notes are not listed per round');
});

Deno.test('owner-build: striking every note of a round returns it and settles its round_received alert', async () => {
  const s = setupOwner({ env: ENV });
  const h = makeHandler(s.deps);
  const o = await delivered(s);
  addRound(s, o.id, 'queued', [{ flagged: true }, { flagged: true }]);
  s.db.ownerAlerts.push(kindAlert(o.id, 'round_received', 1));
  await h(ownerReq({ orderId: o.id, action: 'rule', noteId: 1, ruling: 'struck' }));
  assertEquals([s.db.rounds[0].status, s.db.ownerAlerts[0].dismissed_at], ['queued', null]);
  await h(ownerReq({ orderId: o.id, action: 'rule', noteId: 2, ruling: 'struck' }));
  assertEquals([s.db.rounds[0].status, s.db.ownerAlerts[0].dismissed_at !== null], ['returned', true]);
});

Deno.test('owner-build: stop on a round build puts the rounds back to queued; deliver and handover builds stop with the stage unchanged', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const h = makeHandler(s.deps);
  const o = await delivered(s);
  addRound(s, o.id, 'queued');
  assertEquals((await h(ownerReq({ orderId: o.id, action: 'start' }))).status, 200);
  assertEquals(s.db.rounds[0].status, 'building');
  let res = await h(ownerReq({ orderId: o.id, action: 'stop' }));
  assertEquals([res.status, (await res.json()).stage, s.db.rounds[0].status], [200, 'delivered', 'queued']);
  // a deliver build of the tested rounds
  s.db.rounds[0].status = 'testing';
  assertEquals((await h(ownerReq({ orderId: o.id, action: 'deliver' }))).status, 200);
  res = await h(ownerReq({ orderId: o.id, action: 'stop' }));
  assertEquals([res.status, (await res.json()).stage, s.db.builds.at(-1)!.kind], [200, 'delivered', 'deliver']);
  // a handover build
  s.db.rounds[0].status = 'delivered';
  assertEquals((await h(ownerReq({ orderId: o.id, action: 'close' }))).status, 200);
  res = await h(ownerReq({ orderId: o.id, action: 'stop' }));
  assertEquals([res.status, (await res.json()).stage, s.db.builds.at(-1)!.kind], [200, 'delivered', 'handover']);
});

// ---- Plan 3a-3 Task 7: Make preview (a sketch run of the robot) ----
const previewOrder = (s: ReturnType<typeof setupOwner>, over = {}) =>
  seedOrder(s.db, { stage: 'submitted', payment_state: 'fee_paid', add_preview: true, build_plan: null, ...over });

Deno.test('owner-build: sketch saves the plan box first (R5), starts a sketch with the note on build.yml; the stage stays', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const o = await previewOrder(s);
  s.db.ownerAlerts.push(alert(o.id, 'build_failed', 1));
  const res = await makeHandler(s.deps)(ownerReq({ orderId: o.id, action: 'sketch', plan: '  Three screens ', note: ' brighter ' }));
  assertEquals([res.status, await res.json()], [200, { buildId: 1 }]);
  assertEquals([o.stage, o.build_plan, s.db.builds[0].kind, s.db.builds[0].note], ['submitted', 'Three screens', 'sketch', 'brighter']);
  assertEquals(workflow(s), ['build.yml']);
  assertEquals(JSON.parse(String(ghCalls(s)[0].init?.body)).inputs.build_id, '1');
  assertEquals(s.db.orderEvents.filter((e) => e.order_id === o.id && e.kind.startsWith('build_')).map((e) => e.kind), ['build_plan_saved', 'build_started']);
  assertEquals(!!s.db.ownerAlerts[0].dismissed_at, true, 'an earlier "Preview failed" row is settled by the new try');
});

Deno.test('owner-build (Review Focus 5): sketch tapped again while one runs is 409 busy; one dispatch, the stage never moves', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const o = await previewOrder(s, { stage: 'brief' });
  const h = makeHandler(s.deps);
  assertEquals((await h(ownerReq({ orderId: o.id, action: 'sketch', plan: 'Plan' }))).status, 200);
  const again = await h(ownerReq({ orderId: o.id, action: 'sketch', plan: 'Plan' }));
  assertEquals([again.status, await again.json(), o.stage, ghCalls(s).length, s.db.builds.length], [409, { error: 'busy' }, 'brief', 1, 1]);
});

Deno.test('owner-build: sketch at stage approved is 409 wrong_stage, saves no plan and starts nothing', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const o = await approved(s, { add_preview: true });
  const res = await makeHandler(s.deps)(ownerReq({ orderId: o.id, action: 'sketch', plan: 'Other plan' }));
  assertEquals([res.status, await res.json(), o.stage, o.build_plan], [409, { error: 'wrong_stage' }, 'approved', 'Make it blue']);
  assertEquals([ghCalls(s).length, s.db.builds.length], [0, 0]);
  assertEquals(s.db.orderEvents.some((e) => e.kind === 'build_plan_saved'), false);
});

Deno.test('owner-build: sketch refusals: no_preview, no_plan (a blank box), limit (a 4th), unknown order 404', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const h = makeHandler(s.deps);
  const noAddOn = await previewOrder(s, { add_preview: false });
  const blank = await previewOrder(s, { number: 2, build_plan: 'old plan' });
  const ask = async (orderId: string, plan: string) => {
    const res = await h(ownerReq({ orderId, action: 'sketch', plan }));
    return [res.status, await res.json()];
  };
  assertEquals(await ask(noAddOn.id, 'Plan'), [409, { error: 'no_preview' }]);
  assertEquals(await ask(blank.id, '   '), [409, { error: 'no_plan' }]);
  assertEquals(blank.build_plan, null, 'the box was saved first: blank clears it');
  const o = await previewOrder(s, { number: 3 });
  for (let i = 1; i <= 3; i++) {
    assertEquals((await ask(o.id, 'Plan'))[0], 200);
    await s.db.finishBuild(s.db.builds.at(-1)!.id, { ok: false, previewUrl: null, commit: null, summary: 'boom' });
  }
  assertEquals(await ask(o.id, 'Plan'), [409, { error: 'limit' }]);
  assertEquals([o.stage, ghCalls(s).length], ['submitted', 3]);
  assertEquals((await h(ownerReq({ orderId: crypto.randomUUID(), action: 'sketch', plan: 'Plan' }))).status, 404);
});

Deno.test('owner-build: sketch bodies: a plan string is required (at most 20 000), a note at most 2 000', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const o = await previewOrder(s);
  const h = makeHandler(s.deps);
  for (const body of [{ orderId: o.id, action: 'sketch' }, { orderId: o.id, action: 'sketch', plan: 5 },
    { orderId: o.id, action: 'sketch', plan: 'x'.repeat(20_001) }, { orderId: o.id, action: 'sketch', plan: 'p', note: 7 },
    { orderId: o.id, action: 'sketch', plan: 'p', note: 'x'.repeat(2001) }]) {
    assertEquals((await h(ownerReq(body))).status, 400, JSON.stringify(body).slice(0, 80));
  }
  assertEquals([s.db.builds.length, o.build_plan], [0, null]);
});

Deno.test('owner-build: a refused sketch dispatch is 502; the stage stays and "Preview failed: #<n>" rings', async () => {
  const s = setupOwner({ env: ENV, other: gh(500) });
  const o = await previewOrder(s, { number: 1006 });
  const res = await makeHandler(s.deps)(ownerReq({ orderId: o.id, action: 'sketch', plan: 'Plan' }));
  assertEquals([res.status, await res.json(), o.stage, s.db.builds[0].status], [502, { error: 'dispatch_failed' }, 'submitted', 'failed']);
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.title]), [['build_failed', 'Preview failed: #1006']]);
});

// ---- 0043: Robot head start on the Path 2 panel ----

async function fullOrder(s: ReturnType<typeof setupOwner>, state = 'in_progress') {
  const o = await seedOrder(s.db, { plan: 'basic', stage: 'full_build', payment_state: 'released', build_plan: 'Make it blue' });
  await s.db.offerPath2(o.id, 1, { totalCents: 26900, halfCents: 13500, kind: 'full', items: [] } as never, '2026-12-19');
  s.db.path2Jobs.find((j) => j.order_id === o.id)!.state = state;
  return o;
}

Deno.test('owner-build: head_start starts a robot build of the full version on a job in progress; the stage stays', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const o = await fullOrder(s);
  const h = makeHandler(s.deps);
  const res = await h(ownerReq({ orderId: o.id, action: 'head_start', note: ' Add sharing ' }));
  assertEquals([res.status, await res.json()], [200, { buildId: 1 }]);
  assertEquals([o.stage, s.db.builds[0].kind, s.db.builds[0].from_stage, s.db.builds[0].started_by, s.db.builds[0].note],
    ['full_build', 'build', 'full_build', 'owner', 'Add sharing']);
  assertEquals(ghCalls(s).length, 1);
  assertEquals([(await h(ownerReq({ orderId: o.id, action: 'head_start' }))).status], [409]);
});

Deno.test('owner-build: head_start is wrong_stage off full_build or before the first half; a refused dispatch is 502 with the head start title', async () => {
  const s = setupOwner({ env: ENV, other: gh(204) });
  const h = makeHandler(s.deps);
  const path1 = await approved(s);
  const early = await fullOrder(s, 'awaiting_first');
  for (const o of [path1, early]) {
    const res = await h(ownerReq({ orderId: o.id, action: 'head_start' }));
    assertEquals([res.status, await res.json()], [409, { error: 'wrong_stage' }]);
  }
  assertEquals([path1.stage, s.db.builds.length], ['approved', 0]);
  assertEquals((await h(ownerReq({ orderId: path1.id, action: 'head_start', note: 5 }))).status, 400);

  const s2 = setupOwner({ env: ENV, other: gh(401) });
  const o = await fullOrder(s2);
  const res = await makeHandler(s2.deps)(ownerReq({ orderId: o.id, action: 'head_start' }));
  assertEquals([res.status, await res.json()], [502, { error: 'dispatch_failed' }]);
  assertEquals(o.stage, 'full_build');
  assertEquals(s2.db.ownerAlerts.map((a) => a.title), [`Full build head start failed: #${o.number}`]);
});
