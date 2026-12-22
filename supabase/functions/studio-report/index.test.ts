import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { seedOrder, setupOwner } from '../_shared/orderTestKit.ts';
import { makeHandler, readFullReport } from './index.ts';
import type { BriefDeck, DraftResult } from '../_shared/db.ts';
import type { MockupTheme } from '../_shared/mockup.ts';

const KEY = 'studio-key-abcdefghijklmnopqrstuvwxyz0123456';
const req = (body: unknown, key = KEY) => new Request('https://x/fn', {
  method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body),
});
const COMMIT = 'a'.repeat(40);
async function setup() {
  const s = setupOwner({ env: { STUDIO_KEY: KEY } });
  const o = await seedOrder(s.db, { stage: 'approved', build_plan: 'p', app_slug: 'nw-abcdefghij' });
  await s.db.startBuild(o.id, 'build', 'owner', null);
  return { s, o, h: makeHandler(s.deps) };
}

Deno.test('studio-report: the wrong key is 401 and nothing changes', async () => {
  const { s, o, h } = await setup();
  assertEquals((await h(req({ buildId: 1, event: 'started', runId: 5 }, 'nope'))).status, 401);
  assertEquals(s.db.builds[0].run_id, null);
  assertEquals(o.stage, 'building');
});

Deno.test('studio-report: started records the run id; a repeat or a closed build is 409 not_running; bad run ids are 400', async () => {
  const { s, h } = await setup();
  const res = await h(req({ buildId: 1, event: 'started', runId: 77 }));
  assertEquals([res.status, await res.json(), s.db.builds[0].run_id, s.db.builds[0].status], [200, { ok: true }, 77, 'running']);
  const repeat = await h(req({ buildId: 1, event: 'started', runId: 78 }));
  assertEquals([repeat.status, await repeat.json(), s.db.builds[0].run_id], [409, { error: 'not_running' }, 77]);
  for (const runId of [0, -1, 1.5, '7']) assertEquals((await h(req({ buildId: 1, event: 'started', runId }))).status, 400);
  await s.db.stopBuild(s.db.builds[0].order_id);
  const late = await h(req({ buildId: 1, event: 'started', runId: 78 }));
  assertEquals([late.status, await late.json()], [409, { error: 'not_running' }]);
});

Deno.test('studio-report: finished ok moves to testing, stores the preview and raises one build_ready', async () => {
  const { s, o, h } = await setup();
  const body = { buildId: 1, event: 'finished', ok: true, previewUrl: 'https://r0.nw-abcdefghij.pages.dev', commit: COMMIT, summary: 'done' };
  const res = await h(req(body));
  assertEquals([res.status, o.stage, o.preview_url, s.db.builds[0].commit_sha], [200, 'testing', 'https://r0.nw-abcdefghij.pages.dev', COMMIT]);
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.title]), [['build_ready', 'build_ready:1', 'Preview ready: #1001 two_weeks']]);
  const again = await h(req(body));
  assertEquals([again.status, await again.json(), s.db.ownerAlerts.length], [200, { already: true }, 1]);
});

Deno.test('studio-report: a preview on another host or another order\'s slug, or none, is 400 bad_preview and nothing changes', async () => {
  const { s, o, h } = await setup();
  for (const previewUrl of ['https://evil.example/', 'https://r0.nw-zzzzzzzzzz.pages.dev', undefined]) {
    const res = await h(req({ buildId: 1, event: 'finished', ok: true, previewUrl }));
    assertEquals([res.status, await res.json()], [400, { error: 'bad_preview' }]);
  }
  assertEquals([o.stage, o.preview_url, s.db.builds[0].status, s.db.ownerAlerts.length], ['building', undefined, 'starting', 0]);
});

Deno.test('studio-report: finished with ok false reverts the stage and raises build_failed', async () => {
  const { s, o, h } = await setup();
  const res = await h(req({ buildId: 1, event: 'finished', ok: false, summary: 'tests failed' }));
  assertEquals([res.status, o.stage, s.db.builds[0].status, s.db.builds[0].summary], [200, 'approved', 'failed', 'tests failed']);
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.title]), [['build_failed', 'build_failed:1', 'Build failed: #1001 two_weeks']]);
});

Deno.test('studio-report: a report for a stopped build is 200 already, raises nothing and changes nothing', async () => {
  const { s, o, h } = await setup();
  await s.db.stopBuild(o.id);
  for (const ok of [true, false]) {
    const res = await h(req({ buildId: 1, event: 'finished', ok, previewUrl: 'https://nw-abcdefghij.pages.dev' }));
    assertEquals([res.status, await res.json()], [200, { already: true }]);
  }
  assertEquals([o.stage, s.db.builds[0].status, s.db.ownerAlerts.length], ['approved', 'stopped', 0]);
});

