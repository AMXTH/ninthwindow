import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { OwnerError } from '../api.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { HandoverPanel } = await import('./HandoverPanel.tsx');
const { orderView } = await import('./fixtures.ts');

let host: HTMLDivElement;
let root: Root;
const changed = vi.fn();
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const handover = { readyAt: '2030-12-10T17:00:00Z', autoSendAt: '2030-12-10T21:05:00Z', sentAt: null, zipPath: 'nw-abcdefghij/handover-b4.zip', finalUrl: 'https://handover.nw-abcdefghij.pages.dev' };

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue({ stage: 'delivered', buildId: 9 });
  changed.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('HandoverPanel', () => {
  it('shows the final app, the zip, and when it sends by itself (ET)', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-12-10T18:00:00Z') });
    act(() => root.render(<HandoverPanel order={orderView({}, { handover })} onChanged={changed} />));
    vi.useRealTimers();
    expect(host.querySelector('[data-testid="auto-send"]')!.textContent).toBe('Sends by itself at 4:05 pm ET');
    const open = [...host.querySelectorAll('a')].find((a) => a.textContent === 'Open final app') as HTMLAnchorElement;
    expect(open.href).toBe('https://handover.nw-abcdefghij.pages.dev/');
    expect(host.textContent).toContain('handover-b4.zip');
  });

  it('Send to client calls send_handover; a refusal is said in words', async () => {
    act(() => root.render(<HandoverPanel order={orderView({}, { handover })} onChanged={changed} />));
    const send = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Send to client')!;
    act(() => send().click());
    await flush();
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ orderId: 'o1', action: 'send_handover' });
    expect(changed).toHaveBeenCalled();
    fetchMock.mockRejectedValue(new OwnerError(409, 'wrong_stage'));
    act(() => send().click());
    await flush();
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("This order can't be built now.");
  });

  it('once sent it says so and offers no key', async () => {
    act(() => root.render(<HandoverPanel order={orderView({}, { handover: { ...handover, sentAt: '2030-12-10T19:00:00Z', autoSendAt: null } })} onChanged={changed} />));
    expect(host.textContent).toContain('Sending to the client');
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Send to client')).toBe(false);
  });
});
