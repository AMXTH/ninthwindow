import { assertEquals } from 'jsr:@std/assert@1';
import { hashToken, newToken } from './tokens.ts';
import * as shared from '../../../packages/shared/src/tokens.ts';

Deno.test('copy matches packages/shared tokens.ts', async () => {
  assertEquals(await hashToken('fixed-input'), await shared.hashToken('fixed-input'));
  assertEquals(newToken().length, 43);
  assertEquals(hashToken.toString(), shared.hashToken.toString());
  assertEquals(newToken.toString(), shared.newToken.toString());
});
