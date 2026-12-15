import { assertEquals } from 'jsr:@std/assert@1';
import { dayLine, deadline, etToday, isSellingPlan, readPrices } from './orders.ts';
import { DEFAULT_PRICES, quote } from './pricing.ts';
import { PLAN_RULES } from './db.ts';

Deno.test('deadline: a client deadline in Eastern time with the hour, labelled ET, never a day late', () => {
  assertEquals(deadline('2026-12-10T10:00:00.000Z'), 'Thu 10 Dec, 5:00 am ET');
  // 00:00-05:00 UTC is still the day before in New York (EST is UTC-5): UTC would read a day late
  assertEquals(deadline('2026-12-11T00:00:00Z'), 'Thu 10 Dec, 7:00 pm ET');
  assertEquals(deadline('2026-12-11T04:59:00Z'), 'Thu 10 Dec, 11:59 pm ET');
  assertEquals(deadline('2026-12-11T05:00:00Z'), 'Fri 11 Dec, 12:00 am ET');
  assertEquals(deadline('2026-12-11T20:30:00Z'), 'Fri 11 Dec, 3:30 pm ET');
  // summer time (EDT, UTC-4) is still ET, and its edge is 04:00 UTC
  assertEquals(deadline('2027-07-01T03:15:00Z'), 'Wed 30 Jun, 11:15 pm ET');
  assertEquals(deadline('2027-07-01T04:00:00Z'), 'Thu 1 Jul, 12:00 am ET');
});

Deno.test('deadline: empty for no date or a bad one', () => {
  assertEquals(deadline(null), '');
  assertEquals(deadline(undefined), '');
  assertEquals(deadline('nope'), '');
});

Deno.test('dayLine: the day and year in Eastern time, for the brief PDF', () => {
  assertEquals(dayLine('2026-12-10T10:00:00Z'), 'Thu 10 Dec 2026');
  assertEquals(dayLine('2027-01-01T04:30:00Z'), 'Thu 31 Dec 2026');
  assertEquals(dayLine('2027-01-01T05:00:00Z'), 'Fri 1 Jan 2027');
  assertEquals(dayLine(null), '');
  assertEquals(dayLine('nope'), '');
});

Deno.test("etToday: the owner's date, which runs behind UTC's until 05:00 UTC (04:00 in summer)", () => {
  assertEquals(etToday(new Date('2026-12-11T04:59:00Z')), '2026-12-10');
  assertEquals(etToday(new Date('2026-12-11T05:00:00Z')), '2026-12-11');
  assertEquals(etToday(new Date('2027-07-01T03:59:00Z')), '2027-06-30');
  assertEquals(etToday(new Date('2027-07-01T04:00:00Z')), '2027-07-01');
});

Deno.test('basic plan: the $39 start, $15 fee + $24 hold, in both tiers', () => {
  assertEquals(quote('basic', 0, DEFAULT_PRICES), { tier: 'founding', fee: 1500, total: 3900, hold: 2400, preview: 2000 });
  assertEquals(quote('basic', 50, DEFAULT_PRICES), { tier: 'standard', fee: 1500, total: 3900, hold: 2400, preview: 2000 });
  assertEquals(PLAN_RULES.basic, { hours: 7 * 24, roundsMax: 1, roundsPerDay: null });
});

Deno.test('readPrices requires basic', () => {
  assertEquals(readPrices(DEFAULT_PRICES, 20)?.founding.plans.basic, 3900);
  const bad = structuredClone(DEFAULT_PRICES) as unknown as { standard: { plans: Record<string, number> } };
  delete bad.standard.plans.basic;
  assertEquals(readPrices(bad, 20), null);
});

Deno.test('isSellingPlan: only basic is sold', () => {
  assertEquals(isSellingPlan('basic'), true);
  assertEquals(isSellingPlan('starter'), false);
  assertEquals(isSellingPlan(null), false);
});