Deno.test('studio-report: bad commit, long summary, unknown event, unknown build are refused', async () => {
  const { h } = await setup();
  const ok = { buildId: 1, event: 'finished', ok: false };
  for (const extra of [{ commit: 'abc' }, { commit: COMMIT.toUpperCase() }, { summary: 'x'.repeat(201) }]) {
    assertEquals((await h(req({ ...ok, ...extra }))).status, 400);
  }
  assertEquals((await h(req({ buildId: 1, event: 'exploded' }))).status, 400);
  assertEquals((await h(req({ ...ok, buildId: 9 }))).status, 404);
});

Deno.test('studio-report: a late ok report for a build that is no longer open is already, even with a bad or missing preview', async () => {
  const { s, o, h } = await setup();
  await s.db.stopBuild(o.id);
  for (const extra of [{}, { previewUrl: 'https://evil.example.com' }]) {
    const res = await h(req({ buildId: 1, event: 'finished', ok: true, ...extra }));
    assertEquals([res.status, await res.json()], [200, { already: true }]);
  }
  assertEquals(s.db.ownerAlerts.length, 0);
});

// ---- every finish_build outcome, and clean-ups (Plan 3a-2 Task 12) ----

const SECRET = 'order-token-secret-abcdefghijklmnopqrstuvwxyz';
type Sent = { to: string; subject: string; text: string } | { sms: string };
/** A delivered-path order with Resend, Twilio and the order link wired, recording every email and text. */
async function setupPath(over: Record<string, unknown> = {}) {
  const sent: Sent[] = [];
  const s = setupOwner({
    env: {
      STUDIO_KEY: KEY, RESEND_API_KEY: 're_1', EMAIL_FROM: 'NinthWindow <hi@ninthwindow.app>', ORDER_TOKEN_SECRET: SECRET,
      TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+18885550100',
    },
    other: (url, init) => {
      if (url === 'https://api.resend.com/emails') {
        const b = JSON.parse(String(init?.body));
        sent.push({ to: b.to, subject: b.subject, text: b.text });
        return Response.json({ id: 'e1' });
      }
      if (url.startsWith('https://api.twilio.com/')) {
        sent.push({ sms: new URLSearchParams(String(init?.body)).get('Body') ?? '' });
        return Response.json({ sid: 'SM1' });
      }
      return undefined;
    },
  });
  s.db.ownerSettings.smsEnabled = true;
  const o = await seedOrder(s.db, {
    stage: 'approved', build_plan: 'p', app_slug: 'nw-abcdefghij', phone: '+15551234567', sms_consent_at: '2026-12-01T00:00:00Z', ...over,
  });
  return { s, o, sent, h: makeHandler(s.deps) };
}
const finished = (buildId: number, previewUrl: string) => req({ buildId, event: 'finished', ok: true, previewUrl, commit: COMMIT });
const alerts = (s: ReturnType<typeof setupOwner>) => s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.title]);

/** b1 build ok, b2 deliver first ok, through the handler. */
async function deliveredPath(over: Record<string, unknown> = {}) {
  const t = await setupPath(over);
  await t.s.db.startBuild(t.o.id, 'build', 'owner', null);
  await t.h(finished(1, 'https://b1.nw-abcdefghij.pages.dev'));
  await t.s.db.startBuild(t.o.id, 'deliver', 'owner', null);
  return t;
}

Deno.test('studio-report: deliver first -> delivered, the app_delivered email and text, no owner alert', async () => {
  const { s, o, sent, h } = await deliveredPath();
  s.db.ownerAlerts.length = 0;
  const res = await h(finished(2, 'https://nw-abcdefghij.pages.dev'));
  assertEquals([res.status, await res.json(), o.stage], [200, { ok: true }, 'delivered']);
  assertEquals(s.db.ownerAlerts.length, 0);
  assertEquals(sent.length, 2);
  const mail = sent[0] as { to: string; subject: string; text: string };
  assertEquals([mail.to, mail.subject], ['ann@example.com', 'Your app is ready']);
  assertStringIncludes(mail.text, 'Install your app: https://ninthwindow.app/#order-');
  assertStringIncludes(mail.text, 'How it works: https://ninthwindow.app/?how=1#order-');
  assertStringIncludes(mail.text, 'New: you can just talk your changes through. Tap the mic in your app.');
  assertStringIncludes(mail.text, 'Your plan runs until ');
  assertStringIncludes((sent[1] as { sms: string }).sms, 'your app is ready');
});

