import type { OwnerOrder, Round } from '../api.ts';

/** A full owner-order answer for the tests, with the order path's fields; `o` overrides the order, `x` the rest. */
export const orderView = (o: Partial<OwnerOrder['order']> = {}, x: Partial<OwnerOrder> = {}): OwnerOrder => ({
  order: {
    id: 'o1', number: 1001, firstName: 'Ann', plan: 'two_weeks', stage: 'delivered', paymentState: 'captured', feeCents: 1500, holdCents: 8400,
    holdExpiresAt: null, createdAt: '2026-12-06T10:00:00Z', dueAt: null, briefVersion: 1, briefChanges: 0, secondChanceUntil: null,
    hasFeeIntent: true, ...o,
  },
  summary: [], refLinks: [], photos: [], briefs: [], timeline: [], build: null, buildPlan: 'plan', previewUrl: null, appSlug: 'nw-abcdefghij',
  buildDueAt: null, approvedAt: '2026-12-01T10:00:00Z', autoBuildHours: 6,
  rounds: [], roundsLeft: { left: 12, perDay: false, open: true, reason: null }, planEndsAt: null, pausedAt: null, closingAt: null,
  keysActive: 0, test: false, handover: null, ...x,
});

export const round = (n: number, status: Round['status'], over: Partial<Round> = {}): Round => ({
  id: n, number: n, status, sentAt: '2026-12-09T15:00:00Z', dueAt: '2026-12-10T15:00:00Z', deliveredAt: null, rawWords: null, notes: [], ...over,
});
