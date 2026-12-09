import { expect, test } from 'vitest';
import { copyForClaude } from './copyForClaude.ts';
import type { OwnerOrder } from './api.ts';

const order: OwnerOrder = {
  order: {
    id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', number: 12, firstName: 'Maria', plan: 'two_weeks', stage: 'submitted',
    paymentState: 'held', feeCents: 1500, holdCents: 8400, holdExpiresAt: '2026-12-15T10:00:00Z', createdAt: '2026-12-08T10:00:00Z',
    dueAt: '2026-12-11T10:00:00Z', briefVersion: 0, briefChanges: 0, secondChanceUntil: null,
  },
  build: null, buildPlan: null, previewUrl: null, appSlug: null, buildDueAt: null, approvedAt: null, autoBuildHours: 6,
  summary: [
    { key: 'what', title: 'What it does', text: 'Tracks which plants need water.', flagged: false, note: '' },
    { key: 'look', title: 'How it looks', text: 'Green and calm.', flagged: true, note: 'Make it darker at night' },
  ],
  refLinks: [{ url: 'https://example.com/plants', note: 'like this list' }, { url: 'https://example.org/', note: '' }],
  photos: [],
  briefs: [],
  timeline: [],
};

test('copyForClaude gives the plan, the cards with notes, the links and the photo count', () => {
  expect(copyForClaude(order)).toBe([
    '# Order #12 · 2 weeks',
    '## What they asked for',
    '### What it does',
    'Tracks which plants need water.',
    '### How it looks',
    'Green and calm.',
    '> Client note: Make it darker at night',
    '## Links',
    '- https://example.com/plants — like this list',
    '- https://example.org/',
    '## Photos',
    '0 photo(s): saved separately.',
  ].join('\n'));
});

test('copyForClaude adds the brief line when a brief exists, and leaves out an empty links section', () => {
  const o: OwnerOrder = {
    ...order,
    order: { ...order.order, plan: 'starter', briefVersion: 3, briefChanges: 2 },
    summary: [order.summary[0]!],
    refLinks: [],
    photos: [{ url: 'https://sb.test/p1' }, { url: 'https://sb.test/p2' }],
  };
  expect(copyForClaude(o)).toBe([
    '# Order #12 · Starter',
    '## What they asked for',
    '### What it does',
    'Tracks which plants need water.',
    '## Photos',
    '2 photo(s): saved separately.',
    'Brief: version 3, 2 of 3 changes used.',
  ].join('\n'));
});