Deno.test('studio-report: a round build -> round_testing and one build_ready; deliver rounds -> round_delivered email and text', async () => {
  const { s, o, sent, h } = await deliveredPath();
  await h(finished(2, 'https://nw-abcdefghij.pages.dev'));
  sent.length = 0;
  s.db.ownerAlerts.length = 0;
  for (const n of [1, 2]) {
    s.db.rounds.push({ id: n, order_id: o.id, number: n, status: 'queued', sent_at: 'x', due_at: null, delivered_at: null, counted: true, raw_words: null });
  }
  await s.db.startBuild(o.id, 'round', 'owner', null);
  const res = await h(finished(3, 'https://b3.nw-abcdefghij.pages.dev'));
  assertEquals([res.status, s.db.rounds.map((r) => r.status)], [200, ['testing', 'testing']]);
  assertEquals(alerts(s), [['build_ready', 'build_ready:3', 'Round preview ready: #1001 two_weeks']]);
  assertEquals(sent, []);
  await s.db.startBuild(o.id, 'deliver', 'owner', null);
  await h(finished(4, 'https://nw-abcdefghij.pages.dev'));
  assertEquals(s.db.rounds.map((r) => r.status), ['delivered', 'delivered']);
  assertEquals(s.db.ownerAlerts.length, 1);
  assertEquals((sent[0] as { subject: string }).subject, 'Your changes are in your app');
  assertStringIncludes((sent[0] as { text: string }).text, 'Rounds 1 and 2 for order #1001 are in your app now.');
  assertStringIncludes((sent[1] as { sms: string }).sms, 'your changes are in your app');
});

Deno.test('studio-report: handover -> handover_ready alert; the final deliver -> complete and app_handover with handover_extra', async () => {
  for (const extra of ['', 'Thanks for building with us!']) {
    const { s, o, sent, h } = await deliveredPath();
    await h(finished(2, 'https://nw-abcdefghij.pages.dev'));
    sent.length = 0;
    s.db.ownerAlerts.length = 0;
    s.db.settings.handover_extra = extra;
    await s.db.startBuild(o.id, 'handover', 'owner', null);
    const res = await h(finished(3, 'https://handover.nw-abcdefghij.pages.dev'));
    assertEquals([res.status, o.handover_zip_path], [200, 'nw-abcdefghij/handover-b3.zip']);
    assertEquals(alerts(s), [['handover_ready', 'handover_ready:3', 'Handover ready: #1001 two_weeks']]);
    assertEquals(sent, []);
    await s.db.startBuild(o.id, 'deliver', 'owner', null);
    await h(finished(4, 'https://nw-abcdefghij.pages.dev'));
    assertEquals(o.stage, 'complete');
    assertEquals(s.db.ownerAlerts.length, 1);
    const mail = sent[0] as { subject: string; text: string };
    assertEquals(mail.subject, 'Your app is finished');
    assertStringIncludes(mail.text, 'hosted by us until Tue 5 Jan 2027, at https://');
    assertEquals(mail.text.includes('Thanks for building with us!'), extra !== '');
    assertStringIncludes((sent[1] as { sms: string }).sms, 'your app is finished');
  }
});

Deno.test('studio-report: a failed deliver or handover changes only the build row and raises build_failed; no client message', async () => {
  for (const kind of ['deliver', 'handover'] as const) {
    const { s, o, sent, h } = await deliveredPath();
    if (kind === 'handover') {
      await h(finished(2, 'https://nw-abcdefghij.pages.dev'));
      sent.length = 0;
      await s.db.startBuild(o.id, 'handover', 'owner', null);
    }
    s.db.ownerAlerts.length = 0;
    const id = s.db.builds.at(-1)!.id;
    const stage = o.stage;
    const res = await h(req({ buildId: id, event: 'finished', ok: false, summary: 'failed in job: publish' }));
    assertEquals([res.status, await res.json(), o.stage, s.db.builds.at(-1)!.status], [200, { ok: true }, stage, 'failed']);
    const title = kind === 'deliver' ? 'Deliver failed: #1001 two_weeks' : 'Handover failed: #1001 two_weeks';
    assertEquals(alerts(s), [['build_failed', `build_failed:${id}`, title]]);
    assertEquals(sent, []);
  }
});

Deno.test('studio-report: a failing email or text never changes the answer', async () => {
  const { s, o, h } = await deliveredPath();
  s.deps.fetch = (() => Promise.reject(new Error('down'))) as unknown as typeof fetch;
  const res = await h(finished(2, 'https://nw-abcdefghij.pages.dev'));
  assertEquals([res.status, await res.json(), o.stage], [200, { ok: true }, 'delivered']);
});

Deno.test('studio-report: a clean-up report finishes it once; later reports are already; bad bodies 400', async () => {
  const { s, h } = await setup();
  s.db.cleanups.push({ id: 4, slug: 'nw-aaaaaaaaaa', reason: 'deleted', status: 'running', attempts: 1, created_at: 'x', tried_at: 'x' });
  const res = await h(req({ cleanupId: 4, event: 'cleanup', ok: true }));
  assertEquals([res.status, await res.json(), s.db.cleanups[0].status], [200, { ok: true }, 'done']);
  const again = await h(req({ cleanupId: 4, event: 'cleanup', ok: false }));
  assertEquals([again.status, await again.json(), s.db.cleanups[0].status], [200, { already: true }, 'done']);
  s.db.cleanups[0].status = 'running';
  await h(req({ cleanupId: 4, event: 'cleanup', ok: false }));
  assertEquals(s.db.cleanups[0].status, 'failed');
  for (const body of [
    { cleanupId: 4, event: 'cleanup' }, { cleanupId: 0, event: 'cleanup', ok: true }, { cleanupId: 4, event: 'finished', ok: true },
    { cleanupId: 4, buildId: 1, event: 'cleanup', ok: true },
  ]) assertEquals((await h(req(body))).status, 400);
  assert(s.db.ownerAlerts.length === 0);
});

