import { assert, assertEquals, assertMatch } from 'jsr:@std/assert@1';
import { captureLogs, post, seedOrder, setupOrder, T0, TOKEN } from '../_shared/orderTestKit.ts';
import { hashPairCode, PAIR_ALPHABET } from '../_shared/pairCode.ts';
import { makeHandler } from './index.ts';

const DELIVERED = {
  stage: 'delivered', payment_state: 'captured', build_plan: 'p', app_slug: 'nw-abcdefghij', app_url: 'https://nw-abcdefghij.pages.dev',
  delivered_at: '2026-12-04T10:00:00.000Z', plan_ends_at: '2026-12-18T10:00:00.000Z', rounds_max: 14,
};
/** The order page's setup, with GitHub answering `gh` for the studio dispatch. */
function setup(gh = 204) {
  const s = setupOrder();
  const env: Record<string, string> = { STUDIO_REPO: 'acme/studio', STUDIO_GITHUB_TOKEN: 'ghp_x' };
  const calls: string[] = [];
  const deps = {
    ...s.deps, env: (k: string) => env[k],
    fetch: ((url: string) => {
      calls.push(String(url));
      return Promise.resolve(new Response(null, { status: url.startsWith('https://api.github.com/') ? gh : 500 }));
    }) as unknown as typeof fetch,
  };
  return { ...s, deps, calls, h: makeHandler(deps) };
}

Deno.test('order-app connect: a 6-character code valid 10 minutes; only its hash is stored, and it is never logged', async () => {
  const t = setup();
  const o = await seedOrder(t.db, DELIVERED);
  let body: { code: string; expiresAt: string } = { code: '', expiresAt: '' };
  const logs = await captureLogs(async () => {
    const res = await t.h(post({ orderToken: TOKEN, action: 'connect' }));
    assertEquals(res.status, 200);
    assertEquals(res.headers.get('cache-control'), 'no-store');
    body = await res.json();
  });
  assertMatch(body.code, new RegExp(`^[${PAIR_ALPHABET}]{6}$`));
  assertEquals(body.expiresAt, new Date(T0.getTime() + 10 * 60_000).toISOString());
  assertEquals(t.db.pairCodes.map((c) => [c.order_id, c.code_hash]), [[o.id, await hashPairCode(body.code)]]);
  assert(!JSON.stringify(t.db.pairCodes).includes(body.code) && !JSON.stringify(t.db.orderEvents).includes(body.code));
  assert(!logs.includes(body.code));
  const again = await (await t.h(post({ orderToken: TOKEN, action: 'connect' }))).json();
  assert(again.code !== body.code, 'a fresh code each time');
});

Deno.test('order-app connect: 409 wrong_stage before delivery, while closing or once the handover is ready', async () => {
  for (const over of [{ stage: 'testing' }, { closing_at: '2026-12-06T09:00:00.000Z' }, { handover_ready_at: '2026-12-06T09:00:00.000Z' }, { stage: 'complete' }]) {
    const t = setup();
    await seedOrder(t.db, { ...DELIVERED, ...over });
    const res = await t.h(post({ orderToken: TOKEN, action: 'connect' }));
    assertEquals([res.status, await res.json(), t.db.pairCodes.length], [409, { error: 'wrong_stage' }, 0], JSON.stringify(over));
  }
});

Deno.test('order-app connect: a hash collision mints another code; five failures in a row are 503 try_again', async () => {
  const t = setup();
  await seedOrder(t.db, DELIVERED);
  const real = t.db.mintPairCode.bind(t.db);
  let fails = 1;
  t.db.mintPairCode = (id, hash) => (fails-- > 0 ? Promise.reject(new Error('db_error')) : real(id, hash));
  const res = await t.h(post({ orderToken: TOKEN, action: 'connect' }));
  assertEquals([res.status, t.db.pairCodes.length], [200, 1]);
  t.db.mintPairCode = () => Promise.reject(new Error('db_error'));
  const down = await t.h(post({ orderToken: TOKEN, action: 'connect' }));
  assertEquals([down.status, await down.json()], [503, { error: 'try_again' }]);
});

Deno.test('order-app connect: 20 codes an hour per order, then 429', async () => {
  const t = setup();
  await seedOrder(t.db, DELIVERED);
  for (let i = 0; i < 20; i++) assertEquals((await t.h(post({ orderToken: TOKEN, action: 'connect' }))).status, 200);
  assertEquals((await t.h(post({ orderToken: TOKEN, action: 'connect' }))).status, 429);
});

