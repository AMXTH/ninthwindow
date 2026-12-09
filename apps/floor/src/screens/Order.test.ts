import { describe, expect, it } from 'vitest';
import type { OwnerOrder } from '../api.ts';
import { closedWords, closePrompt, paymentLine } from './Order.tsx';
import { BUILD_ERROR, BUILD_WORDS } from './parts.tsx';

const order = (o: Partial<OwnerOrder['order']>): OwnerOrder['order'] => ({
  id: 'o1', number: 1001, firstName: 'Ann', plan: 'two_weeks', stage: 'brief', paymentState: 'held', feeCents: 1500, holdCents: 8400,
  holdExpiresAt: null, createdAt: '2026-12-06T10:00:00Z', dueAt: '2026-12-09T10:00:00Z', briefVersion: 1, briefChanges: 0,
  secondChanceUntil: null, ...o,
});
const NOW = Date.parse('2026-12-08T10:00:00Z');

describe('paymentLine: the second chance (spec §13)', () => {
  it('names the date the client can confirm their card until, while the window is open', () => {
    expect(paymentLine(order({ paymentState: 'hold_expired', secondChanceUntil: '2026-12-10T10:00:00Z' }), NOW))
      .toBe('$15 paid · the $84 hold expired · the client can confirm their card until Thu 10 Dec, 5:00 am ET');
  });
  it('says only that the hold expired once the window has passed, or when none opened', () => {
    expect(paymentLine(order({ paymentState: 'hold_expired', secondChanceUntil: '2026-12-07T10:00:00Z' }), NOW)).toBe('$15 paid · the $84 hold expired');
    expect(paymentLine(order({ paymentState: 'hold_expired' }), NOW)).toBe('$15 paid · the $84 hold expired');
  });
});

describe('closedWords: what Close for the client did, in words that fit the payment (M-5)', () => {
  it('says the hold is released only when one was released', () => {
    expect(closedWords('released')).toBe('Closed. The hold is released and the client keeps the brief.');
    expect(closedWords('releasing')).toBe("Closed. The hold is being released (Stripe hasn't confirmed yet) and the client keeps the brief.");
  });
  it('says nothing was held when the hold had already run out', () => {
    expect(closedWords('hold_expired')).toBe('Closed. Nothing was held on their card, and the client keeps the brief.');
    expect(closedWords('hold_failed')).toBe('Closed. Nothing was held on their card, and the client keeps the brief.');
    expect(closedWords(undefined)).toBe('Closed. Nothing was held on their card, and the client keeps the brief.');
  });
});

describe('closePrompt: the Close card names what will happen to the money', () => {
  it('a held order releases its hold; otherwise nothing is held', () => {
    expect(closePrompt(order({ paymentState: 'held' }))).toBe('Close this order? The hold is released and they keep the brief.');
    expect(closePrompt(order({ paymentState: 'hold_expired' }))).toBe('Close this order? Nothing is held on their card, and they keep the brief.');
  });
});

describe('BUILD_ERROR: every owner-build error code has words', () => {
  it('covers each code the function answers', () => {
    for (const code of ['busy', 'no_plan', 'wrong_stage', 'dispatch_failed', 'not_building']) expect(BUILD_ERROR[code], code).toBeTruthy();
    expect(BUILD_ERROR.dispatch_failed).toBe("The build robot didn't start. Check the studio token in Settings → Key dates, then try again.");
    expect(BUILD_ERROR.not_building).toBe('Nothing is building.');
  });
  it('BUILD_WORDS names why a build ended', () => {
    expect(BUILD_WORDS).toEqual({ dispatch_failed: "the robot didn't start", no_report: 'the robot stopped answering', stopped: 'you stopped it' });
  });
});