Deno.test('studio-report: a clean-up report with the wrong key is 401 and the clean-up stays running', async () => {
  const { s, h } = await setup();
  s.db.cleanups.push({ id: 1, slug: 'nw-aaaaaaaaaa', reason: 'deleted', status: 'running', attempts: 1, created_at: 'x', tried_at: 'x' });
  assertEquals((await h(req({ cleanupId: 1, event: 'cleanup', ok: true }, 'nope'))).status, 401);
  assertEquals(s.db.cleanups[0].status, 'running');
});

Deno.test('studio-report: an open deliver build whose order was declined meanwhile is already: no alert, no email, no text', async () => {
  const { s, o, sent, h } = await deliveredPath();
  s.db.ownerAlerts.length = 0;
  o.stage = 'declined';
  const res = await h(finished(2, 'https://nw-abcdefghij.pages.dev'));
  assertEquals([res.status, await res.json()], [200, { already: true }]);
  assertEquals([s.db.ownerAlerts.length, sent.length], [0, 0]);
});

Deno.test('studio-report: a delivered report sent twice sends one email and one text', async () => {
  const { s, sent, h } = await deliveredPath();
  s.db.ownerAlerts.length = 0;
  assertEquals((await (await h(finished(2, 'https://nw-abcdefghij.pages.dev'))).json()), { ok: true });
  const again = await h(finished(2, 'https://nw-abcdefghij.pages.dev'));
  assertEquals([again.status, await again.json()], [200, { already: true }]);
  assertEquals(sent.length, 2);
  assertEquals(sent.filter((m) => 'sms' in m).length, 1);
});

Deno.test('studio-report: the same client effect reported twice (a re-run) sends each email and text once, per round build', async () => {
  const { s, o, sent, h } = await deliveredPath();
  const realFinish = s.db.finishBuild.bind(s.db);
  await h(finished(2, 'https://nw-abcdefghij.pages.dev'));
  assertEquals(sent.length, 2);
  // a second open deliver whose finish says 'delivered' again sends nothing more
  s.db.builds.push({ ...s.db.builds[1], id: 3, status: 'running' });
  s.db.finishBuild = (id, r) => (id === 3 ? Promise.resolve('delivered') : realFinish(id, r));
  assertEquals((await h(finished(3, 'https://nw-abcdefghij.pages.dev'))).status, 200);
  assertEquals(sent.length, 2);
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'email_app_delivered').length, 1);
  assert(s.db.orderEvents.find((e) => e.kind === 'email_app_delivered')!.detail.sent_at);
  // each round delivery has its own claim: two deliveries, two emails
  for (const n of [1, 2]) {
    s.db.rounds.push({ id: n, order_id: o.id, number: n, status: 'testing', sent_at: 'x', due_at: null, delivered_at: null, counted: true, raw_words: null });
    s.db.builds.push({ ...s.db.builds[1], id: 3 + n, kind: 'deliver', purpose: 'rounds', round_ids: [n], status: 'running' });
  }
  s.db.finishBuild = (id) => Promise.resolve(id >= 4 ? 'round_delivered' : 'already');
  await h(finished(4, 'https://nw-abcdefghij.pages.dev'));
  await h(finished(5, 'https://nw-abcdefghij.pages.dev'));
  s.db.builds.find((b) => b.id === 5)!.status = 'running';
  await h(finished(5, 'https://nw-abcdefghij.pages.dev'));
  assertEquals(sent.filter((m) => 'subject' in m && m.subject === 'Your changes are in your app').length, 2);
  assertEquals(sent.filter((m) => 'sms' in m).length, 3);
});

// ---- Plan 3a-3 Task 7: a sketch report ----
async function sketchSetup() {
  const s = setupOwner({ env: { STUDIO_KEY: KEY } });
  const o = await seedOrder(s.db, { stage: 'submitted', payment_state: 'fee_paid', add_preview: true, build_plan: 'p', number: 1006 });
  await s.db.startBuild(o.id, 'sketch', 'owner', null);
  return { s, o, h: makeHandler(s.deps) };
}

Deno.test('studio-report: a sketch report leaves the stage submitted, sets sketchUrl and rings "Preview ready: #<n>"; no client message', async () => {
  const { s, o, h } = await sketchSetup();
  const url = `https://sketch.${o.app_slug}.pages.dev`;
  const res = await h(req({ buildId: 1, event: 'finished', ok: true, previewUrl: url, commit: COMMIT, summary: 'three screens' }));
  assertEquals([res.status, await res.json()], [200, { ok: true }]);
  assertEquals([o.stage, o.sketch_url, o.preview_url ?? null, s.db.builds[0].status], ['submitted', url, null, 'ok']);
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.title]), [['build_ready', 'build_ready:1', 'Preview ready: #1006']]);
  assertEquals(s.calls.filter((c) => /resend|twilio/.test(c.url)).length, 0, 'no email or text to the client');
});

