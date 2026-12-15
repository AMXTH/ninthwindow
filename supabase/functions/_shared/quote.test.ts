import { assertEquals } from 'jsr:@std/assert@1';
import { diyLines, etaDate, priceQuote, type Quote, quoteLines } from './quote.ts';

// The full version at the owner's defaults: $150 covers the first 5 hours, then $25 an hour, 5% margin, $24 credit.
const full = { claudeCents: 1500, hostingCents: 0, hours: 5, baseCents: 15000, baseHours: 5, rateCents: 2500, marginPct: 5, creditCents: 2400 };
// The recommended version: $75 covers the first 3 hours.
const rec = { ...full, hours: 3, baseCents: 7500, baseHours: 3 };

const totals = (hours: number, claudeCents: number) => {
  const q = priceQuote({ ...full, hours, claudeCents });
  return [q.totalCents, q.halfCents];
};

Deno.test('5 hours, $15 AI use: the base alone, $149 total, $75 first half', () => {
  const q = priceQuote(full);
  // (15000 + 1500) x 1.05 = 17325 - 2400 = 14925 -> 14900
  assertEquals([q.laborCents, q.subtotalCents, q.marginCents, q.totalCents, q.halfCents, q.pastLine], [15000, 16500, 825, 14900, 7500, false]);
});

Deno.test('8 hours, $20: $233, half $117', () => assertEquals(totals(8, 2000), [23300, 11700]));
Deno.test('12 hours, $30: $349, half $175', () => assertEquals(totals(12, 3000), [34900, 17500]));
// (15000 + 15 x 2500 + 4500) x 1.05 - 2400 = 57450, exactly $574.50: Math.round takes it up to $575
Deno.test('20 hours, $45: $575 (574.50 rounds up)', () => assertEquals(totals(20, 4500)[0], 57500));
Deno.test('30 hours, $60: $853', () => assertEquals(totals(30, 6000)[0], 85300));

Deno.test('fewer hours than the base covers still pay the base', () => {
  assertEquals(priceQuote({ ...full, hours: 2 }).laborCents, 15000);
});

Deno.test('the recommended version: 3 hours, $15 -> 7050 -> $71, half $36', () => {
  const q = priceQuote(rec);
  assertEquals([q.laborCents, q.totalCents, q.halfCents], [7500, 7100, 3600]);
});

Deno.test('past our line over $1,000', () => {
  assertEquals(priceQuote({ ...full, hours: 40 }).pastLine, true); // (15000 + 87500 + 1500) x 1.05 - 2400 = 106800
  assertEquals(priceQuote({ ...full, hours: 30, claudeCents: 6000 }).pastLine, false);
});

Deno.test('an odd-dollar total rounds the first half up', () => {
  const q = priceQuote(full);
  assertEquals(q.totalCents % 200, 100);
  assertEquals(q.halfCents, Math.ceil(q.totalCents / 2 / 100) * 100);
});

Deno.test('etaDate counts from the ET date, never before tomorrow', () => {
  assertEquals(etaDate(new Date('2026-12-15T15:00:00Z'), 0, 6, 15), '2026-12-18');
  assertEquals(etaDate(new Date('2026-12-15T15:00:00Z'), 30, 6, 15), '2027-01-01');
  assertEquals(etaDate(new Date('2026-12-15T15:00:00Z'), 0, 0.1, 60), '2026-12-16');
  // 02:00 UTC on the 16th is still the 15th in Eastern time
  assertEquals(etaDate(new Date('2026-12-16T02:00:00Z'), 0, 6, 15), '2026-12-18');
});

Deno.test('quoteLines: the base, the extra hours, AI use, margin, credit and total', () => {
  assertEquals(quoteLines(priceQuote({ ...full, hours: 12, claudeCents: 3000 })), [
    'Build, first 5 hours: $150.00',
    'Extra hours, 7 at $25: $175.00',
    'AI use: $30.00',
    'Margin (5%): $17.75',
    'Your $24 start, credited: −$24.00',
    "Total: $349.00 (half to start, half at the halfway check)",
  ]);
});

Deno.test('quoteLines: no extra-hours line within the base; one extra hour reads as one', () => {
  assertEquals(quoteLines(priceQuote(full)).slice(0, 2), ['Build, first 5 hours: $150.00', 'AI use: $15.00']);
  assertEquals(quoteLines(priceQuote({ ...full, hours: 6 }))[1], '1 extra hour at $25: $25.00');
  assertEquals(quoteLines(priceQuote(rec))[0], 'Build, first 3 hours: $75.00');
});

Deno.test('quoteLines shows hosting only when above zero', () => {
  const l = quoteLines(priceQuote({ ...full, hostingCents: 500 }));
  assertEquals(l[2], 'Hosting: $5.00');
  assertEquals(l.length, 6);
});

// A quote frozen before the base price (Plan 4a's first formula) has no baseCents or baseHours: it keeps its old wording
// and its stored totals, so the client sees and pays exactly what was offered.
const OLD: Quote = {
  claudeCents: 1500, hostingCents: 0, hours: 6, rateCents: 4000, marginPct: 15, creditCents: 2400, laborCents: 24000,
  subtotalCents: 25500, marginCents: 3825, totalCents: 26900, halfCents: 13500, pastLine: false,
};

Deno.test('quoteLines: an older frozen quote (no base) keeps its old wording and totals', () => {
  assertEquals(quoteLines(OLD), [
    'Claude build work: $15.00',
    'Review and setup, 6 hours: $240.00',
    'Margin (15%): $38.25',
    'Your $24 start, credited: −$24.00',
    "Total: $269.00 (half to start, half at the halfway check)",
  ]);
});

Deno.test('diyLines: the plan, the extra AI use, your time, and the sum', () => {
  assertEquals(diyLines(6), [
    'AI plan: about $20 a month',
    "Extra AI usage when a build runs past a plan's limits: about $12–$30",
    "Your time: about 18–30 hours, more if you're new to this",
    'About $32–$50, plus your time. The brief and the plan are yours either way.',
  ]);
  assertEquals(diyLines(12)[3], 'About $44–$80, plus your time. The brief and the plan are yours either way.');
});
