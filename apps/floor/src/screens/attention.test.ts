import { describe, expect, it } from 'vitest';
import type { BriefDraft } from '../api.ts';
import { attention, initialOpen, nextOpen } from './attention.ts';
import { orderView, round } from './fixtures.ts';

const NOW = Date.parse('2026-12-12T12:00:00Z');
const draft = (n: number, status: BriefDraft['status'], createdAt = '2026-12-12T10:00:00Z'): BriefDraft => ({
  id: n, n, status, fit: 'fits', fitNote: null, title: 'Plant Shelf', brief: 'b', buildPlan: 'p', ownerNote: null, createdAt,
});
const sent = (version: number, createdAt: string) => ({ version, markdown: 'x', pdfUrl: null, counted: false, createdAt });
const far = '2026-12-20T00:00:00Z'; // the brief is due well after NOW
const submitted = (x: Parameters<typeof orderView>[1] = {}) =>
  orderView({ stage: 'submitted', paymentState: 'held', briefVersion: 0, dueAt: far }, { buildPlan: null, appSlug: null, ...x });
const set = (...s: string[]) => new Set(s);

describe('attention: the sections that need the owner', () => {
  it('a submitted order with a ready draft lights The brief only', () => {
    expect(attention(submitted({ drafts: [draft(2, 'ready'), draft(1, 'ready', '2026-12-11T10:00:00Z')] }), NOW)).toEqual(set('brief'));
  });

  it('a draft that is still running, or one older than the last brief sent, does not light it', () => {
    expect(attention(submitted({ drafts: [draft(1, 'running')] }), NOW)).toEqual(set());
    const v = orderView({ stage: 'brief', briefVersion: 1, dueAt: far }, { drafts: [draft(1, 'ready', '2026-12-11T10:00:00Z')], briefs: [sent(1, '2026-12-11T12:00:00Z')] });
    expect(attention(v, NOW)).toEqual(set());
  });

  it('a failed draft lights The brief; so does a brief due within 24 h (or overdue) while none is sent', () => {
    expect(attention(submitted({ drafts: [draft(1, 'failed')] }), NOW)).toEqual(set('brief'));
    expect(attention(orderView({ stage: 'submitted', dueAt: '2026-12-13T11:00:00Z' }, { drafts: [] }), NOW)).toEqual(set('brief'));
    expect(attention(orderView({ stage: 'submitted', dueAt: '2026-12-11T11:00:00Z' }, { drafts: [] }), NOW)).toEqual(set('brief'));
    expect(attention(orderView({ stage: 'submitted', dueAt: '2026-12-13T13:00:00Z' }, { drafts: [] }), NOW)).toEqual(set());
  });

  it('a preview order without an ok sketch lights the preview; an ok sketch newer than the brief sent does too', () => {
    expect(attention(submitted({ addPreview: true }), NOW)).toContain('preview');
    expect(attention(submitted({ addPreview: true, sketches: [{ id: 3, status: 'failed', createdAt: '2026-12-12T09:00:00Z' }] }), NOW)).toContain('preview');
    const ok = [{ id: 3, status: 'ok', createdAt: '2026-12-12T09:00:00Z' }];
    expect(attention(submitted({ addPreview: true, sketches: ok }), NOW)).toContain('preview');
    const afterSend = orderView({ stage: 'brief', briefVersion: 1, dueAt: far }, { addPreview: true, sketches: ok, briefs: [sent(1, '2026-12-12T11:00:00Z')] });
    expect(attention(afterSend, NOW)).not.toContain('preview');
    expect(attention(submitted({ addPreview: false }), NOW)).not.toContain('preview');
  });

  it('testing lights Build', () => {
    expect(attention(orderView({ stage: 'testing' }), NOW)).toEqual(set('build'));
  });

  it('a delivered order with a queued round lights Rounds only', () => {
    expect(attention(orderView({}, { rounds: [round(1, 'delivered'), round(2, 'queued')] }), NOW)).toEqual(set('rounds'));
    expect(attention(orderView({}, { rounds: [round(1, 'testing')] }), NOW)).toEqual(set('rounds'));
  });

  it('an unruled flag on an open round lights Rounds; a ruled one does not', () => {
    const line = { id: 1, text: 'Add a shop', kind: 'change' as const, tag: 'feature', flagged: true, reason: 'big', ruling: null, rulingReason: null, photoUrl: null };
    expect(attention(orderView({}, { rounds: [round(1, 'building', { notes: [line] })] }), NOW)).toEqual(set('rounds'));
    expect(attention(orderView({}, { rounds: [round(1, 'building', { notes: [{ ...line, ruling: 'struck' }] })] }), NOW)).toEqual(set());
  });

  it('a handover ready and not sent lights Handover', () => {
    const handover = { readyAt: '2026-12-12T08:00:00Z', autoSendAt: null, sentAt: null, zipPath: null, finalUrl: null };
    expect(attention(orderView({}, { handover }), NOW)).toEqual(set('handover'));
    expect(attention(orderView({}, { handover: { ...handover, sentAt: '2026-12-12T09:00:00Z' } }), NOW)).toEqual(set());
  });

  it('the $20 owed back, or a refund that did not finish, lights Money', () => {
    expect(attention(orderView({ stage: 'declined' }, { previewRefund: 'owed' }), NOW)).toEqual(set('money'));
    expect(attention(orderView({ stage: 'declined' }, { previewRefund: 'refunded' }), NOW)).toEqual(set());
    expect(attention(orderView({ stage: 'approved', paymentState: 'refunding' }), NOW)).toEqual(set('money'));
  });

  it('nothing to do: an empty set', () => {
    expect(attention(orderView(), NOW)).toEqual(set());
  });
});

