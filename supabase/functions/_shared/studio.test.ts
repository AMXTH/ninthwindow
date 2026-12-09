import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { createFakeDb } from './db.ts';
import type { Deps } from './db.ts';
import { cancelRun, dispatchBuild, previewUrlOk, requireStudio, SLUG, STUDIO_WORKFLOW } from './studio.ts';
import { captureLogs } from './orderTestKit.ts';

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
  const deps: Deps = { db: createFakeDb(), fetch: f, now: () => new Date('2026-12-09T10:00:00Z'), env: (k) => e[k] };
  return { deps, calls };
}

Deno.test('constants', () => {
  assertEquals(STUDIO_WORKFLOW, 'build.yml');
  assert(SLUG.test('nw-abcdefghij'));
  assert(!SLUG.test('nw-abcdefghi'));
});

Deno.test('previewUrlOk accepts the slug host and its subdomains only', () => {
  const s = 'nw-abcdefghij';
  assert(previewUrlOk('https://nw-abcdefghij.pages.dev', s));
  assert(previewUrlOk('https://r0.nw-abcdefghij.pages.dev/', s));
  assert(previewUrlOk('https://3f2a9c1d.nw-abcdefghij.pages.dev', s));
  assert(!previewUrlOk('http://nw-abcdefghij.pages.dev', s));
  assert(!previewUrlOk('https://nw-abcdefghij.pages.dev.evil.com', s));
  assert(!previewUrlOk('https://evil.example/', s));
  assert(!previewUrlOk('https://nw-zzzzzzzzzz.pages.dev', s));
  assert(!previewUrlOk('https://nw-abcdefghij.pages.dev/path', s));
});

Deno.test('dispatchBuild sends the exact request and is true on 204', async () => {
  const { deps, calls } = setup(() => new Response(null, { status: 204 }));
  assertEquals(await dispatchBuild(deps, 42), true);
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
    const logs = await captureLogs(async () => assertEquals(await dispatchBuild(deps, 7), false));
    assertStringIncludes(logs, `studio_dispatch_failed ${reason}`);
    assert(!logs.includes(TOKEN) && !logs.includes('build_id'));
  }
  const { deps, calls } = setup(() => new Response(null, { status: 204 }), { STUDIO_GITHUB_TOKEN: '' });
  const logs = await captureLogs(async () => assertEquals(await dispatchBuild(deps, 7), false));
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