Deno.test('order-app finish: closes the job (by the client) and starts the handover; asking again is fine', async () => {
  const t = setup();
  const o = await seedOrder(t.db, DELIVERED);
  const res = await t.h(post({ orderToken: TOKEN, action: 'finish' }));
  assertEquals([res.status, await res.json()], [200, { closing: true }]);
  assertEquals(t.db.orderEvents.find((e) => e.kind === 'job_closing')?.detail, { by: 'client' });
  assertEquals([t.db.builds[0].kind, t.db.builds[0].started_by, !!o.closing_at], ['handover', 'auto', true]);
  assertEquals(t.calls, ['https://api.github.com/repos/acme/studio/actions/workflows/ops.yml/dispatches']);
  const again = await t.h(post({ orderToken: TOKEN, action: 'finish' }));
  assertEquals([again.status, t.db.builds.length], [200, 1]);
});

Deno.test('order-app finish: after a stopped handover it starts no build and rings nothing more (the owner restarts it)', async () => {
  const t = setup();
  const o = await seedOrder(t.db, DELIVERED);
  assertEquals((await t.h(post({ orderToken: TOKEN, action: 'finish' }))).status, 200);
  t.db.builds[0].status = 'stopped';
  t.calls.length = 0;
  const res = await t.h(post({ orderToken: TOKEN, action: 'finish' }));
  assertEquals([res.status, await res.json()], [200, { closing: true }]);
  assertEquals([t.db.builds.length, t.calls, t.db.ownerAlerts.map((a) => a.kind), !!o.closing_at], [1, [], ['client_happy'], true]);
});

Deno.test('order-app finish: a refused dispatch still answers 200 and alerts the owner', async () => {
  const u = setup(500);
  await seedOrder(u.db, DELIVERED);
  assertEquals(await (await u.h(post({ orderToken: TOKEN, action: 'finish' }))).json(), { closing: true });
  assertEquals([u.db.builds[0].status, u.db.ownerAlerts.map((a) => a.kind).sort()], ['failed', ['build_failed', 'client_happy']]);
});

Deno.test('order-app finish: 409 wrong_stage before delivery; unknown token 404; bad bodies 400', async () => {
  const t = setup();
  await seedOrder(t.db, { ...DELIVERED, stage: 'testing' });
  const res = await t.h(post({ orderToken: TOKEN, action: 'finish' }));
  assertEquals([res.status, await res.json(), t.db.builds.length], [409, { error: 'wrong_stage' }, 0]);
  assertEquals((await t.h(post({ orderToken: 'nope', action: 'finish' }))).status, 404);
  assertEquals((await t.h(post({ action: 'connect' }))).status, 400);
  assertEquals((await t.h(post({ orderToken: TOKEN, action: 'burn' }))).status, 400);
  assertEquals((await t.h(post({ orderToken: TOKEN }))).status, 400);
});

Deno.test('order-app finish: the owner gets one "Client is happy" alert, only when the close is new', async () => {
  const t = setup();
  await seedOrder(t.db, DELIVERED);
  assertEquals((await t.h(post({ orderToken: TOKEN, action: 'finish' }))).status, 200);
  assertEquals((await t.h(post({ orderToken: TOKEN, action: 'finish' }))).status, 200);
  assertEquals(t.db.ownerAlerts.map((a) => [a.kind, a.title]), [['client_happy', 'Client is happy: #1001 · two_weeks']]);
});

Deno.test('order-app finish: 409 rounds_open while a round is queued, building or testing; nothing closes, starts or rings', async () => {
  for (const status of ['queued', 'building', 'testing'] as const) {
    const t = setup();
    const o = await seedOrder(t.db, DELIVERED);
    t.db.rounds.push({ id: 1, order_id: o.id, number: 1, status, sent_at: 'x', due_at: null, delivered_at: null, counted: true, raw_words: null });
    const res = await t.h(post({ orderToken: TOKEN, action: 'finish' }));
    assertEquals([res.status, await res.json()], [409, { error: 'rounds_open' }], status);
    assertEquals([!!o.closing_at, t.db.builds.length, t.db.ownerAlerts.length, t.calls.length], [false, 0, 0, 0], status);
  }
  const t = setup();
  const o = await seedOrder(t.db, DELIVERED);
  t.db.rounds.push({ id: 1, order_id: o.id, number: 1, status: 'delivered', sent_at: 'x', due_at: null, delivered_at: 'y', counted: true, raw_words: null });
  assertEquals((await t.h(post({ orderToken: TOKEN, action: 'finish' }))).status, 200);
});
