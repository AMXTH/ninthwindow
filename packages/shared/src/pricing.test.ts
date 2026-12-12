import { expect, test } from 'vitest';
import { DEFAULT_PRICES, quote } from './pricing.ts';

test('founding prices up to and including the 20th paid order', () => {
  const s = DEFAULT_PRICES;
  expect(quote('starter', 0, s)).toEqual({ tier: 'founding', fee: 1500, total: 4900, hold: 3400, preview: 2000 });
  expect(quote('thirty_days', 19, s)).toEqual({ tier: 'founding', fee: 1500, total: 14900, hold: 13400, preview: 2000 });
  expect(quote('two_weeks', 20, s)).toEqual({ tier: 'standard', fee: 1900, total: 14900, hold: 13000, preview: 2000 });
});
test('default price tables match constraints', () => {
  expect(DEFAULT_PRICES.foundingLimit).toBe(20);
  expect(DEFAULT_PRICES.founding).toEqual({ fee: 1500, preview: 2000, plans: { starter: 4900, two_weeks: 9900, thirty_days: 14900 } });
  expect(DEFAULT_PRICES.standard).toEqual({ fee: 1900, preview: 2000, plans: { starter: 7900, two_weeks: 14900, thirty_days: 19900 } });
});
