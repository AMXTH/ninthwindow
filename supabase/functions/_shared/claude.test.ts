import { assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { callClaude, callClaudeJson } from './claude.ts';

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
  assertEquals(await code((() => Promise.resolve(new Response('', { status: 500 }))) as unknown as typeof fetch), 'claude_http_500');
  assertEquals(await code((() => Promise.resolve(new Response('not json'))) as unknown as typeof fetch), 'claude_invalid');
  assertEquals(await code((() => Promise.reject(new TypeError('secret detail'))) as unknown as typeof fetch), 'claude_network');
  assertEquals(await code((() => Promise.reject(new DOMException('x', 'TimeoutError'))) as unknown as typeof fetch), 'claude_timeout');
  assertEquals(await code((() => Promise.reject(new Error('x'))) as unknown as typeof fetch, ''), 'claude_no_key');
});

// --- callClaudeJson: structured output, adaptive thinking, server-side fallback (brief drafts) ---

const jsonOpts = { model: 'claude-opus-5-5', system: 'sys', content: [{ type: 'text', text: 'hi' }], schema, maxTokens: 16_000, effort: 'medium' as const, timeoutMs: 1000 };
const reply = (body: unknown) => (() => Promise.resolve(Response.json(body))) as unknown as typeof fetch;

Deno.test('callClaudeJson posts output_config with the schema, adaptive thinking and the fallback beta; no tools', async () => {
  let seen: { url: string; init: RequestInit } | undefined;
  const f = ((url: string, init: RequestInit) => {
    seen = { url, init };
    return Promise.resolve(Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'thinking', thinking: '...' }, { type: 'text', text: '{"a":1}' }],
    }));
  }) as unknown as typeof fetch;
  assertEquals(await callClaudeJson(jsonOpts, f, 'k'), { a: 1 });
  assertEquals(seen!.url, 'https://api.anthropic.com/v1/messages');
  const h = seen!.init.headers as Record<string, string>;
  assertEquals([h['x-api-key'], h['anthropic-version'], h['anthropic-beta'], h['content-type']],
    ['k', '2023-06-01', 'server-side-fallback-2026-07-01', 'application/json']);
  const body = JSON.parse(seen!.init.body as string);
  assertEquals(body, {
    model: 'claude-opus-5-5', max_tokens: 16_000, system: 'sys', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    thinking: { type: 'adaptive' }, output_config: { effort: 'medium', format: { type: 'json_schema', schema } }, fallbacks: 'default',
  });
  for (const k of ['tools', 'tool_choice', 'temperature', 'top_p']) assertEquals(k in body, false);
});

Deno.test('callClaudeJson failures carry content-free codes', async () => {
  const code = async (f: typeof fetch, key = 'k') => {
    try { await callClaudeJson({ ...jsonOpts, timeoutMs: 30 }, f, key); } catch (e) { return (e as Error).message; }
  };
  assertEquals(await code(reply({ stop_reason: 'refusal', content: [] })), 'claude_refusal');
  assertEquals(await code(reply({ stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"a"' }] })), 'claude_truncated');
  assertEquals(await code(reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }] })), 'claude_invalid');
  assertEquals(await code(reply({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'x' }] })), 'claude_invalid');
  assertEquals(await code((() => Promise.resolve(new Response('', { status: 400 }))) as unknown as typeof fetch), 'claude_http_400');
  const credit = JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } });
  assertEquals(await code((() => Promise.resolve(new Response(credit, { status: 400 }))) as unknown as typeof fetch), 'claude_credit');
  const limit = JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.' } });
  assertEquals(await code((() => Promise.resolve(new Response(limit, { status: 400 }))) as unknown as typeof fetch), 'claude_limit');
  assertEquals(await code((() => Promise.resolve(new Response('{"error":{"message":"overloaded"}}', { status: 529 }))) as unknown as typeof fetch), 'claude_http_529');
  assertEquals(await code((() => Promise.resolve(new Response('not json'))) as unknown as typeof fetch), 'claude_invalid');
  assertEquals(await code((() => Promise.reject(new TypeError('secret detail'))) as unknown as typeof fetch), 'claude_network');
  const hang = ((_u: string, init: RequestInit) =>
    new Promise((_, rej) => init.signal!.addEventListener('abort', () => rej(new DOMException('x', 'AbortError'))))) as unknown as typeof fetch;
  assertEquals(await code(hang), 'claude_timeout');
  assertEquals(await code(reply({}), ''), 'claude_no_key');
});

