import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { OwnerError } from '../api.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { ClientData } = await import('./ClientData.tsx');

const O1 = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaa1', O2 = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaa2', D1 = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaa3';
const ANN = {
  firstName: 'Ann', email: 'ann@example.com', phone: '+12125550100',
  orders: [{ id: O1, number: 1001, stage: 'complete', createdAt: '2026-12-01T00:00:00Z', erased: false, canErase: true },
    { id: O2, number: 1002, stage: 'brief', createdAt: '2026-12-05T00:00:00Z', erased: false, canErase: false }],
  drafts: [{ id: D1, createdAt: '2026-12-06T15:00:00Z' }],
};
let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const type = (el: HTMLInputElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => { set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
};
const button = (name: string, from: ParentNode = document) =>
  [...from.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name) as HTMLButtonElement;
const press = async (name: string) => { act(() => button(name).click()); await flush(); };
const sheet = () => document.querySelector('[role="dialog"]')!;
const sent = () => fetchMock.mock.calls.map((c) => JSON.parse((c[1] as { body: string }).body));
const find = async (clients: unknown[] = [ANN]) => {
  fetchMock.mockResolvedValue({ clients });
  type(host.querySelector('input[type="search"]')!, 'ann');
  await press('Search');
};

beforeEach(() => {
  fetchMock.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<ClientData />));
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('ClientData', () => {
  it('search shows the person, their orders and saved answers; only a finished order can be deleted', async () => {
    await find();
    expect(sent()).toEqual([{ search: 'ann' }]);
    expect(host.textContent).toContain('ann@example.com');
    expect(button("Delete order 1001's data")).toBeTruthy();
    expect(button("Delete order 1002's data")).toBeUndefined();
    expect(host.textContent).toContain('Close it to delete');
    expect(host.textContent).toContain('Saved answers');
    expect(host.textContent).toContain('Check these by hand');
  });

  it('one character is not sent; nobody found says so', async () => {
    type(host.querySelector('input[type="search"]')!, 'a');
    await press('Search');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('Type at least 2 characters.');
    await find([]);
    expect(host.textContent).toContain('Nobody found');
  });

  it('Delete needs the order number typed, then says what stays and searches again', async () => {
    await find();
    await press("Delete order 1001's data");
    expect(button('Delete for good', sheet()).disabled).toBe(true);
    type(sheet().querySelector('input')!, '#1001');
    fetchMock.mockResolvedValueOnce({ erased: true }).mockResolvedValue({ clients: [] });
    await press('Delete for good');
    expect(sent().slice(1)).toEqual([{ erase: { orderId: O1, confirm: 1001 } }, { search: 'ann' }]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(host.querySelector('[role="status"]')!.textContent).toContain('The payment record stays');
  });

  it('a refusal stays in the sheet, in plain words', async () => {
    await find();
    await press("Delete order 1001's data");
    type(sheet().querySelector('input')!, '1001');
    fetchMock.mockRejectedValue(new OwnerError(502, 'storage_failed'));
    await press('Delete for good');
    expect(sheet().querySelector('[role="alert"]')!.textContent).toContain('nothing else was deleted');
  });

  it('Correct details sends every live order, and warns that texts stop for a new number', async () => {
    await find([{ ...ANN, orders: [...ANN.orders, { ...ANN.orders[0], id: D1, number: 1003, erased: true }] }]);
    await press('Correct details');
    const [name, email, phone] = [...sheet().querySelectorAll('input')];
    expect([name!.value, email!.value, phone!.value]).toEqual(['Ann', 'ann@example.com', '+12125550100']);
    expect(sheet().textContent).not.toContain('Order texts will stop');
    type(email!, 'anna@example.com');
    type(phone!, '');
    expect(sheet().textContent).toContain('Order texts will stop');
    await press('Save');
    expect(sent()[1]).toEqual({ correct: { orders: [O1, O2], firstName: 'Ann', email: 'anna@example.com', phone: '' } });
  });

  it('saved answers that were never paid for take one confirming tap', async () => {
    await find();
    act(() => ([...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith('Delete the saved answers')) as HTMLButtonElement).click());
    await flush();
    await press('Delete for good');
    expect(sent()[1]).toEqual({ eraseDraft: { draftId: D1 } });
  });
});