describe('initialOpen: what is open on arrival', () => {
  it('the sections that need attention, and only those', () => {
    expect(initialOpen(submitted({ drafts: [draft(1, 'ready')] }), NOW)).toEqual(set('brief'));
  });

  it('only the first lit section in screen order opens; the others keep their light', () => {
    const v = submitted({ drafts: [draft(1, 'ready')], addPreview: true, sketches: [] });
    expect(attention(v, NOW)).toEqual(set('brief', 'preview'));
    expect(initialOpen(v, NOW)).toEqual(set('brief'));
  });

  it("with nothing to do, the stage's main section", () => {
    expect(initialOpen(submitted(), NOW)).toEqual(set('brief'));
    expect(initialOpen(orderView({ stage: 'brief', dueAt: far }, { briefs: [sent(1, '2026-12-11T12:00:00Z')] }), NOW)).toEqual(set('brief'));
    for (const stage of ['approved', 'building'] as const) expect(initialOpen(orderView({ stage }), NOW)).toEqual(set('build'));
    const handover = { readyAt: '2026-12-12T08:00:00Z', autoSendAt: null, sentAt: '2026-12-12T09:00:00Z', zipPath: null, finalUrl: null };
    expect(initialOpen(orderView({}, { handover }), NOW)).toEqual(set('handover'));
  });

  it('Rounds stays closed on a delivered order with nothing waiting (#36)', () => {
    expect(initialOpen(orderView({}, { rounds: [] }), NOW)).toEqual(set());
    expect(initialOpen(orderView({}, { rounds: [round(1, 'delivered')] }), NOW)).toEqual(set());
  });
});

describe('nextOpen: the open sections kept on the phone until the stage changes', () => {
  const v = submitted({ drafts: [draft(1, 'running')] });
  it('nothing kept, or kept at another stage: initialOpen', () => {
    expect(nextOpen(v, null, NOW)).toEqual(set('brief'));
    expect(nextOpen(v, { stage: 'approved', open: ['timeline'], lit: [] }, NOW)).toEqual(set('brief'));
  });
  it('kept at this stage: the kept sections, plus any newly lit', () => {
    expect(nextOpen(v, { stage: 'submitted', open: ['timeline'], lit: [] }, NOW)).toEqual(set('timeline'));
    const ready = submitted({ drafts: [draft(1, 'ready')] });
    expect(nextOpen(ready, { stage: 'submitted', open: ['timeline'], lit: [] }, NOW)).toEqual(set('timeline', 'brief'));
    // a section lit later in screen order than one already lit stays closed
    const both = submitted({ drafts: [draft(1, 'ready')], addPreview: true, sketches: [] });
    expect(nextOpen(both, { stage: 'submitted', open: ['brief'], lit: ['brief'] }, NOW)).toEqual(set('brief'));
    // closed by the owner while lit: it stays closed
    expect(nextOpen(ready, { stage: 'submitted', open: [], lit: ['brief'] }, NOW)).toEqual(set());
  });
});

describe('attention: the full build (Plan 4a)', () => {
  type S = 'queued' | 'in_progress' | 'finishing' | 'stopped';
  const job = (state: S) => ({
    state, kind: 'full' as const, items: [], hours: 6, claudeCents: 1500, hostingCents: 0, totalCents: 26900, halfCents: 13500, lines: [],
    eta: null, firstPaidAt: null, secondPaidAt: null, halfway: null, appUrl: null, deliveredAt: null, stoppedAt: null,
  });
  const full = (state: S, busy: number) =>
    orderView({ stage: 'full_build', paymentState: 'released' }, { path2: job(state), path2Settings: { rateCents: 2500, marginPct: 5, baseCents: 15000, baseHours: 5, recBaseCents: 7500, recBaseHours: 3, paused: false, slots: 2, busy } });

  it('a queued job lights Full build while a slot is free; not when every slot is taken, nor once in progress', () => {
    expect(attention(full('queued', 1), NOW)).toEqual(set('path2'));
    expect(attention(full('queued', 2), NOW)).toEqual(set());
    expect(attention(full('in_progress', 1), NOW)).toEqual(set());
  });

  it('a finishing job (the second half paid) lights Full build: the owner delivers the finished app', () => {
    expect(attention(full('finishing', 2), NOW)).toEqual(set('path2'));
    expect(attention(full('stopped', 1), NOW)).toEqual(set());
  });

  it('stage full_build opens Full build on arrival', () => {
    expect(initialOpen(full('in_progress', 1), NOW)).toEqual(set('path2'));
  });
});
