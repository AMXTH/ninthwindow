import { assert, assertEquals } from 'jsr:@std/assert@1';
import { hashPairCode, newPairCode, normalizePairCode, PAIR_ALPHABET } from './pairCode.ts';
import { hashToken } from './tokens.ts';

Deno.test('pair codes: 6 characters from the alphabet, normalized, hashed as typed in any case', async () => {
  for (let i = 0; i < 200; i++) {
    const c = newPairCode();
    assertEquals(c.length, 6);
    assert([...c].every((ch) => PAIR_ALPHABET.includes(ch)));
  }
  assertEquals(normalizePairCode(' abc234 '), 'ABC234');
  assertEquals(normalizePairCode('ABCDE1'), null); // 1 is not in the alphabet
  assertEquals(normalizePairCode('ABCDEO'), null); // nor O
  assertEquals(normalizePairCode('ABCDE'), null);
  assertEquals(normalizePairCode(123456), null);
  assertEquals(await hashPairCode('abc234'), await hashToken('ABC234'));
});
