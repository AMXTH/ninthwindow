import { describe, expect, it } from 'vitest';
import type { OwnerOrder } from '../api.ts';
import { askedSummary, briefSummary, closedWords, closePrompt, moneySummary, paymentLine, previewLine, roundsSummary } from './Order.tsx';
import { orderView, round } from './fixtures.ts';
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

describe('the fold-out rows\' short status (plan 3a-3 §7)', () => {
  const draft = (n: number, status: 'queued' | 'ready' | 'failed', createdAt = '2026-12-08T09:00:00Z') =>
    ({ id: n, n, status, fit: null, fitNote: null, title: null, brief: null, buildPlan: null, ownerNote: null, createdAt });
  it('money: paid and held, the refund owed, a refund that did not finish', () => {
    expect(moneySummary(orderView({ paymentState: 'held' }), NOW)).toBe('$15 paid · $84 held');
    expect(moneySummary(orderView({ paymentState: 'captured' }), NOW)).toBe('$99 paid');
    expect(moneySummary(orderView({ stage: 'declined', paymentState: 'released' }, { previewRefund: 'owed' }), NOW)).toBe('Refund the $20');
    expect(moneySummary(orderView({ paymentState: 'refunding' }), NOW)).toBe('Refund needed');
  });
  it('money: the $20 Clickable preview counts in what was paid, until it is refunded', () => {
    const pv = { addPreview: true };
    expect(moneySummary(orderView({ paymentState: 'fee_paid' }, pv), NOW)).toBe('$35 paid');
    expect(moneySummary(orderView({ paymentState: 'held' }, pv), NOW)).toBe('$35 paid · $84 held');
    expect(moneySummary(orderView({ paymentState: 'hold_expired' }, pv), NOW)).toBe('$35 paid · hold expired');
    expect(moneySummary(orderView({ paymentState: 'released' }, pv), NOW)).toBe('$35 paid · hold released');
    expect(moneySummary(orderView({ paymentState: 'captured' }, pv), NOW)).toBe('$119 paid');
    expect(moneySummary(orderView({ paymentState: 'released' }, { addPreview: true, previewRefund: 'refunded' }), NOW)).toBe('$15 paid · hold released');
    expect(previewLine(orderView({ paymentState: 'held' }, pv))).toBe('The Clickable preview: $20 paid');
    expect(previewLine(orderView({ paymentState: 'released' }, { addPreview: true, previewRefund: 'refunded' }))).toBe('The Clickable preview: $20 refunded');
    expect(previewLine(orderView({ paymentState: 'held' }))).toBe(null);
  });
  it('brief: the newest draft since the last send, else the due time or the version sent', () => {
    const sub = { stage: 'submitted' as const, dueAt: '2026-12-08T15:00:00Z' };
    expect(briefSummary(orderView(sub, { drafts: [draft(2, 'ready')] }), NOW)).toBe('Draft 2 ready');
    expect(briefSummary(orderView(sub, { drafts: [draft(1, 'queued')] }), NOW)).toBe('Drafting…');
    expect(briefSummary(orderView(sub, { drafts: [draft(1, 'failed')] }), NOW)).toBe('Draft failed');
    expect(briefSummary(orderView(sub, { drafts: [] }), NOW)).toBe('Due in 5 h');
    const sent = [{ version: 2, markdown: 'x', pdfUrl: null, counted: true, createdAt: '2026-12-08T09:30:00Z' }];
    expect(briefSummary(orderView({ stage: 'brief', briefVersion: 2 }, { drafts: [draft(2, 'ready')], briefs: sent }), NOW)).toBe('Version 2 sent');
  });
  it('rounds and what they asked for', () => {
    expect(roundsSummary(orderView({}, { rounds: [round(1, 'delivered'), round(2, 'queued')] }))).toBe('Round 2 · in the queue');
    expect(roundsSummary(orderView({}, { rounds: [] }))).toBe('None yet');
    expect(askedSummary(orderView({}, { summary: [{ key: 'a', title: 'A', text: 't', flagged: false, note: '' }], refLinks: [{ url: 'u', note: '' }] }))).toBe('1 card · 1 link');
  });
});
