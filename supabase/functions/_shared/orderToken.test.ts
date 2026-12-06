import { assertEquals, assertMatch, assertNotEquals, assertRejects } from 'jsr:@std/assert@1';
import { derivedToken, draftToken, orderToken } from './orderToken.ts';

const SECRET = 'x'.repeat(32);
const ORDER_CS1 = '0c3eCCbg0OoBuR3nrKmAEBiPCXIMhZKMke40QgeIy7w'; // orderToken(SECRET, 'cs_1') before derivedToken existed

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

Deno.test('derivedToken: orderToken unchanged; draftToken uses the draft: purpose and differs from orderToken', async () => {
  assertEquals(await orderToken(SECRET, 'cs_1'), await derivedToken(SECRET, 'order', 'cs_1'));
  // pinned value: the generalisation must not change existing order links
  assertEquals(await orderToken(SECRET, 'cs_1'), ORDER_CS1);
  const d = await draftToken(SECRET, '00000000-0000-0000-0000-000000000001');
  assertMatch(d, /^[A-Za-z0-9_-]{43}$/);
  assertEquals(d, await derivedToken(SECRET, 'draft', '00000000-0000-0000-0000-000000000001'));
  assertNotEquals(d, await orderToken(SECRET, '00000000-0000-0000-0000-000000000001'));
  for (const s of [undefined, '', 'x'.repeat(31)]) {
    assertEquals(((await assertRejects(() => draftToken(s, 'id'))) as Error).message, 'no_token_secret');
  }
});
