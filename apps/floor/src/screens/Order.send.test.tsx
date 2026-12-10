import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { OwnerOrder } from '../api.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { Order } = await import('./Order.tsx');

const view = (o: Partial<OwnerOrder['order']> = {}): OwnerOrder => ({
  order: {
    id: 'o1', number: 1001, firstName: 'Ann', plan: 'two_weeks', stage: 'submitted', paymentState: 'held', feeCents: 1500, holdCents: 8400,
    holdExpiresAt: null, createdAt: '2026-12-06T10:00:00Z', dueAt: null, briefVersion: 0, briefChanges: 0, secondChanceUntil: null, ...o,
  },
  summary: [], refLinks: [], photos: [], briefs: [], timeline: [], build: null, buildPlan: null, previewUrl: null, appSlug: null,
  buildDueAt: null, approvedAt: null, autoBuildHours: null,
});

let host: HTMLDivElement;
let root: Root;
let scrollTo: ReturnType<typeof vi.fn>;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const matchMedia = (reduced: boolean) => vi.fn(() => ({ matches: reduced, addEventListener() {}, removeEventListener() {} }));

beforeEach(() => {
  fetchMock.mockReset();
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  scrollTo = vi.fn();
  Object.assign(window, { scrollTo, matchMedia: matchMedia(false) });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** Opens the order, types a brief and presses Send brief. */
async function sendBrief(answer: 'ok' | Error) {
  let sent = false;
  fetchMock.mockImplementation(async (path: string) => {
    if (path === 'owner-order') return view(sent ? { stage: 'brief', briefVersion: 1 } : {});
    if (answer instanceof Error) throw answer;
    sent = true;
    return { outcome: 'sent', version: 1, changes: 0, emailed: true, texted: false };
  });
  act(() => root.render(<Order id="o1" />));
  await flush();
  const box = host.querySelector('textarea') as HTMLTextAreaElement;
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => { set.call(box, '# Water\n\nCount glasses.'); box.dispatchEvent(new Event('input', { bubbles: true })); });
  const send = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Send brief')!;
  act(() => send.click());
  await flush();
}

describe('Order: back to the order after Send brief', () => {
  it('scrolls to the top (smoothly), focuses the order heading, keeps the Sent message, and reloads', async () => {
    await sendBrief('ok');
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    expect(document.activeElement).toBe(host.querySelector('h1'));
    expect(host.querySelector('[role=status]')?.textContent).toBe('Sent. Emailed ✓ · Texted —');
    expect(fetchMock.mock.calls.filter((c) => c[0] === 'owner-order')).toHaveLength(2);
    expect(host.textContent).toContain('Brief');
  });

  it('jumps without animation under reduced motion', async () => {
    window.matchMedia = matchMedia(true) as never;
    await sendBrief('ok');
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });
  });

  it('does not scroll when the send fails', async () => {
    const { OwnerError } = await import('../api.ts');
    await sendBrief(new OwnerError(400, 'bad_request'));
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
