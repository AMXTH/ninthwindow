import { assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { callClaude } from './claude.ts';

const schema = { type: 'object' };

Deno.test('posts the forced-tool request and returns the tool_use input', async () => {
  let seen: { url: string; init: RequestInit } | undefined;
  const f = ((url: string, init: RequestInit) => {
    seen = { url, init };
    return Promise.resolve(Response.json({ content: [{ type: 'text', text: 'hi' }, { type: 'tool_use', name: 'submit_cards', input: { cards: [] } }] }));
  }) as unknown as typeof fetch;
  assertEquals(await callClaude('sys', 'usr', schema, f, 'k'), { cards: [] });
  assertEquals(seen!.url, 'https://api.anthropic.com/v1/messages');
  const h = seen!.init.headers as Record<string, string>;
  assertEquals(h['x-api-key'], 'k');
  assertEquals(h['anthropic-version'], '2023-06-01');
  const body = JSON.parse(seen!.init.body as string);
  assertEquals(body.model, 'claude-haiku-5-5');
  assertEquals(body.tool_choice, { type: 'tool', name: 'submit_cards' });
  assertEquals(body.tools[0].input_schema, schema);
  assertEquals(body.system, 'sys');
});

Deno.test('rejects on http error, missing tool_use and missing key', async () => {
  const bad = (() => Promise.resolve(new Response('{}', { status: 500 }))) as unknown as typeof fetch;
  await assertRejects(() => callClaude('s', 'u', schema, bad, 'k'));
  const none = (() => Promise.resolve(Response.json({ content: [{ type: 'text', text: 'x' }] }))) as unknown as typeof fetch;
  await assertRejects(() => callClaude('s', 'u', schema, none, 'k'));
  await assertRejects(() => callClaude('s', 'u', schema, none, ''));
});

Deno.test('aborts after the timeout', async () => {
  const hang = ((_u: string, init: RequestInit) =>
    new Promise((_, rej) => init.signal!.addEventListener('abort', () => rej(new Error('aborted'))))) as unknown as typeof fetch;
  await assertRejects(() => callClaude('s', 'u', schema, hang, 'k', 30));
});

Deno.test('failures carry content-free codes', async () => {
  const code = async (f: typeof fetch, key = 'k') => {
    try { await callClaude('s', 'u', schema, f, key, 30); } catch (e) { return (e as Error).message; }
  };
  assertEquals(await code((() => Promise.resolve(new Response('', { status: 500 }))) as unknown as typeof fetch), 'claude_http');
  assertEquals(await code((() => Promise.resolve(new Response('not json'))) as unknown as typeof fetch), 'claude_invalid');
  assertEquals(await code((() => Promise.reject(new TypeError('secret detail'))) as unknown as typeof fetch), 'claude_network');
  assertEquals(await code((() => Promise.reject(new DOMException('x', 'TimeoutError'))) as unknown as typeof fetch), 'claude_timeout');
  assertEquals(await code((() => Promise.reject(new Error('x'))) as unknown as typeof fetch, ''), 'claude_no_key');
});
