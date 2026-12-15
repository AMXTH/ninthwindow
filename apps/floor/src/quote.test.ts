import { expect, test } from 'vitest';
import { diyLine, etaDate, priceQuote, quoteLines } from './quote.ts';
// The Deno source as text: the Floor can't import Deno code, so its copy is checked against it here.
import deno from '../../../supabase/functions/_shared/quote.ts?raw';
import floor from './quote.ts?raw';

test('the Floor copy matches supabase/functions/_shared/quote.ts apart from the local helpers', () => {
  const body = (s: string, from: RegExp) => s.slice(s.search(from));
  expect(body(floor, /export type QuoteInput/)).toBe(body(deno, /export type QuoteInput/));
});

test('the copy prices the worked example', () => {
  const q = priceQuote({ claudeCents: 1500, hostingCents: 0, hours: 6, rateCents: 4000, marginPct: 15, creditCents: 2400 });
  expect([q.totalCents, q.halfCents]).toEqual([26900, 13500]);
  expect(quoteLines(q)[4]).toBe("Total: $269.00 (half to start, half when you're happy)");
  expect(etaDate(new Date('2026-12-15T15:00:00Z'), 0, 6, 15)).toBe('2026-12-18');
  expect(diyLine(6)).toContain('18–30 hours');
});
