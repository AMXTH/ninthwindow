import { assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb } from './db.ts';
import { requireOwner } from './owner.ts';

const T0 = new Date('2026-12-08T10:00:00Z');
const OWNER = 'aaaaaaaa-2222-3333-4444-555555555555';

function setup(answer: () => Response | Promise<Response>, env: Record<string, string | undefined> = {}) {
  const db = createFakeDb(() => T0);
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = ((url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return Promise.resolve(answer());
  }) as unknown as typeof fetch;
  const e: Record<string, string | undefined> = {
    SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_ANON_KEY: 'anon-key', OWNER_USER_ID: OWNER, ...env,
  };
  return { db, calls, deps: { db, fetch: f, now: () => T0, env: (k: string) => e[k] } };
}
const user = (id: unknown) => () => new Response(JSON.stringify({ id }), { status: 200 });
const req = (auth?: string) => new Request('https://x/fn', { method: 'POST', headers: auth ? { authorization: auth } : {} });
const ORIGIN = 'https://ninthwindow.app';

Deno.test('requireOwner: no Authorization header -> 401 signed_out, Supabase not called', async () => {
  const s = setup(user(OWNER));
  const r = await requireOwner(s.deps, req(), ORIGIN) as Response;
  assertEquals(r.status, 401);
  assertEquals(await r.json(), { error: 'signed_out' });
  assertEquals(r.headers.get('access-control-allow-origin'), ORIGIN);
  assertEquals(s.calls.length, 0);
});

Deno.test('requireOwner: a header that is not Bearer <jwt> -> 401', async () => {
  const s = setup(user(OWNER));
  for (const h of ['Basic abc', 'Bearer', 'Bearer ', 'abc']) {
    assertEquals((await requireOwner(s.deps, req(h), ORIGIN) as Response).status, 401);
  }
  assertEquals(s.calls.length, 0);
});

Deno.test('requireOwner: Supabase says not valid -> 401 signed_out', async () => {
  const s = setup(() => new Response('{"msg":"bad jwt"}', { status: 401 }));
  const r = await requireOwner(s.deps, req('Bearer bad'), ORIGIN) as Response;
  assertEquals(r.status, 401);
  assertEquals(await r.json(), { error: 'signed_out' });
});

Deno.test('requireOwner: non-JSON, id-less or non-string id answers, and a failed fetch, are signed_out', async () => {
  const answers: (() => Response | Promise<Response>)[] = [
    () => new Response('<html>', { status: 200 }),
    () => new Response('{}', { status: 200 }),
    user(''), user(null), user(42), user(['x']),
    () => Promise.reject(new Error('down')),
  ];
  for (const a of answers) {
    const s = setup(a);
    const r = await requireOwner(s.deps, req('Bearer t'), ORIGIN) as Response;
    assertEquals(r.status, 401);
    assertEquals(await r.json(), { error: 'signed_out' });
  }
});

Deno.test('requireOwner: another user -> 403 not_owner (exact comparison, no case folding or trimming)', async () => {
  for (const id of ['99999999-2222-3333-4444-555555555555', OWNER.toUpperCase(), ` ${OWNER}`, OWNER.slice(0, 10)]) {
    const s = setup(user(id));
    const r = await requireOwner(s.deps, req('Bearer t'), ORIGIN) as Response;
    assertEquals(r.status, 403);
    assertEquals(await r.json(), { error: 'not_owner' });
  }
});

Deno.test('requireOwner: the owner -> { userId }, asking Supabase with the bearer and the anon key', async () => {
  const s = setup(user(OWNER));
  const r = await requireOwner(s.deps, req('Bearer my.jwt.here'), ORIGIN);
  assertEquals(r, { userId: OWNER });
  assertEquals(s.calls.length, 1);
  assertEquals(s.calls[0].url, 'https://proj.supabase.co/auth/v1/user');
  const h = new Headers(s.calls[0].init?.headers);
  assertEquals(h.get('authorization'), 'Bearer my.jwt.here');
  assertEquals(h.get('apikey'), 'anon-key');
});

Deno.test('requireOwner: OWNER_USER_ID unset or empty -> 500, nobody passes', async () => {
  for (const v of [undefined, '']) {
    const s = setup(user(''), { OWNER_USER_ID: v });
    const r = await requireOwner(s.deps, req('Bearer t'), ORIGIN) as Response;
    assertEquals(r.status, 500);
    assertEquals(await r.json(), { error: 'server_error' });
  }
});

Deno.test('requireOwner: SUPABASE_URL or SUPABASE_ANON_KEY unset -> 500', async () => {
  for (const k of ['SUPABASE_URL', 'SUPABASE_ANON_KEY']) {
    const s = setup(user(OWNER), { [k]: undefined });
    assertEquals((await requireOwner(s.deps, req('Bearer t'), ORIGIN) as Response).status, 500);
  }
});

Deno.test('requireOwner: 120 a minute per user id, then 429', async () => {
  const s = setup(user(OWNER));
  for (let i = 0; i < 120; i++) assertEquals(await requireOwner(s.deps, req('Bearer t'), ORIGIN), { userId: OWNER });
  const r = await requireOwner(s.deps, req('Bearer t'), ORIGIN) as Response;
  assertEquals(r.status, 429);
  assertEquals(await r.json(), { error: 'rate_limited' });
});

Deno.test('requireOwner: a stranger cannot use up the owner\'s allowance', async () => {
  const s = setup(user('someone-else'));
  for (let i = 0; i < 130; i++) assertEquals((await requireOwner(s.deps, req('Bearer t'), ORIGIN) as Response).status, 403);
});

Deno.test('requireOwner: the auth call carries a 5 s abort signal, and a hanging Supabase gives 500 server_error, not a hang', async () => {
  const db = createFakeDb(() => T0);
  let signal: AbortSignal | undefined;
  const hang = ((_url: string, init?: RequestInit) => {
    signal = init?.signal ?? undefined;
    return new Promise((_res, rej) => {
      init?.signal?.addEventListener('abort', () => rej(init.signal!.reason));
    });
  }) as unknown as typeof fetch;
  const deps = {
    db, fetch: hang, now: () => T0,
    env: (k: string) => ({ SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_ANON_KEY: 'a', OWNER_USER_ID: OWNER } as Record<string, string>)[k],
  };
  const started = Date.now();
  const r = await requireOwner(deps, req('Bearer jwt'), ORIGIN) as Response;
  assertEquals(r.status, 500);
  assertEquals(await r.json(), { error: 'server_error' });
  assertEquals(signal instanceof AbortSignal, true);
  assertEquals(Date.now() - started < 8000, true);
});
