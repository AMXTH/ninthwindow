import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { OwnerError } from '../api.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { MoneyPanel } = await import('./MoneyPanel.tsx');
const { orderView } = await import('./fixtures.ts');

let host: HTMLDivElement;
let root: Root;
const changed = vi.fn();
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const render = (v: ReturnType<typeof orderView>) => act(() => root.render(<MoneyPanel order={v} onChanged={changed} />));
const keys = () => [...host.querySelectorAll('button')].map((b) => b.textContent);
const sheetButton = (name: string) => [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === name) as HTMLButtonElement;
const typeNumber = (value: string) => {
  const el = document.querySelector('[role="dialog"] input[type="text"], [role="dialog"] input:not([type])') as HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => { set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
};

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue({});
  changed.mockReset();
  location.hash = '';
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('MoneyPanel keys', () => {
  it('Cancel and refund only at approved or testing with the payment taken', () => {
    for (const stage of ['approved', 'testing'] as const) {
      render(orderView({ stage }));
      expect(keys()).toContain('Cancel and refund');
    }
    for (const stage of ['submitted', 'brief', 'building', 'delivered', 'complete', 'declined'] as const) {
      render(orderView({ stage }));
      expect(keys()).not.toContain('Cancel and refund');
    }
    render(orderView({ stage: 'approved', paymentState: 'held' }));
    expect(keys()).not.toContain('Cancel and refund');
  });

  it('Delete test order is absent for a live order and present for a test order', () => {
    render(orderView({ stage: 'approved' }, { test: false }));
    expect(keys()).not.toContain('Delete test order');
    render(orderView({ stage: 'approved' }, { test: true }));
    expect(keys()).toContain('Delete test order');
    render(orderView({ stage: 'declined', paymentState: 'refunded' }, { test: true }));
    expect(keys()).toEqual(['Delete test order', 'Reuse these answers']);
  });

  it('Reuse these answers: test orders only; a tap asks owner-order and shows the link to open', async () => {
    render(orderView({ stage: 'approved' }, { test: false }));
    expect(keys()).not.toContain('Reuse these answers');
    render(orderView({ stage: 'brief' }, { test: true }));
    fetchMock.mockResolvedValueOnce({ link: 'https://ninthwindow.app/#resume-abc', expiresAt: '2026-12-24T00:00:00Z' });
    act(() => ([...host.querySelectorAll('button')].find((b) => b.textContent === 'Reuse these answers')!).click());
    await flush();
    const body = JSON.parse((fetchMock.mock.calls[0]![1] as { body: string }).body);
    expect(body).toEqual({ orderId: 'o1', action: 'reuse' });
    const a = [...host.querySelectorAll('a')].find((x) => x.textContent === 'Open the questionnaire')!;
    expect(a.getAttribute('href')).toBe('https://ninthwindow.app/#resume-abc');
    expect(a.getAttribute('target')).toBe('_blank');
  });

  it('Reuse these answers refused: the words', async () => {
    render(orderView({ stage: 'brief' }, { test: true }));
    fetchMock.mockRejectedValueOnce(new OwnerError(409, 'not_test'));
    act(() => ([...host.querySelectorAll('button')].find((b) => b.textContent === 'Reuse these answers')!).click());
    await flush();
    expect(host.textContent).toContain('Only test orders can be reused.');
  });
});

describe('MoneyPanel cancel and refund', () => {
  const open = async (v = orderView({ stage: 'testing' })) => {
    render(v);
    act(() => ([...host.querySelectorAll('button')].find((b) => b.textContent === 'Cancel and refund')!).click());
    await flush();
  };

  it('needs the typed order number; sends feeToo only when ticked', async () => {
    fetchMock.mockResolvedValue({ refundedCents: 8400 });
    await open();
    expect(sheetButton('Cancel and refund').disabled).toBe(true);
    typeNumber('1000');
    expect(sheetButton('Cancel and refund').disabled).toBe(true);
    typeNumber('#1001');
    expect(sheetButton('Cancel and refund').disabled).toBe(false);
    act(() => (document.querySelector('[role="dialog"] input[type="checkbox"]') as HTMLInputElement).click());
    act(() => sheetButton('Cancel and refund').click());
    await flush();
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ orderId: 'o1', action: 'cancel_refund', confirm: 1001, feeToo: true });
    expect(host.textContent).toContain('Cancelled and refunded $84.');
    expect(changed).toHaveBeenCalled();
  });

  it('hides "Refund the brief fee too" when the order has no fee payment', async () => {
    await open(orderView({ stage: 'testing', hasFeeIntent: false }));
    expect(document.querySelector('[role="dialog"]')!.textContent).not.toContain('Refund the brief fee too');
    expect(document.querySelector('[role="dialog"] input[type="checkbox"]')).toBeNull();
    typeNumber('1001');
    fetchMock.mockResolvedValue({ refundedCents: 8400 });
    act(() => sheetButton('Cancel and refund').click());
    await flush();
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).feeToo).toBe(false);
  });

  it('a failed refund says "Refund needed" and reloads the order', async () => {
    fetchMock.mockRejectedValue(new OwnerError(502, 'refund_failed'));
    await open();
    typeNumber('1001');
    act(() => sheetButton('Cancel and refund').click());
    await flush();
    expect(document.querySelector('[role="dialog"] [role="alert"]')!.textContent).toMatch(/^Refund needed/);
    expect(changed).toHaveBeenCalled();
  });
});

describe('MoneyPanel delete test order', () => {
  it('needs the typed number, then goes back to the orders list', async () => {
    fetchMock.mockResolvedValue({ deleted: true, cleanup: 'dispatched' });
    render(orderView({ stage: 'approved' }, { test: true }));
    act(() => ([...host.querySelectorAll('button')].find((b) => b.textContent === 'Delete test order')!).click());
    await flush();
    expect(sheetButton('Delete test order').disabled).toBe(true);
    typeNumber('1001');
    act(() => sheetButton('Delete test order').click());
    await flush();
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ orderId: 'o1', action: 'delete_test', confirm: 1001 });
    expect(location.hash).toBe('#orders');
  });
});