// --- the meter (AI spend warnings) ---
type MeterEvent = Parameters<import('./claude.ts').ClaudeMeter>[0];
const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 5, cache_creation_input_tokens: 0 };

Deno.test('meter: callClaude reports the answering model and usage after a 200', async () => {
  const seen: MeterEvent[] = [];
  const f = (() => Promise.resolve(Response.json({
    model: 'claude-haiku-5-5-20261001', usage, content: [{ type: 'tool_use', name: 'submit_cards', input: { cards: [] } }],
  }))) as unknown as typeof fetch;
  assertEquals(await callClaude('s', 'u', schema, f, 'k', undefined, (e) => { seen.push(e); }), { cards: [] });
  assertEquals(seen, [{ model: 'claude-haiku-5-5-20261001', usage }]);
});

Deno.test('meter: a 200 without a model is priced as the model asked for; without usage nothing is reported', async () => {
  const seen: MeterEvent[] = [];
  const f = (() => Promise.resolve(Response.json({ usage: { input_tokens: 3 }, stop_reason: 'end_turn', content: [{ type: 'text', text: '{"a":1}' }] }))) as unknown as typeof fetch;
  await callClaudeJson({ model: 'claude-opus-5-5', system: 's', content: [], schema, maxTokens: 10, effort: 'low', timeoutMs: 1000 }, f, 'k', (e) => { seen.push(e); });
  assertEquals(seen, [{ model: 'claude-opus-5-5', usage: { input_tokens: 3, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }]);
  const bare = (() => Promise.resolve(Response.json({ content: [{ type: 'tool_use', name: 'submit_cards', input: {} }] }))) as unknown as typeof fetch;
  const none: MeterEvent[] = [];
  await callClaude('s', 'u', schema, bare, 'k', undefined, (e) => { none.push(e); });
  assertEquals(none, []);
});

Deno.test('meter: a billed answer that is then refused reports usage and the code; a refused call only the code', async () => {
  const seen: MeterEvent[] = [];
  const cut = (() => Promise.resolve(Response.json({ model: 'claude-sonnet-5-5', usage, stop_reason: 'max_tokens', content: [] }))) as unknown as typeof fetch;
  await assertRejects(() => callClaudeJson({ model: 'claude-opus-5-5', system: 's', content: [], schema, maxTokens: 10, effort: 'low', timeoutMs: 1000 },
    cut, 'k', (e) => { seen.push(e); }), Error, 'claude_truncated');
  assertEquals(seen, [{ model: 'claude-sonnet-5-5', usage }, { error: 'claude_truncated' }]);

  const limit: MeterEvent[] = [];
  const spent = (() => Promise.resolve(Response.json({ error: { message: 'You have reached your specified API usage limits.' } }, { status: 400 }))) as unknown as typeof fetch;
  await assertRejects(() => callClaude('s', 'u', schema, spent, 'k', undefined, (e) => { limit.push(e); }), Error, 'claude_limit');
  assertEquals(limit, [{ error: 'claude_limit' }]);

  const nokey: MeterEvent[] = [];
  await assertRejects(() => callClaude('s', 'u', schema, spent, '', undefined, (e) => { nokey.push(e); }), Error, 'claude_no_key');
  assertEquals(nokey, [{ error: 'claude_no_key' }]);
});

Deno.test('meter: a meter that throws never changes the answer', async () => {
  const f = (() => Promise.resolve(Response.json({ usage, content: [{ type: 'tool_use', name: 'submit_cards', input: { ok: 1 } }] }))) as unknown as typeof fetch;
  assertEquals(await callClaude('s', 'u', schema, f, 'k', undefined, () => { throw new Error('boom'); }), { ok: 1 });
  const bad = (() => Promise.resolve(new Response('{}', { status: 529 }))) as unknown as typeof fetch;
  await assertRejects(() => callClaude('s', 'u', schema, bad, 'k', undefined, () => Promise.reject(new Error('boom'))), Error, 'claude_http_529');
});