Deno.test('studio-report: a failed sketch keeps the stage and the last good sketch and rings "Preview failed: #<n>"', async () => {
  const { s, o, h } = await sketchSetup();
  o.sketch_url = `https://sketch.${o.app_slug}.pages.dev`;
  const res = await h(req({ buildId: 1, event: 'finished', ok: false, summary: 'tests failed' }));
  assertEquals([res.status, o.stage, o.sketch_url, s.db.builds[0].status], [200, 'submitted', `https://sketch.${o.app_slug}.pages.dev`, 'failed']);
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.title]), [['build_failed', 'build_failed:1', 'Preview failed: #1006']]);
});

// ---- Plan 2026-12-16-brief-mockups Task M3: a mockup report ----
const DECK: BriefDeck = {
  headline: 'Water your plants on time', pitch: 'A calm app.', why: 'You forget.', success: ['Never miss'], goals: ['See today'],
  notNow: [], failure: ['Still forget'], steps: [{ title: 'Add', text: 'Add plants.' }], screens: ['Today', 'Plants'],
};
const DRAFT: DraftResult = { brief: '# Plant app', buildPlan: '## Screens', fit: 'fits', fitNote: 'Fits', title: 'Plant pal',
  model: 'claude-opus-5-5', estimateHours: 8, suggestions: [], deck: DECK };
const THEME: MockupTheme = { bg: '#f7f3ea', surface: '#ffffff', text: '#1d2b1f', muted: '#6b7a6d', accent: '#2e7d4f', font: 'system-rounded' };
const PNG = new Uint8Array([137, 80, 78, 71]);

/** A submitted order (#1007) with a ready draft and a running mockup for it; every object already uploaded. */
async function mockupSetup(screens = DECK.screens) {
  const s = setupOwner({ env: { STUDIO_KEY: KEY } });
  const o = await seedOrder(s.db, { plan: 'basic', stage: 'submitted', payment_state: 'held', number: 1007 });
  const draftId = (await s.db.queueBriefDraft(o.id, null)).draftId!;
  await s.db.claimBriefDraft(draftId);
  await s.db.finishBriefDraft(draftId, { ...DRAFT, deck: { ...DECK, screens } });
  const { buildId } = await s.db.startBuild(o.id, 'mockup', 'auto', null, draftId);
  const prefix = `${o.id}/d${draftId}-b${buildId}`;
  const mockup = { pdf: `${prefix}/brief.pdf`, shots: screens.map((_, i) => `${prefix}/shot-${i + 1}.png`), theme: THEME };
  for (const p of [mockup.pdf, ...mockup.shots]) s.db.mockupObjects.set(p, PNG);
  const draft = () => s.db.briefDrafts.find((d) => d.id === draftId)!;
  return { s, o, h: makeHandler(s.deps), buildId: buildId!, draftId, prefix, mockup, draft };
}
const mockupReq = (buildId: number, mockup: unknown) =>
  req({ buildId, event: 'finished', ok: true, commit: COMMIT, summary: 'two screens', mockup });

Deno.test('studio-report: a good mockup report readies its draft (paths, theme) with no preview, no alert and no client message', async () => {
  const { s, o, h, buildId, mockup, draft } = await mockupSetup();
  const res = await h(mockupReq(buildId, mockup));
  assertEquals([res.status, await res.json()], [200, { ok: true }]);
  const d = draft();
  assertEquals([d.mockup_status, d.mockup_pdf_path, d.mockup_shots, d.mockup_theme], ['ready', mockup.pdf, mockup.shots, THEME]);
  assertEquals([o.stage, s.db.builds[0].status, s.db.builds[0].preview_url, s.db.builds[0].summary], ['submitted', 'ok', null, 'two screens']);
  assertEquals(s.db.ownerAlerts.length, 0, 'the Floor shows it');
  assertEquals(s.calls.filter((c) => /resend|twilio/.test(c.url)).length, 0);
  const again = await h(mockupReq(buildId, mockup));
  assertEquals([again.status, await again.json()], [200, { already: true }]);
});

Deno.test('studio-report: three screens need three shots', async () => {
  const { h, buildId, mockup, draft } = await mockupSetup(['Today', 'Plants', 'Settings']);
  assertEquals(mockup.shots.length, 3);
  assertEquals((await h(mockupReq(buildId, mockup))).status, 200);
  assertEquals(draft().mockup_shots, mockup.shots);
});

Deno.test('studio-report: a mockup with the bigger version\'s 2 shots stores them after the screens\' shots', async () => {
  const { s, h, buildId, mockup, prefix, draft } = await mockupSetup();
  const full = [`${prefix}/full-1.png`, `${prefix}/full-2.png`];
  for (const p of full) s.db.mockupObjects.set(p, PNG);
  const res = await h(mockupReq(buildId, { ...mockup, full }));
  assertEquals([res.status, await res.json()], [200, { ok: true }]);
  assertEquals(draft().mockup_shots, [...mockup.shots, ...full]);
  assertEquals(draft().mockup_status, 'ready');
});

