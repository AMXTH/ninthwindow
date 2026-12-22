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

const PRICES: Prices = { tier: 'founding', feeCents: 1500, plans: { basic: { totalCents: 3900, holdCents: 2400 } } };
const TODAY = 'Today: $15 brief fee (credited) · Held, not charged: $24 · Brief in up to 24 hours';

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  useFlow.getState().reset();
  useFlow.setState({ resumeToken: 'tok', plan: 'starter', firstName: 'Ann', email: 'ann@example.com' });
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
const today = () => host.querySelector('.nw-plan__breakdown')?.textContent ?? '';
const pay = async () => {
  const b = [...host.querySelectorAll('button')].find((x) => /Continue to secure payment/.test(x.textContent ?? ''))!;
  await act(async () => { b.click(); });
};

describe('Plan: the $39 start', () => {
  it('has no dial and no preview box; the readout reads $39 and the line under it is exact', async () => {
    await show(PRICES);
    expect(host.querySelector('h1')!.textContent).toBe('Your $39 start');
    expect(host.querySelector('[role=slider]')).toBeNull();
    expect(host.querySelector('input[type=checkbox]')).toBeNull();
    expect(host.textContent).not.toContain('Clickable preview');
    expect(host.querySelector('[data-testid=plan-total]')!.textContent).toBe('$39');
    expect(today()).toBe(TODAY);
  });

  it('says before payment that the card is saved, why, and that it is used for nothing else', async () => {
    await show(PRICES);
    const saved = host.querySelector('.nw-plan__saved')!;
    expect(saved.textContent).toBe("Your card is saved with Stripe so we can place the $24 hold. We won't use it for anything you haven't agreed to.");
    const button = [...host.querySelectorAll('button')].find((x) => /Continue to secure payment/.test(x.textContent ?? ''))!;
    expect(button.getAttribute('aria-describedby')).toContain(saved.id);
  });

  it('the heading names the start price only once the prices are in; never a guess', async () => {
    vi.spyOn(api, 'prices').mockRejectedValue(new ApiError(500, 'server_error'));
    await act(async () => { root.render(<Plan />); });
    expect(host.querySelector('h1')!.textContent).toBe('Your start');
  });

  it('Continue sends plan basic with the quote and no preview, whatever plan or preview tick was stored', async () => {
    useFlow.setState({ preview: true });
    await show(PRICES);
    await pay();
    expect(api.checkout).toHaveBeenCalledTimes(1);
    const sent = vi.mocked(api.checkout).mock.calls[0]![0];
    expect(sent.plan).toBe('basic');
    expect(sent.quote).toEqual({ tier: 'founding', feeCents: 1500, totalCents: 3900 });
    expect(sent).not.toHaveProperty('preview');
    expect(useFlow.getState().plan).toBe('basic');
  });
});
