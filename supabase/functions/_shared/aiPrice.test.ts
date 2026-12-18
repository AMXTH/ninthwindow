import { assertEquals } from 'jsr:@std/assert@1';
import { priceFor, priceUsd, readUsage } from './aiPrice.ts';

const u = (i: number, o: number, r = 0, w = 0) => ({ input_tokens: i, output_tokens: o, cache_read_input_tokens: r, cache_creation_input_tokens: w });

Deno.test('priceUsd: Opus $4 in / $20 out, cache read $0.20, cache write 1.25x input', () => {
  assertEquals(priceUsd('claude-opus-5-5', u(1_000_000, 0)), 4);
  assertEquals(priceUsd('claude-opus-5-5', u(0, 1_000_000)), 20);
  assertEquals(priceUsd('claude-opus-5-5', u(0, 0, 1_000_000)), 0.2);
  assertEquals(priceUsd('claude-opus-5-5', u(0, 0, 0, 1_000_000)), 5);
  // a typical draft: 20k in, 8k out
  assertEquals(priceUsd('claude-opus-5-5', u(20_000, 8_000)), 0.24);
});

Deno.test('priceUsd: Sonnet $2 / $10 (cache read $0.10), Haiku $0.10 / $0.50 (cache read $0.01)', () => {
  assertEquals(priceUsd('claude-sonnet-5-5', u(1_000_000, 1_000_000, 1_000_000, 1_000_000)), 2 + 10 + 0.1 + 2.5);
  assertEquals(priceUsd('claude-haiku-5-5', u(1_000_000, 1_000_000, 1_000_000, 1_000_000)), 0.1 + 0.5 + 0.01 + 0.125);
  assertEquals(priceUsd('claude-haiku-5-5', u(3_000, 500)), 0.0006);
});

Deno.test('priceFor: a dated id takes its family price; an unknown model is priced as Opus', () => {
  assertEquals(priceFor('claude-haiku-5-5-20261001'), priceFor('claude-haiku-5-5'));
  assertEquals(priceFor('claude-mystery-9'), priceFor('claude-opus-5-5'));
  assertEquals(priceFor('claude-haiku-5-55'), priceFor('claude-opus-5-5')); // not a prefix match on a longer id
  assertEquals(priceUsd('', u(1_000_000, 0)), 4);
});

Deno.test('priceUsd: 4 decimal places, at most $100', () => {
  assertEquals(priceUsd('claude-haiku-5-5', u(1, 1)), 0);
  assertEquals(priceUsd('claude-opus-5-5', u(0, 10_000_000)), 100);
});

Deno.test('readUsage: missing, negative or odd counts are 0; no object is null', () => {
  assertEquals(readUsage({ input_tokens: 10, output_tokens: 'x', cache_read_input_tokens: -3 }), u(10, 0));
  assertEquals(readUsage(null), null);
  assertEquals(readUsage([1]), null);
  assertEquals(readUsage(undefined), null);
});