Deno.test('studio-report: a report with a path under another build\'s prefix is bad_mockup', async () => {
  const { s, h, buildId, draftId, o, mockup, draft } = await mockupSetup();
  const other = `${o.id}/d${draftId}-b${buildId + 1}`;
  for (const p of [`${other}/brief.pdf`, `${other}/shot-1.png`]) s.db.mockupObjects.set(p, PNG);
  const res = await h(mockupReq(buildId, { ...mockup, pdf: `${other}/brief.pdf`, shots: [`${other}/shot-1.png`, mockup.shots[1]] }));
  assertEquals([res.status, await res.json()], [200, { ok: false, error: 'bad_mockup' }]);
  assertEquals([s.db.builds[0].status, s.db.builds[0].summary, draft().mockup_status, draft().mockup_pdf_path], ['failed', 'bad_mockup', 'failed', null]);
});

Deno.test('studio-report: every other bad mockup is bad_mockup: wrong count, order, names, missing object, bad theme, none', async () => {
  const cases: [string, (m: { pdf: string; shots: string[]; theme: MockupTheme }, prefix: string, orderId: string) => unknown][] = [
    ['no mockup', () => undefined],
    ['not an object', () => 'brief.pdf'],
    ['an array', (m) => [m.pdf]],
    ['one shot', (m) => ({ ...m, shots: m.shots.slice(0, 1) })],
    ['an extra shot', (m, p) => ({ ...m, shots: [...m.shots, `${p}/shot-3.png`] })],
    ['shots out of order', (m) => ({ ...m, shots: [...m.shots].reverse() })],
    ['another order\'s prefix', (m, p, id) => ({ ...m, pdf: m.pdf.replace(id, crypto.randomUUID()) })],
    ['another draft\'s prefix', (m) => ({ ...m, pdf: m.pdf.replace(/\/d\d+-/, '/d99-') })],
    ['a renamed pdf', (m, p) => ({ ...m, pdf: `${p}/other.pdf` })],
    ['a path that climbs', (m, p) => ({ ...m, pdf: `${p}/../brief.pdf` })],
    ['shots not strings', (m) => ({ ...m, shots: [1, 2] })],
    ['a bad colour', (m) => ({ ...m, theme: { ...m.theme, accent: 'red' } })],
    ['a web font', (m) => ({ ...m, theme: { ...m.theme, font: 'Inter' } })],
    ['an extra theme key', (m) => ({ ...m, theme: { ...m.theme, url: 'https://x' } })],
    ['no theme', (m) => ({ pdf: m.pdf, shots: m.shots })],
    ['one full shot', (m, p) => ({ ...m, full: [`${p}/full-1.png`] })],
    ['full shots swapped', (m, p) => ({ ...m, full: [`${p}/full-2.png`, `${p}/full-1.png`] })],
    ['a full shot under another build', (m, p) => ({ ...m, full: [`${p}/full-1.png`, `${p.replace(/-b(\d+)$/, '-b9$1')}/full-2.png`] })],
    ['full not a list', (m, p) => ({ ...m, full: `${p}/full-1.png` })],
    ['full shots not uploaded', (m, p) => ({ ...m, full: [`${p}/full-1.png`, `${p}/full-2.png`] })],
  ];
  for (const [name, make] of cases) {
    const { s, o, h, buildId, mockup, prefix, draft } = await mockupSetup();
    const res = await h(mockupReq(buildId, make(mockup, prefix, o.id)));
    assertEquals([res.status, await res.json()], [200, { ok: false, error: 'bad_mockup' }], name);
    assertEquals([s.db.builds[0].summary, draft().mockup_status], ['bad_mockup', 'failed'], name);
  }
  // an object that was never uploaded
  const { s, h, buildId, mockup, draft } = await mockupSetup();
  s.db.mockupObjects.delete(mockup.shots[1]);
  assertEquals(await (await h(mockupReq(buildId, mockup))).json(), { ok: false, error: 'bad_mockup' });
  assertEquals(draft().mockup_status, 'failed');
});

Deno.test('studio-report: a mockup failure rings Mockup failed: #<n> (a bad report or the robot\'s own ok false); the stage stays', async () => {
  const bad = await mockupSetup();
  await bad.h(mockupReq(bad.buildId, { ...bad.mockup, theme: null }));
  assertEquals(bad.s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.title]), [['build_failed', `build_failed:${bad.buildId}`, 'Mockup failed: #1007']]);
  assertEquals(bad.o.stage, 'submitted');
  const failed = await mockupSetup();
  const res = await failed.h(req({ buildId: failed.buildId, event: 'finished', ok: false, summary: 'tests failed' }));
  assertEquals([res.status, await res.json()], [200, { ok: true }]);
  assertEquals(failed.s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.title]), [['build_failed', `build_failed:${failed.buildId}`, 'Mockup failed: #1007']]);
  assertEquals([failed.o.stage, failed.draft().mockup_status, failed.s.db.builds[0].summary], ['submitted', 'failed', 'tests failed']);
});

