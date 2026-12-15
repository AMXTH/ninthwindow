import { assertEquals } from 'jsr:@std/assert@1';
import { offerCard } from './offer.ts';
import { diyLines, priceQuote, quoteLines } from './quote.ts';

const base = { claudeCents: 1500, hostingCents: 0, hours: 6, baseCents: 15000, baseHours: 5, rateCents: 2500, marginPct: 5, creditCents: 2400 };

Deno.test('offerCard: the title per kind, the items, the quote lines, the do-it-yourself block and the finish date (ET)', () => {
  const q = { ...priceQuote(base), kind: 'full' as const, items: ['Sign-in', 'Shared lists'] };
  const c = offerCard(q, '2026-12-18');
  assertEquals(c.title, 'The full version');
  assertEquals(c.items, ['Sign-in', 'Shared lists']);
  assertEquals(c.lines, [...quoteLines(q), 'Doing it yourself:', ...diyLines(6), 'Estimated finish: Fri 18 Dec 2026']);
  assertEquals(offerCard({ ...q, kind: 'recommended' }, '2027-01-01').title, 'The recommended version');
  assertEquals(offerCard({ ...q, kind: 'recommended' }, '2027-01-01').lines.at(-1), 'Estimated finish: Fri 1 Jan 2027');
});
