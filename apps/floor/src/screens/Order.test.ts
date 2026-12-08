import { describe, expect, it } from 'vitest';
import type { OwnerOrder } from '../api.ts';
import { paymentLine } from './Order.tsx';

const order = (o: Partial<OwnerOrder['order']>): OwnerOrder['order'] => ({
  id: 'o1', number: 1001, firstName: 'Ann', plan: 'two_weeks', stage: 'brief', paymentState: 'held', feeCents: 1500, holdCents: 8400,
  holdExpiresAt: null, createdAt: '2026-12-06T10:00:00Z', dueAt: '2026-12-09T10:00:00Z', briefVersion: 1, briefChanges: 0,
  secondChanceUntil: null, ...o,
});
const NOW = Date.parse('2026-12-08T10:00:00Z');

describe('paymentLine: the second chance (spec §13)', () => {
  it('names the date the client can confirm their card until, while the window is open', () => {
    expect(paymentLine(order({ paymentState: 'hold_expired', secondChanceUntil: '2026-12-10T10:00:00Z' }), NOW))
      .toBe('$15 paid · the $84 hold expired · the client can confirm their card until Thu 10 Dec');
  });
  it('says only that the hold expired once the window has passed, or when none opened', () => {
    expect(paymentLine(order({ paymentState: 'hold_expired', secondChanceUntil: '2026-12-07T10:00:00Z' }), NOW)).toBe('$15 paid · the $84 hold expired');
    expect(paymentLine(order({ paymentState: 'hold_expired' }), NOW)).toBe('$15 paid · the $84 hold expired');
  });
});