Deno.test('studio-report: a storage error while checking a mockup is 500 and the build stays open (the robot reports again)', async () => {
  const { s, h, buildId, mockup } = await mockupSetup();
  s.db.mockupObjectExists = () => Promise.reject(new Error('storage_error'));
  const res = await h(mockupReq(buildId, mockup));
  assertEquals(res.status, 500);
  await res.body?.cancel();
  assertEquals([s.db.builds[0].status, s.db.ownerAlerts.length], ['starting', 0]);
});

Deno.test('studio-report: a mockup on an order that moved on is already: the draft fails, no alert', async () => {
  const { s, o, h, buildId, mockup, draft } = await mockupSetup();
  o.stage = 'approved';
  const res = await h(mockupReq(buildId, mockup));
  assertEquals([res.status, await res.json()], [200, { already: true }]);
  assertEquals([s.db.builds[0].status, draft().mockup_status, s.db.ownerAlerts.length], ['failed', 'failed', 0]);
});

// ---- AI spend warnings (2026-12-18): costUsd, models, aiLimit ----

Deno.test('studio-report: costUsd and models are recorded once per build (source robot, ref the build id)', async () => {
  const { s, h } = await setup();
  const body = {
    buildId: 1, event: 'finished', ok: true, previewUrl: 'https://r0.nw-abcdefghij.pages.dev', commit: COMMIT,
    costUsd: 3.104567, models: 'claude-sonnet-5-5,claude-opus-5-5',
  };
  assertEquals((await h(req(body))).status, 200);
  assertEquals((await (await h(req(body))).json()), { already: true }); // the robot reports again
  assertEquals(s.db.aiSpend.map(({ at: _, ...r }) => r), [{ source: 'robot', ref: '1', model: 'claude-sonnet-5-5,claude-opus-5-5', costUsd: 3.1046 }]);
  assertEquals(s.db.ownerAlerts.some((a) => a.kind === 'ai_limit'), false);
});

Deno.test('studio-report: a stopped build\'s cost is still recorded; no models or an empty list is a null model; no costUsd records nothing', async () => {
  const { s, o, h } = await setup();
  await s.db.stopBuild(o.id);
  assertEquals(await (await h(req({ buildId: 1, event: 'finished', ok: false, costUsd: 0.5, models: '' }))).json(), { already: true });
  assertEquals(s.db.aiSpend.map((r) => [r.ref, r.model, r.costUsd]), [['1', null, 0.5]]);
  const t = await setup();
  assertEquals((await t.h(req({ buildId: 1, event: 'finished', ok: false }))).status, 200);
  assertEquals(t.s.db.aiSpend, []);
});

Deno.test('studio-report: bad costUsd, models or aiLimit are 400 and change nothing', async () => {
  const { s, o, h } = await setup();
  const base = { buildId: 1, event: 'finished', ok: false };
  for (const extra of [
    { costUsd: -0.01 }, { costUsd: 100.01 }, { costUsd: '3' }, { costUsd: null }, { costUsd: [1] },
    { models: 'Claude-Opus' }, { models: 'a'.repeat(81) }, { models: 'opus; rm' }, { models: 5 },
    { aiLimit: 'yes' }, { aiLimit: 1 },
  ]) {
    const res = await h(req({ ...base, ...extra }));
    assertEquals([res.status, await res.json()], [400, { error: 'bad_request' }], JSON.stringify(extra));
  }
  // NaN and Infinity do not survive JSON: sent raw they are not JSON at all
  assertEquals((await h(new Request('https://x/fn', { method: 'POST', headers: { authorization: `Bearer ${KEY}` }, body: '{"buildId":1,"event":"finished","ok":false,"costUsd":NaN}' }))).status, 400);
  assertEquals([s.db.aiSpend.length, s.db.ownerAlerts.length, o.stage, s.db.builds[0].status], [0, 0, 'building', 'starting']);
  assertEquals((await h(req({ ...base, costUsd: 100, models: 'claude-opus-5-5' }))).status, 200);
  assertEquals((await h(req({ ...base, costUsd: 0 }))).status, 200);
});

Deno.test('studio-report: aiLimit true rings ai_limit (emergency, once a UTC day) beside the build\'s own alert', async () => {
  const { s, h } = await setup();
  const res = await h(req({ buildId: 1, event: 'finished', ok: false, summary: 'claude refused', aiLimit: true, costUsd: 0.02 }));
  assertEquals(res.status, 200);
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.priority]),
    [['ai_limit', 'ai_limit:2026-12-06', 2], ['build_failed', 'build_failed:1', 1]]);
  assertStringIncludes(s.db.ownerAlerts[0].title, 'AI limit reached');
  const t = await setup();
  assertEquals((await t.h(req({ buildId: 1, event: 'finished', ok: false, aiLimit: false }))).status, 200);
  assertEquals(t.s.db.ownerAlerts.some((a) => a.kind === 'ai_limit'), false);
});

