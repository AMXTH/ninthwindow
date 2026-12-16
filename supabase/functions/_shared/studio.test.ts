import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { createFakeDb } from './db.ts';
import type { Deps } from './db.ts';
import { cancelRun, dispatchBuild, dispatchCleanup, previewUrlOk, requireStudio, SLUG, startAndDispatch, WORKFLOW_FOR, FAILED_TITLE, alertTitle } from './studio.ts';
import { captureLogs, seedOrder } from './orderTestKit.ts';

const TOKEN = 'ghp_secret_token_value_123456';
const KEY = 'studio-key-abcdefghijklmnopqrstuvwxyz0123456';
type Call = { url: string; init: RequestInit };

function setup(respond: () => Response | Error, env: Record<string, string> = {}) {
  const calls: Call[] = [];
  const e: Record<string, string> = { STUDIO_REPO: 'acme/studio', STUDIO_GITHUB_TOKEN: TOKEN, STUDIO_KEY: KEY, ...env };
  const f = ((url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = respond();
    return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
  }) as unknown as typeof fetch;
  const db = createFakeDb(() => new Date('2026-12-09T10:00:00Z'));
  const deps: Deps = { db, fetch: f, now: () => new Date('2026-12-09T10:00:00Z'), env: (k) => e[k] };
  return { deps, calls, db };
}

Deno.test('constants', () => {
  assertEquals(WORKFLOW_FOR, { build: 'build.yml', round: 'build.yml', deliver: 'ops.yml', handover: 'ops.yml', sketch: 'build.yml', mockup: 'build.yml' });
  assert(SLUG.test('nw-abcdefghij'));
  assert(!SLUG.test('nw-abcdefghi'));
});

Deno.test('previewUrlOk accepts the slug host and its subdomains only', () => {
  const s = 'nw-abcdefghij';
  assert(previewUrlOk('https://nw-abcdefghij.pages.dev', s));
  assert(previewUrlOk('https://r0.nw-abcdefghij.pages.dev/', s));
  assert(previewUrlOk('https://3f2a9c1d.nw-abcdefghij.pages.dev', s));
  assert(previewUrlOk('https://handover.nw-abcdefghij.pages.dev', s));
  assert(previewUrlOk('https://b12.nw-abcdefghij.pages.dev', s));
  assert(!previewUrlOk('https://a.handover.nw-abcdefghij.pages.dev', s));
  assert(!previewUrlOk('https://handover.nw-zzzzzzzzzz.pages.dev', s));
  assert(!previewUrlOk('http://nw-abcdefghij.pages.dev', s));
  assert(!previewUrlOk('https://nw-abcdefghij.pages.dev.evil.com', s));
  assert(!previewUrlOk('https://evil.example/', s));
  assert(!previewUrlOk('https://nw-zzzzzzzzzz.pages.dev', s));
  assert(!previewUrlOk('https://nw-abcdefghij.pages.dev/path', s));
});

Deno.test('dispatchBuild sends the exact request and is true on 204', async () => {
  const { deps, calls } = setup(() => new Response(null, { status: 204 }));
  assertEquals(await dispatchBuild(deps, 42, 'build'), true);
  assertEquals(calls.length, 1);
  assertEquals(calls[0].url, 'https://api.github.com/repos/acme/studio/actions/workflows/build.yml/dispatches');
  assertEquals(calls[0].init.method, 'POST');
  assertEquals(JSON.parse(String(calls[0].init.body)), { ref: 'main', inputs: { build_id: '42' } });
  const h = calls[0].init.headers as Record<string, string>;
  assertEquals(h.authorization, `Bearer ${TOKEN}`);
  assertEquals(h.accept, 'application/vnd.github+json');
  assertEquals(h['x-github-api-version'], '2022-11-28');
  assert(calls[0].init.signal instanceof AbortSignal);
});

