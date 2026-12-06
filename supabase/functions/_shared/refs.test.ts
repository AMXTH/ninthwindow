import { assertEquals } from 'jsr:@std/assert@1';
import { normaliseRefUrl, validRefLink, validRefLinks } from './refs.ts';
import * as shared from '../../../packages/shared/src/refs.ts';

Deno.test('copy matches packages/shared refs.ts', () => {
  assertEquals(validRefLink.toString(), shared.validRefLink.toString());
  assertEquals(validRefLinks.toString(), shared.validRefLinks.toString());
  assertEquals(normaliseRefUrl.toString(), shared.normaliseRefUrl.toString());
});