// ---- 0043: the robot's head start on the full version ----

async function headSetup() {
  const s = setupOwner({ env: { STUDIO_KEY: KEY } });
  const o = await seedOrder(s.db, {
    plan: 'basic', stage: 'full_build', payment_state: 'released', build_plan: 'p', app_slug: 'nw-abcdefghij',
    phone: '+15551234567', sms_consent_at: '2026-12-01T00:00:00.000Z',
  });
  await s.db.offerPath2(o.id, 1, { totalCents: 26900, halfCents: 13500, kind: 'full', items: [] } as never, '2026-12-19');
  s.db.path2Jobs.find((j) => j.order_id === o.id)!.state = 'in_progress';
  const buildId = (await s.db.startBuild(o.id, 'build', 'auto', null)).buildId!;
  return { s, o, buildId, h: makeHandler(s.deps) };
}

Deno.test('studio-report: a head start ok rings "Full build head start ready" and sends nothing to the client; nothing moves', async () => {
  const { s, o, buildId, h } = await headSetup();
  const res = await h(req({ buildId, event: 'finished', ok: true, previewUrl: `https://b${buildId}.nw-abcdefghij.pages.dev`, summary: 'Built it' }));
  assertEquals([res.status, await res.json()], [200, { ok: true }]);
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.title]), [
    ['build_ready', `build_ready:${buildId}`, `Full build head start ready: #${o.number} — review it, then send the halfway check`],
  ]);
  assertEquals([o.stage, o.preview_url ?? null, s.db.path2Jobs.find((j) => j.order_id === o.id)!.state], ['full_build', null, 'in_progress']);
  assertEquals(s.db.builds[0].preview_url, `https://b${buildId}.nw-abcdefghij.pages.dev`);
  // nothing to the client: no email claimed, no text
  assertEquals(s.db.orderEvents.filter((e) => e.kind.startsWith('email_') || e.kind.startsWith('sms_')).length, 0);
  assertEquals(s.calls.length, 0, 'no email or text was tried');
});

Deno.test('studio-report: a head start stores the robot\'s full-version report; a bad one is dropped and the build still finishes', async () => {
  const { s, buildId, h } = await headSetup();
  const fullReport = { built: ['Export: share a session'], left: ['Account sign in: needs a server'], note: 'The phone-only part is done.' };
  const res = await h(req({ buildId, event: 'finished', ok: true, previewUrl: `https://b${buildId}.nw-abcdefghij.pages.dev`, summary: 'x', fullReport }));
  assertEquals(res.status, 200);
  assertEquals(s.db.builds[0].full_report, fullReport);

  const t = await headSetup();
  const bad = await t.h(req({ buildId: t.buildId, event: 'finished', ok: true, previewUrl: `https://b${t.buildId}.nw-abcdefghij.pages.dev`,
    fullReport: { built: ['x'.repeat(201)], left: [] } }));
  assertEquals([bad.status, t.s.db.builds[0].status, t.s.db.builds[0].full_report ?? null], [200, 'ok', null]);
});

Deno.test('studio-report: the quality report is kept on the build; a bad one is dropped and the build still finishes (0049)', async () => {
  const quality = { tested: true, rounds: 2, tried: ['a'], phone: ['b'], faults: [{ severity: 'serious', where: 'Edit', what: 'Wipes it' }] };
  for (const [sent, kept] of [[quality, quality], [{ tested: true }, null]]) {
    const { s, buildId, h } = await headSetup();
    const res = await h(req({ buildId, event: 'finished', ok: true, previewUrl: `https://b${buildId}.nw-abcdefghij.pages.dev`, summary: 'x', quality: sent }));
    assertEquals([res.status, s.db.builds[0].status, s.db.builds[0].quality ?? null], [200, 'ok', kept]);
  }
});

Deno.test('readFullReport: the shape, trimmed; anything else is null', () => {
  assertEquals(readFullReport({ built: [' a '], left: [], note: '  ' }), { built: ['a'], left: [], note: null });
  assertEquals(readFullReport({ built: [], left: ['b'] }), { built: [], left: ['b'], note: null });
  for (const x of [null, [], 'x', { built: ['a'] }, { built: [''], left: [] }, { built: Array(21).fill('a'), left: [] },
    { built: [], left: [], note: 'n'.repeat(401) }, { built: [1], left: [] }]) assertEquals(readFullReport(x), null);
});

Deno.test('studio-report: a failed head start rings "Full build head start failed" and the stage stays', async () => {
  const { s, o, buildId, h } = await headSetup();
  assertEquals((await h(req({ buildId, event: 'finished', ok: false, summary: 'tests failed' }))).status, 200);
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.title]), [['build_failed', `Full build head start failed: #${o.number}`]]);
  assertEquals(o.stage, 'full_build');
});
