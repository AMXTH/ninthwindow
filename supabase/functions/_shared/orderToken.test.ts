import { assertEquals, assertMatch, assertNotEquals, assertRejects } from 'jsr:@std/assert@1';
import { orderToken } from './orderToken.ts';

const SECRET = 'x'.repeat(32);

Deno.test('orderToken: deterministic per session, 43-char base64url, differs by session and secret', async () => {
  const a = await orderToken(SECRET, 'cs_1');
  assertEquals(a, await orderToken(SECRET, 'cs_1'));
  assertMatch(a, /^[A-Za-z0-9_-]{43}$/);
  assertNotEquals(a, await orderToken(SECRET, 'cs_2'));
  assertNotEquals(a, await orderToken('y'.repeat(32), 'cs_1'));
});

Deno.test('orderToken: missing or short secret fails closed with no_token_secret', async () => {
  for (const s of [undefined, '', 'x'.repeat(31)]) {
    const e = await assertRejects(() => orderToken(s, 'cs_1'));
    assertEquals((e as Error).message, 'no_token_secret');
  }
});
