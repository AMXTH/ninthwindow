import { describe, expect, it } from 'vitest';
import { dueBy, headline, shortDate } from './Order.tsx';

describe('shortDate: the page\'s short dates, built from Intl parts (not by splitting a formatted string)', () => {
  it('reads "Thu 10 Dec" in the given time zone', () => {
    expect(shortDate('2026-12-10T10:00:00Z', 'UTC')).toBe('Thu 10 Dec');
    expect(shortDate('2026-12-11T05:00:00Z', 'America/Los_Angeles')).toBe('Thu 10 Dec');
    expect(shortDate('2026-12-11T05:00:00Z', 'Europe/London')).toBe('Fri 11 Dec');
  });
  it('uses the device\'s own zone by default', () => {
    const d = new Date('2026-12-10T12:00:00Z');
    const local = d.toLocaleDateString('en-US', { weekday: 'short' });
    expect(shortDate(d.toISOString()).startsWith(local + ' ')).toBe(true);
  });
});

describe('headline', () => {
  const v = (stage: string) => ({ stage, closedBriefOnly: false }) as Parameters<typeof headline>[0];
  it('names each stage past Approved', () => {
    expect(headline(v('building'))).toBe('Your app is in the works');
    expect(headline(v('delivered'))).toBe('Your app is ready');
    expect(headline(v('complete'))).toBe('Your app is finished');
  });
});

describe('dueBy: the brief promise is 24 hours', () => {
  it('an order made at 10:00 ET is due the next day, and the fallback says 24 hours', () => {
    expect(dueBy('2026-12-15T15:00:00Z', 'America/New_York')).toBe('at the latest by Wednesday, Dec 16');
    expect(dueBy(null)).toBe('in up to 24 hours');
  });
});
