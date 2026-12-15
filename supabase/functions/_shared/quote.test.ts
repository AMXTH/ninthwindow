import { assertEquals } from 'jsr:@std/assert@1';
import { diyLine, etaDate, priceQuote, quoteLines } from './quote.ts';

const base = { claudeCents: 1500, hostingCents: 0, hours: 6, rateCents: 4000, marginPct: 15, creditCents: 2400 };

Deno.test('the worked example: 26900 total, 13500 first half', () => {
  const q = priceQuote(base);
  assertEquals([q.laborCents, q.subtotalCents, q.marginCents, q.totalCents, q.halfCents, q.pastLine], [24000, 25500, 3825, 26900, 13500, false]);
});

Deno.test('12 hours is 54500', () => assertEquals(priceQuote({ ...base, hours: 12 }).totalCents, 54500));

Deno.test('past our line over $1,000', () => {
  assertEquals(priceQuote({ ...base, hours: 30 }).pastLine, true);
  assertEquals(priceQuote({ ...base, hours: 6 }).pastLine, false);
});

Deno.test('an odd-dollar total rounds the first half up', () => {
  const q = priceQuote({ ...base, hours: 6, claudeCents: 1500 + 100 }); // 26925+115 -> 27040 -> 27000
  assertEquals(q.halfCents % 100, 0);
  assertEquals(q.halfCents, Math.ceil(q.totalCents / 2 / 100) * 100);
});

Deno.test('etaDate counts from the ET date, never before tomorrow', () => {
  assertEquals(etaDate(new Date('2026-12-15T15:00:00Z'), 0, 6, 15), '2026-12-18');
  assertEquals(etaDate(new Date('2026-12-15T15:00:00Z'), 30, 6, 15), '2027-01-01');
  assertEquals(etaDate(new Date('2026-12-15T15:00:00Z'), 0, 0.1, 60), '2026-12-16');
  // 02:00 UTC on the 16th is still the 15th in Eastern time
  assertEquals(etaDate(new Date('2026-12-16T02:00:00Z'), 0, 6, 15), '2026-12-18');
});

Deno.test('quoteLines for the worked example', () => {
  assertEquals(quoteLines(priceQuote(base)), [
    'Claude build work: $15.00',
    'Review and setup, 6 hours: $240.00',
    'Margin (15%): $38.25',
    'Your $24 start, credited: −$24.00',
    "Total: $269.00 (half to start, half when you're happy)",
  ]);
});

Deno.test('quoteLines shows hosting only when above zero', () => {
  const l = quoteLines(priceQuote({ ...base, hostingCents: 500 }));
  assertEquals(l[1], 'Hosting: $5.00');
  assertEquals(l.length, 6);
});

Deno.test('diyLine', () => {
  assertEquals(diyLine(6), 'Doing it yourself: an AI plan at about $20 a month, plus an estimated 18–30 hours of your own time.');
});
