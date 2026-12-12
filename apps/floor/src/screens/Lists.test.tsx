import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { briefOverdue } from './parts.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { Orders } = await import('./Orders.tsx');
const { Floor } = await import('./Floor.tsx');

const NOW = Date.parse('2026-12-10T12:00:00Z');
const row = (n: number, over = {}) => ({ id: `o${n}`, number: n, firstName: 'Ann', plan: 'two_weeks', stage: 'submitted', paymentState: 'held', nextDeadline: null, ...over });
const late = { kind: 'brief_due', at: '2026-12-10T11:00:00Z' };
const soon = { kind: 'brief_due', at: '2026-12-10T20:00:00Z' };

let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  fetchMock.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

describe('briefOverdue', () => {
  it('is true only for a brief whose due time has passed', () => {
    expect(briefOverdue(late, NOW)).toBe(true);
    expect(briefOverdue(soon, NOW)).toBe(false);
    expect(briefOverdue({ kind: 'hold_ends', at: '2026-12-01T00:00:00Z' }, NOW)).toBe(false);
    expect(briefOverdue(null, NOW)).toBe(false);
  });
});

describe('Orders list', () => {
  it('an overdue brief card is red and says overdue; a brief not yet due is not', async () => {
    fetchMock.mockResolvedValue({ orders: [row(1, { nextDeadline: late }), row(2, { nextDeadline: soon })] });
    act(() => root.render(<Orders />));
    await flush();
    const cards = [...host.querySelectorAll('a.fl-orderrow')];
    expect(cards[0]!.classList.contains('fl-overdue')).toBe(true);
    expect(cards[0]!.textContent).toContain('Brief overdue');
    expect(cards[1]!.classList.contains('fl-overdue')).toBe(false);
  });

  it('a closed job with a round in testing says "Round n · deliver to finish"', async () => {
    fetchMock.mockResolvedValue({ orders: [
      row(1, { stage: 'delivered', round: { number: 1, status: 'testing' }, closing: true }),
      row(2, { stage: 'delivered', round: { number: 2, status: 'testing' } }),
    ] });
    act(() => root.render(<Orders />));
    await flush();
    const text = [...host.querySelectorAll('a.fl-orderrow')].map((a) => a.textContent);
    expect(text[0]).toContain('Round 1 · deliver to finish');
    expect(text[1]).toContain('Round 2 · check it');
  });
});

describe('Floor: Needs you', () => {
  it('a card for an order whose brief is overdue gets the red treatment and keeps the overdue words', async () => {
    fetchMock.mockImplementation(async (path: string) => {
      if (path === 'owner-floor') {
        return {
          briefsOwed: 2, nextDue: null, line: {}, keys: [],
          needsYou: [
            { id: 1, kind: 'new_order', orderId: 'o1', number: 1, title: 'New order #1', createdAt: '2026-12-10T10:00:00Z', priority: 0 },
            { id: 2, kind: 'new_order', orderId: 'o2', number: 2, title: 'New order #2', createdAt: '2026-12-10T10:00:00Z', priority: 0 },
          ],
        };
      }
      return { orders: [row(1, { nextDeadline: late }), row(2, { nextDeadline: soon })] };
    });
    act(() => root.render(<Floor />));
    await flush();
    const items = [...host.querySelectorAll('ul[aria-label="Needs you"] > li')];
    expect(items[0]!.classList.contains('fl-overdue')).toBe(true);
    expect(items[0]!.textContent).toContain('Brief overdue');
    expect(items[1]!.classList.contains('fl-overdue')).toBe(false);
  });
});