Deno.test('dispatchBuild is false on 401, 404, 500, a network error and a missing token, and logs neither token nor body', async () => {
  const cases: [Response | Error, string][] = [
    [new Response('x', { status: 401 }), 'http_401'], [new Response('x', { status: 404 }), 'http_404'],
    [new Response('x', { status: 500 }), 'http_500'], [new Error('net'), 'network'],
  ];
  for (const [r, reason] of cases) {
    const { deps } = setup(() => r);
    const logs = await captureLogs(async () => assertEquals(await dispatchBuild(deps, 7, 'build'), false));
    assertStringIncludes(logs, `studio_dispatch_failed ${reason}`);
    assert(!logs.includes(TOKEN) && !logs.includes('build_id'));
  }
  const { deps, calls } = setup(() => new Response(null, { status: 204 }), { STUDIO_GITHUB_TOKEN: '' });
  const logs = await captureLogs(async () => assertEquals(await dispatchBuild(deps, 7, 'build'), false));
  assertEquals(calls.length, 0);
  assertStringIncludes(logs, 'studio_dispatch_failed not_configured');
});

Deno.test('cancelRun is true on 202 and 409, false on 500', async () => {
  for (const [status, want] of [[202, true], [409, true], [500, false]] as const) {
    const { deps, calls } = setup(() => new Response('{}', { status }));
    assertEquals(await cancelRun(deps, 99), want);
    assertEquals(calls[0].url, 'https://api.github.com/repos/acme/studio/actions/runs/99/cancel');
    assertEquals(calls[0].init.method, 'POST');
  }
  const { deps } = setup(() => new Error('net'));
  assertEquals((await captureLogs(async () => assertEquals(await cancelRun(deps, 99), false))).includes(TOKEN), false);
});

Deno.test('cancelRun makes no call without a token and says why', async () => {
  const { deps, calls } = setup(() => new Response('{}', { status: 202 }), { STUDIO_GITHUB_TOKEN: '' });
  const logs = await captureLogs(async () => assertEquals(await cancelRun(deps, 99), false));
  assertEquals(calls.length, 0);
  assertStringIncludes(logs, 'studio_cancel_failed not_configured');
});

Deno.test('requireStudio checks the bearer key', async () => {
  const { deps } = setup(() => new Response());
  const req = (auth?: string) => new Request('https://x/fn', { method: 'POST', headers: auth ? { authorization: auth } : {} });
  assertEquals(await requireStudio(deps, req(`Bearer ${KEY}`), null), true);
  for (const bad of [req('Bearer wrong'), req(), req(KEY)]) {
    const r = await requireStudio(deps, bad, null);
    assert(r instanceof Response);
    assertEquals(r.status, 401);
    assertEquals(await r.json(), { error: 'unauthorized' });
  }
  const short = setup(() => new Response(), { STUDIO_KEY: 'short' }).deps;
  const r = await requireStudio(short, req('Bearer short'), null);
  assert(r instanceof Response && r.status === 401);
});

Deno.test('dispatchBuild picks the workflow by kind: rounds to build.yml, deliver and handover to ops.yml', async () => {
  for (const [kind, file] of [['round', 'build.yml'], ['deliver', 'ops.yml'], ['handover', 'ops.yml']] as const) {
    const { deps, calls } = setup(() => new Response(null, { status: 204 }));
    assertEquals(await dispatchBuild(deps, 5, kind), true);
    assertEquals(calls[0].url, `https://api.github.com/repos/acme/studio/actions/workflows/${file}/dispatches`);
    assertEquals(JSON.parse(String(calls[0].init.body)), { ref: 'main', inputs: { build_id: '5' } });
  }
});

Deno.test('dispatchCleanup posts cleanup_id to ops.yml; false with a reason code on failure', async () => {
  const { deps, calls } = setup(() => new Response(null, { status: 204 }));
  assertEquals(await dispatchCleanup(deps, 9), true);
  assertEquals(calls[0].url, 'https://api.github.com/repos/acme/studio/actions/workflows/ops.yml/dispatches');
  assertEquals(JSON.parse(String(calls[0].init.body)), { ref: 'main', inputs: { cleanup_id: '9' } });
  const bad = setup(() => new Response('x', { status: 422 }));
  const logs = await captureLogs(async () => assertEquals(await dispatchCleanup(bad.deps, 9), false));
  assertStringIncludes(logs, 'studio_cleanup_dispatch_failed http_422');
  assert(!logs.includes(TOKEN));
});

