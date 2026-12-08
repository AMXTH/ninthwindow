import { describe, expect, it } from 'vitest';
import { shortDate } from './Order.tsx';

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
