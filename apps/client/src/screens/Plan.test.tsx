import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Plan } from './Plan.tsx';
import { api, ApiError, type Prices } from '../api.ts';
import { useFlow } from '../state.ts';

vi.mock('../sync.ts', () => ({
  syncDraft: vi.fn(async () => ({ ok: true })),
  isOffline: () => false,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PRICES: Prices = {
  tier: 'founding', feeCents: 1500, previewCents: 2000,
  plans: { basic: { totalCents: 3900, holdCents: 2400 }, starter: { totalCents: 4900, holdCents: 3400 }, two_weeks: { totalCents: 9900, holdCents: 8400 },
    thirty_days: { totalCents: 14900, holdCents: 13400 } },
};
const TODAY_TICKED = 'Today: $15 brief fee (credited) + $20 preview = $35';
const SUB = "A simple tap-through sketch of your main screens, so you can feel how your app flows before you approve your brief. Sample content, not the finished look. Not part of the plan price; refunded if we don't send it.";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  useFlow.getState().reset();
  useFlow.setState({ resumeToken: 'tok', plan: 'two_weeks', firstName: 'Ann', email: 'ann@example.com' });
  // rejects, so the page never navigates to the payment page; the tests read what checkout was sent
  vi.spyOn(api, 'checkout').mockRejectedValue(new ApiError(500, 'stub'));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

async function show(prices: Prices) {
  vi.spyOn(api, 'prices').mockResolvedValue(prices);
  await act(async () => { root.render(<Plan />); });
}
const box = () => host.querySelector<HTMLInputElement>('input[type=checkbox]');
const today = () => host.querySelector('.nw-plan__breakdown')?.textContent ?? '';
const pay = async () => {
  const b = [...host.querySelectorAll('button')].find((x) => /Continue to secure payment/.test(x.textContent ?? ''))!;
  await act(async () => { b.click(); });
};

describe('Plan: Clickable preview tick box', () => {
  it('is a real checkbox with the exact label and subtext, unticked to start', async () => {
    await show(PRICES);
    const c = box()!;
    expect(c).toBeTruthy();
    expect(c.checked).toBe(false);
    const label = host.querySelector(`label[for="${c.id}"]`)!;
    expect(label.textContent).toBe('Clickable preview +$20');
    const sub = host.querySelector<HTMLElement>(`#${CSS.escape(c.getAttribute('aria-describedby')!)}`)!;
    expect(sub.textContent!.replace(/\s+/g, ' ').trim()).toBe(SUB);
    expect(sub.hidden).toBe(true);
    expect(sub.querySelector('b')!.textContent).toBe('Not part of the plan price');
    expect(sub.querySelector('i')!.textContent!.replace(/\s+/g, ' ')).toBe("refunded if we don't send it.");
    const more = [...host.querySelectorAll('button')].find((b) => b.textContent === "What's that?")!;
    expect(more.getAttribute('aria-expanded')).toBe('false');
    await act(async () => { more.click(); });
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(sub.hidden).toBe(false);
    expect(c.checked).toBe(false);
    expect(today()).toBe('Today: $15 brief fee (credited) · Held, not charged: $84 · Brief in up to 72 hours');
  });

  it('ticked: the Today line adds the preview, and checkout gets preview: true and the quote\'s previewCents', async () => {
    await show(PRICES);
    await act(async () => { box()!.click(); });
    expect(box()!.checked).toBe(true);
    expect(host.querySelector('.nw-plan__today')!.textContent).toBe(TODAY_TICKED);
    await pay();
    expect(api.checkout).toHaveBeenCalledTimes(1);
    const sent = vi.mocked(api.checkout).mock.calls[0]![0];
    expect(sent.preview).toBe(true);
    expect(sent.quote).toEqual({ tier: 'founding', feeCents: 1500, totalCents: 9900, previewCents: 2000 });
  });

  it('untouched: preview is false and the quote has no previewCents', async () => {
    await show(PRICES);
    await pay();
    const sent = vi.mocked(api.checkout).mock.calls[0]![0];
    expect(sent.preview).toBe(false);
    expect(sent.quote).not.toHaveProperty('previewCents');
  });

  it('is remembered in the flow state', async () => {
    await show(PRICES);
    await act(async () => { box()!.click(); });
    expect(useFlow.getState().preview).toBe(true);
  });

  it.each([0, undefined])('is not shown when previewCents is %s, even if it was ticked before', async (previewCents) => {
    useFlow.setState({ preview: true });
    await show({ ...PRICES, previewCents });
    expect(host.querySelector('.nw-plan__device')).toBeTruthy();
    expect(host.textContent).not.toContain('Clickable preview');
    await pay();
    const sent = vi.mocked(api.checkout).mock.calls[0]![0];
    expect(sent.preview).toBe(false);
    expect(sent.quote).not.toHaveProperty('previewCents');
    expect(today()).toBe('Today: $15 brief fee (credited) · Held, not charged: $84 · Brief in up to 72 hours');
  });
});