Deno.test('startAndDispatch starts a deliver build and dispatches it to ops.yml', async () => {
  const { deps, calls, db } = setup(() => new Response(null, { status: 204 }));
  const o = await seedOrder(db, { stage: 'testing', app_slug: 'nw-abcdefghij' });
  let started = 0;
  const r = await startAndDispatch(deps, o.id, 'deliver', 'owner', null, () => Promise.resolve(void started++));
  assertEquals([r.outcome, r.buildId, r.alertKey, started], ['dispatched', 1, null, 1]);
  assertEquals([db.builds[0].kind, db.builds[0].purpose], ['deliver', 'first']);
  assertEquals(calls[0].url, 'https://api.github.com/repos/acme/studio/actions/workflows/ops.yml/dispatches');
});

Deno.test('startAndDispatch: a refused deliver dispatch fails the build row only and raises build_failed', async () => {
  const { deps, db } = setup(() => new Response('x', { status: 500 }), { PUSHOVER_APP_TOKEN: '', OWNER_EMAIL: '' });
  const o = await seedOrder(db, { stage: 'testing', app_slug: 'nw-abcdefghij' });
  const r = await captureLogs(async () => {
    const out = await startAndDispatch(deps, o.id, 'deliver', 'owner', null);
    assertEquals([out.outcome, out.alertKey], ['dispatch_failed', 'build_failed:1']);
  });
  assertStringIncludes(r, 'studio_dispatch_failed http_500');
  assertEquals([o.stage, db.builds[0].status, db.builds[0].summary], ['testing', 'failed', 'dispatch_failed']);
  assertEquals(db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.title]), [['build_failed', 'build_failed:1', 'Deliver failed: #1001 two_weeks']]);
});

Deno.test('FAILED_TITLE names each kind of failure', () => {
  assertEquals(FAILED_TITLE, {
    build: 'Build failed', round: 'Round build failed', deliver: 'Deliver failed', handover: 'Handover failed', sketch: 'Preview failed',
    mockup: 'Mockup failed',
  });
});

Deno.test('alertTitle: a sketch names the order only ("Preview failed: #1006"); other kinds add the plan', () => {
  assertEquals(alertTitle('sketch', 'Preview failed', { number: 1006, plan: 'two_weeks' }), 'Preview failed: #1006');
  assertEquals(alertTitle('mockup', 'Mockup failed', { number: 1006, plan: 'two_weeks' }), 'Mockup failed: #1006');
  assertEquals(alertTitle('build', 'Build failed', { number: 1006, plan: 'two_weeks' }), 'Build failed: #1006 two_weeks');
  assertEquals(alertTitle('build', 'Build failed', { number: 1006, plan: null }), 'Build failed: #1006');
});

Deno.test('startAndDispatch: a sketch goes to build.yml; a refused one fails the build, keeps the stage, rings "Preview failed: #<n>"', async () => {
  const ok = setup(() => new Response(null, { status: 204 }));
  const o = await seedOrder(ok.db, { stage: 'submitted', add_preview: true, build_plan: 'Plan' });
  assertEquals((await startAndDispatch(ok.deps, o.id, 'sketch', 'owner', null)).outcome, 'dispatched');
  assertStringIncludes(ok.calls[0].url, '/actions/workflows/build.yml/dispatches');
  const no = setup(() => new Response(null, { status: 500 }));
  const p = await seedOrder(no.db, { stage: 'submitted', add_preview: true, build_plan: 'Plan', number: 1006 });
  assertEquals(await startAndDispatch(no.deps, p.id, 'sketch', 'owner', null), { outcome: 'dispatch_failed', buildId: 1, alertKey: 'build_failed:1' });
  assertEquals([p.stage, no.db.builds[0].status], ['submitted', 'failed']);
  assertEquals(no.db.ownerAlerts.map((a) => [a.kind, a.title]), [['build_failed', 'Preview failed: #1006']]);
});

Deno.test('startAndDispatch passes a refusal through without dispatching', async () => {
  const { deps, calls, db } = setup(() => new Response(null, { status: 204 }));
  const o = await seedOrder(db, { stage: 'delivered', app_slug: 'nw-abcdefghij' });
  assertEquals(await startAndDispatch(deps, o.id, 'round', 'owner', null), { outcome: 'no_rounds', buildId: null, alertKey: null });
  assertEquals(calls.length, 0);
});
