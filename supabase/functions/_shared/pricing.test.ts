import { assertEquals } from 'jsr:@std/assert@1';
import { DEFAULT_PRICES, quote } from './pricing.ts';
import * as shared from '../../../packages/shared/src/pricing.ts';

Deno.test('copy matches packages/shared pricing.ts', () => {
  assertEquals(DEFAULT_PRICES, shared.DEFAULT_PRICES);
  assertEquals(quote.toString(), shared.quote.toString());
  assertEquals(quote('two_weeks', 20, DEFAULT_PRICES), shared.quote('two_weeks', 20, shared.DEFAULT_PRICES));
});
