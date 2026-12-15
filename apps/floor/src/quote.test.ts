import { expect, test } from 'vitest';
import { diyLines, etaDate, priceQuote, quoteLines } from './quote.ts';
// The Deno source as text: the Floor can't import Deno code, so its copy is checked against it here.
import deno from '../../../supabase/functions/_shared/quote.ts?raw';
import floor from './quote.ts?raw';

test('the Floor copy matches supabase/functions/_shared/quote.ts apart from the local helpers', () => {
  const body = (s: string, from: RegExp) => s.slice(s.search(from));
  expect(body(floor, /export type QuoteInput/)).toBe(body(deno, /export type QuoteInput/));
});

test('the copy prices the worked example', () => {
  const q = priceQuote({ claudeCents: 3000, hostingCents: 0, hours: 12, baseCents: 15000, baseHours: 5, rateCents: 2500, marginPct: 5, creditCents: 2400 });
  expect([q.totalCents, q.halfCents]).toEqual([34900, 17500]);
  expect(quoteLines(q)[1]).toBe('Extra hours, 7 at $25: $175.00');
  expect(quoteLines(q)[5]).toBe("Total: $349.00 (half to start, half at the halfway check)");
  expect(etaDate(new Date('2026-12-15T15:00:00Z'), 0, 6, 15)).toBe('2026-12-18');
  expect(diyLines(6)[2]).toBe("Your time: about 18–30 hours, more if you're new to this");
});
