import { assertEquals } from 'jsr:@std/assert@1';
import { ownerReq, setupOwner } from '../_shared/orderTestKit.ts';
import { TIDY_SYSTEM } from '../_shared/notesAi.ts';
import { makeHandler } from './index.ts';

type Body = { system: string; messages: { content: string }[] };

/** The owner's fake auth plus a fake Claude that answers the tidy prompt. */
function setup(opts: { user?: string | null; tidy?: (user: string) => unknown } = {}) {
  const calls: Body[] = [];
  const s = setupOwner({
    user: opts.user,
    env: { ANTHROPIC_API_KEY: 'sk-test' },
    other: (url, init) => {
      if (url !== 'https://api.anthropic.com/v1/messages') return undefined;
      const b = JSON.parse(init!.body as string) as Body;
      calls.push(b);
      if (b.system !== TIDY_SYSTEM || !opts.tidy) return new Response('{}', { status: 500 });
      return Response.json({ usage: { input_tokens: 2_000, output_tokens: 400 }, content: [{ type: 'tool_use', name: 'submit_cards', input: opts.tidy(b.messages[0].content) }] });
    },
  });
  return { ...s, calls, post: (body: unknown) => makeHandler(s.deps)(ownerReq(body)) };
}
const blue = () => ({ items: [{ from: 'make it blue', text: 'Make it blue', kind: 'change' }] });

Deno.test('owner-tidy: refuses a stranger (401) and a non-owner (403) without calling Claude', async () => {
  for (const [user, status] of [[null, 401], ['someone-else', 403]] as const) {
    const s = setup({ user, tidy: blue });
    assertEquals((await s.post({ words: 'make it blue' })).status, status);
    assertEquals(s.calls.length, 0);
  }
});

Deno.test('owner-tidy: the owner gets items; current is context and is not repeated', async () => {
  const s = setup({
    tidy: () => ({ items: [{ from: 'make it blue', text: 'Make it blue', kind: 'change' }, { from: 'add a logo', text: 'Add a logo', kind: 'change' }] }),
  });
  const res = await s.post({ words: 'um make it blue and add a logo', current: [{ text: 'Add a logo', kind: 'change' }, { nope: 1 }] });
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { items: [{ text: 'Make it blue', kind: 'change' }] });
  assertEquals(s.calls[0]!.messages[0]!.content.includes('Add a logo'), true);
});

Deno.test('owner-tidy: bad words are 400, over 24,000 characters is 413, nothing traceable is 422, Claude failing is 502', async () => {
  const s = setup({ tidy: blue });
  for (const w of [undefined, 5, '   ']) assertEquals((await s.post({ words: w })).status, 400);
  assertEquals((await s.post({ words: 'a'.repeat(24_001) })).status, 413);
  const t = setup({ tidy: () => ({ items: [{ from: 'teleport', text: 'Teleport', kind: 'change' }] }) });
  const r = await t.post({ words: 'make it blue' });
  assertEquals([r.status, await r.json()], [422, { error: 'nothing_found' }]);
  const u = setup(); // Claude answers 500
  const f = await u.post({ words: 'make it blue secretword' });
  assertEquals([f.status, await f.json()], [502, { error: 'tidy_failed' }]);
});

Deno.test('owner-tidy: the 31st tidy within an hour is 429 rate_limited', async () => {
  const s = setup({ tidy: blue });
  for (let i = 0; i < 30; i++) assertEquals((await s.post({ words: 'make it blue' })).status, 200, String(i));
  const r = await s.post({ words: 'make it blue' });
  assertEquals([r.status, await r.json()], [429, { error: 'rate_limited' }]);
});

Deno.test('owner-tidy: answers CORS for https://ninthwindow.app', async () => {
  const s = setup({ tidy: blue });
  const res = await s.post({ words: 'make it blue' });
  assertEquals(res.headers.get('access-control-allow-origin'), 'https://ninthwindow.app');
});

Deno.test('owner-tidy: AI spend: a tidy records its cost (source tidy, no ref)', async () => {
  const s = setup({ tidy: blue });
  assertEquals((await s.post({ words: 'make it blue' })).status, 200);
  assertEquals(s.db.aiSpend.map(({ at: _, ...r }) => r), [{ source: 'tidy', ref: null, model: 'claude-haiku-5-5', costUsd: 0.0004 }]);
});
