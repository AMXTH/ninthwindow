import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb } from '../_shared/db.ts';
import { makeHandler } from './index.ts';

const T0 = new Date('2026-12-08T10:00:00Z');

function setup(answer: () => Response | Promise<Response> = () => new Response('{}', { status: 200 }),
  env: Record<string, string | undefined> = {}) {
  const db = createFakeDb(() => T0);
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = ((url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return Promise.resolve(answer());
  }) as unknown as typeof fetch;
  const e: Record<string, string | undefined> = {
    SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_ANON_KEY: 'anon-key', OWNER_EMAIL: 'owner@example.com', ...env,
  };
  return { calls, deps: { db, fetch: f, now: () => T0, env: (k: string) => e[k] } };
}
const post = (body: unknown = {}, ip = '1.1.1.1') => new Request('https://x/fn', {
  method: 'POST', headers: { 'cf-connecting-ip': ip, origin: 'https://ninthwindow.app' }, body: JSON.stringify(body),
});
function captureErrors() {
  const orig = console.error;
  const lines: string[] = [];
  console.error = (...a: unknown[]) => { lines.push(a.join(' ')); };
  return { lines, restore: () => { console.error = orig; } };
}

Deno.test('owner-login-link: answers 200 {sent:true} and asks Supabase to email only OWNER_EMAIL, whatever the body holds', async () => {
  const s = setup();
  const res = await makeHandler(s.deps)(post({ email: 'attacker@evil.com', create_user: true, options: { email_redirect_to: 'https://evil.com' } }));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { sent: true });
  assertEquals(res.headers.get('access-control-allow-origin'), 'https://ninthwindow.app');
  assertEquals(s.calls.length, 1);
  const u = new URL(s.calls[0].url);
  assertEquals(u.origin + u.pathname, 'https://proj.supabase.co/auth/v1/otp');
  assertEquals(u.searchParams.get('redirect_to'), 'https://ninthwindow.app/floor/');
  assertEquals(s.calls[0].init?.method, 'POST');
  const h = new Headers(s.calls[0].init?.headers);
  assertEquals(h.get('apikey'), 'anon-key');
  assertEquals(h.get('content-type'), 'application/json');
  assertEquals(JSON.parse(String(s.calls[0].init?.body)), {
    email: 'owner@example.com', create_user: false, options: { email_redirect_to: 'https://ninthwindow.app/floor/' },
  });
});

Deno.test('owner-login-link: works with no body or a junk body', async () => {
  const s = setup();
  const h = makeHandler(s.deps);
  const r1 = await h(new Request('https://x/fn', { method: 'POST', headers: { 'cf-connecting-ip': '2.2.2.2' } }));
  const r2 = await h(new Request('https://x/fn', { method: 'POST', headers: { 'cf-connecting-ip': '3.3.3.3' }, body: 'not json' }));
  assertEquals([r1.status, r2.status], [200, 200]);
  assertEquals(s.calls.length, 2);
});

Deno.test('owner-login-link: Supabase failing still answers 200 {sent:true} and logs owner_link_failed only', async () => {
  const cap = captureErrors();
  try {
    for (const a of [() => new Response('{"msg":"owner@example.com not found"}', { status: 400 }), () => Promise.reject(new Error('owner@example.com down'))]) {
      const s = setup(a);
      const res = await makeHandler(s.deps)(post());
      assertEquals(res.status, 200);
      assertEquals(await res.json(), { sent: true });
    }
    assertEquals(cap.lines.length, 2);
    for (const l of cap.lines) {
      assert(l.startsWith('owner_link_failed'));
      assert(!l.includes('owner@example.com') && !l.includes('anon-key'));
    }
  } finally { cap.restore(); }
});

Deno.test('owner-login-link: missing OWNER_EMAIL or Supabase settings -> still 200 {sent:true}, nothing sent, logged', async () => {
  const cap = captureErrors();
  try {
    for (const k of ['OWNER_EMAIL', 'SUPABASE_URL', 'SUPABASE_ANON_KEY']) {
      const s = setup(undefined, { [k]: undefined });
      const res = await makeHandler(s.deps)(post());
      assertEquals(res.status, 200);
      assertEquals(await res.json(), { sent: true });
      assertEquals(s.calls.length, 0);
    }
    assertEquals(cap.lines.length, 3);
  } finally { cap.restore(); }
});

Deno.test('owner-login-link: 3 per 10 minutes per IP, then 429 and nothing is sent', async () => {
  const s = setup();
  const h = makeHandler(s.deps);
  for (let i = 0; i < 3; i++) assertEquals((await h(post({}, '9.9.9.9'))).status, 200);
  const res = await h(post({}, '9.9.9.9'));
  assertEquals(res.status, 429);
  assertEquals(await res.json(), { error: 'rate_limited' });
  assertEquals(s.calls.length, 3);
  assertEquals((await h(post({}, '8.8.8.8'))).status, 200);
});

Deno.test('owner-login-link: 6 per hour in all, then 429 for every IP', async () => {
  const s = setup();
  const h = makeHandler(s.deps);
  for (let i = 0; i < 6; i++) assertEquals((await h(post({}, `10.0.0.${i}`))).status, 200);
  assertEquals((await h(post({}, '10.0.0.99'))).status, 429);
  assertEquals(s.calls.length, 6);
});

Deno.test('owner-login-link: an IP that is already limited does not use up the global allowance', async () => {
  const s = setup();
  const h = makeHandler(s.deps);
  for (let i = 0; i < 20; i++) await h(post({}, '9.9.9.9'));
  for (let i = 0; i < 3; i++) assertEquals((await h(post({}, `10.0.0.${i}`))).status, 200);
});

Deno.test('owner-login-link: only POST', async () => {
  const s = setup();
  assertEquals((await makeHandler(s.deps)(new Request('https://x/fn', { method: 'GET' }))).status, 405);
});
