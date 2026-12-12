import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { seedOrder, setupOwner } from '../_shared/orderTestKit.ts';
import { makeHandler } from './index.ts';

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
