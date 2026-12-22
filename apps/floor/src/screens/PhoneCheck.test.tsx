import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { OwnerPhoneCheck } from '../api.ts';
import { orderView } from './fixtures.ts';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: fetchMock }));
const { PhoneCheck, faultNote, phoneCheckOpen } = await import('./PhoneCheck.tsx');
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const check = (over: Partial<OwnerPhoneCheck> = {}): OwnerPhoneCheck => ({
  buildId: 7, ticks: ['open'],
  items: [{ id: 'open', text: 'Open it', serious: false }, { id: 'p0', text: 'Hear your voice', serious: false }, { id: 'f0', text: 'Found and not fixed. Edit: Cut wipes it.', serious: true }],
  quality: { tested: true, rounds: 2, tried: ['Recorded'], faults: [{ severity: 'serious', where: 'Edit', what: 'Cut wipes it' }, { severity: 'minor', where: 'Edit', what: 'Crooked' }] },
  ...over,
});
let host: HTMLDivElement;
let root: Root;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); fetchMock.mockReset().mockResolvedValue({}); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const boxes = () => [...host.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
const sent = () => fetchMock.mock.calls.map(([, i]) => JSON.parse(i.body).ticks);

it('lists what to check, says what is left, and saves each tick', async () => {
  const changed = vi.fn();
  act(() => root.render(<PhoneCheck order={orderView({}, { phoneCheck: check() })} onChanged={changed} />));
  expect(host.textContent).toContain('2 of 3 left before you can send');
  expect(host.textContent).toContain('The tester tried 1 thing over 2 rounds: still there: 1 serious, 1 small.');
  act(() => boxes()[1]!.click());
  await flush();
  expect(fetchMock).toHaveBeenCalledWith('owner-order', { body: JSON.stringify({ orderId: orderView().order.id, action: 'phone_check', buildId: 7, ticks: ['open', 'p0'] }) });
  expect(changed).toHaveBeenCalled();
});

it('two quick taps keep both ticks', async () => {
  act(() => root.render(<PhoneCheck order={orderView({}, { phoneCheck: check() })} onChanged={() => undefined} />));
  act(() => { boxes()[1]!.click(); boxes()[2]!.click(); });
  await flush();
  expect(sent().at(-1)).toEqual(['open', 'p0', 'f0']);
  expect(boxes().every((b) => b.checked)).toBe(true);
});

it('a tick that could not be saved is taken back', async () => {
  fetchMock.mockRejectedValue(new Error('x'));
  act(() => root.render(<PhoneCheck order={orderView({}, { phoneCheck: check() })} onChanged={() => undefined} />));
  act(() => boxes()[1]!.click());
  await flush();
  expect(boxes()[1]!.checked).toBe(false);
  expect(host.querySelector('[role=alert]')).not.toBeNull();
});

it('open until every item is ticked; the faults make a note', () => {
  expect(phoneCheckOpen({ phoneCheck: check() })).toBe(true);
  expect(phoneCheckOpen({ phoneCheck: check({ ticks: ['open', 'p0', 'f0'] }) })).toBe(false);
  expect(phoneCheckOpen({ phoneCheck: null })).toBe(false);
  expect(faultNote(check())).toBe('Edit: Cut wipes it\nEdit: Crooked');
});
