import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Order, etaDay } from './Order.tsx';
import { api, ApiError, type OrderView, type Path2View } from '../api.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LINES = ['Build, first 5 hours: $150.00', 'Extra hours, 7 at $25: $175.00', 'AI use: $30.00', 'Margin (5%): $17.75',
  'Your $24 start, credited: −$24.00', "Total: $349.00 (half to start, half when you're happy)"];
const DIY = ['AI plan: about $20 a month', "Extra AI usage when a build runs past a plan's limits: about $24–$60",
  "Your time: about 36–60 hours, more if you're new to this", 'About $44–$80, plus your time. The brief and the plan are yours either way.'];
const P2: Path2View = {
  kind: 'full', state: 'offered', totalCents: 34900, halfCents: 17500, items: ['Shared with your family', 'Up to 10 screens'],
  lines: LINES, diy: DIY, eta: '2026-12-19', payUrl: null,
};
const VIEW: OrderView = {
  number: 1042, firstName: 'Maria', stage: 'brief', paymentState: 'held', plan: 'basic', feeCents: 1500, holdCents: 2400,
  holdExpiresAt: '2026-12-21T10:00:00.000Z', createdAt: '2026-12-14T10:00:00.000Z', summary: [],
  brief: { markdown: 'A shared plant-care tracker for the whole family.', pdfUrl: 'https://storage.test/b.pdf' },
  briefChanges: 0, briefChangesMax: 3, path2: P2,
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

async function show(v: OrderView) {
  vi.spyOn(api, 'viewOrder').mockResolvedValue(v);
  await act(async () => { root.render(<Order token="tok" />); });
}
/** The page's buttons and links that build, decline or pay, top to bottom. */
const actions = () => [...host.querySelectorAll('button, a')]
  .map((e) => e.getAttribute('aria-label') ?? e.textContent?.trim() ?? '')
  .filter((t) => /^(Build|No thanks|Pay)/.test(t));

describe('the order page at brief: build the full version, the $39 version, or no thanks', () => {
  it('a full-version quote: the full card on top, then the $39 card, then No thanks', async () => {
    await show(VIEW);
    expect(actions()).toEqual(['Build the full version ($349)', 'Build the $39 version', "No thanks, I'll keep my brief"]);
    const text = host.textContent ?? '';
    expect(text).toContain("Pick how you'd like it built");
    expect(text).toContain('Everything you asked for');
    expect(text).toContain('Shared with your family');
    expect(text).toContain('Estimated finish Sat Dec 19');
    expect(text).toContain('Build, first 5 hours$150.00');
    expect(text).toContain('Extra hours, 7 at $25$175.00');
    expect(text).toContain('Margin (5%)$17.75');
    // the do-it-yourself box: a heading, then one line each
    const diy = host.querySelector('.nw-paths__diy')!;
    expect(diy.querySelector('.nw-paths__diyhead')?.textContent).toBe('Doing it yourself');
    expect([...diy.querySelectorAll('li')].map((l) => l.textContent)).toEqual(DIY);
    expect(text).not.toContain('Our pick');
    expect(text).not.toMatch(/Get a quote/i);
  });

  it('a recommended quote: the $39 card first, the recommended card with Our pick in the middle, then No thanks', async () => {
    await show({ ...VIEW, path2: { ...P2, kind: 'recommended', totalCents: 7700, items: ['**Streaks and a weekly chart**, so progress is easy to see'] } });
    expect(actions()).toEqual(['Build the $39 version', 'Build the recommended version ($77)', "No thanks, I'll keep my brief"]);
    expect(host.textContent).toContain('Our pick');
    expect(host.textContent).toContain('Your brief, plus one thing we think would make it great:');
    expect(host.querySelector('.nw-paths__items b')?.textContent).toBe('Streaks and a weekly chart');
  });

  it('no quote (none sent, or paused): only the $39 version and No thanks', async () => {
    await show({ ...VIEW, path2: null });
    expect(actions()).toEqual(['Build the $39 version', "No thanks, I'll keep my brief"]);
    expect(host.textContent).not.toContain("Pick how you'd like it built");
  });

  it('holding Build the full version while the $39 approval is going through (409 busy): says so and refreshes', async () => {
    await show(VIEW);
    const choose = vi.spyOn(api, 'chooseFull').mockRejectedValue(new ApiError(409, 'busy'));
    const views = vi.mocked(api.viewOrder).mock.calls.length;
    const btn = host.querySelector('[aria-label="Build the full version ($349)"]')!;
    await act(async () => {
      btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await new Promise((ok) => setTimeout(ok, 1000));
    });
    expect(choose).toHaveBeenCalledWith('tok');
    expect(host.textContent).toContain('Your $39 version is going through just now. This page updates by itself.');
    expect(host.textContent).not.toContain("This option isn't open any more.");
    expect(vi.mocked(api.viewOrder).mock.calls.length).toBeGreaterThan(views);
  });

  it('an older plan keeps Decline and Hold to approve', async () => {
    await show({ ...VIEW, plan: 'two_weeks', path2: null });
    expect(actions()).toEqual([]);
    expect(host.querySelector('[aria-label="Hold to approve"]')).not.toBeNull();
  });
});

describe('the order page at full_build', () => {
  it('queued, no payUrl: in line, with the estimated finish and nothing to pay yet', async () => {
    await show({ ...VIEW, stage: 'full_build', paymentState: 'released', path2: { ...P2, state: 'queued' } });
    expect(host.querySelector('h1')?.textContent).toBe("You're in line");
    const text = host.textContent ?? '';
    expect(text).toContain("You're in the queue.");
    expect(text).toContain('Sat Dec 19');
    expect(text).toContain('Estimated finish');
    expect(text).not.toContain('updated as the line moves'); // the date is set once, at the brief
    expect(text).toContain('Due at start$175');
    expect(text).toContain('Due at the end$174');
    expect(text).toContain('Changed your mind?');
    expect(actions()).toEqual([]);
  });

  it('awaiting the first half: Pay the first half ($175) goes to the Checkout page', async () => {
    await show({ ...VIEW, stage: 'full_build', paymentState: 'released', path2: { ...P2, state: 'awaiting_first', payUrl: 'https://checkout.stripe.com/c/pay/cs_1' } });
    const pay = [...host.querySelectorAll('a')].find((a) => a.textContent === 'Pay the first half ($175)');
    expect(pay?.getAttribute('href')).toBe('https://checkout.stripe.com/c/pay/cs_1');
  });

  it('awaiting the first half without a page yet: the Pay button asks order-full for one', async () => {
    await show({ ...VIEW, stage: 'full_build', paymentState: 'released', path2: { ...P2, state: 'awaiting_first' } });
    expect(actions()).toEqual(['Pay the first half ($175)']);
    const choose = vi.spyOn(api, 'chooseFull').mockResolvedValue({ state: 'awaiting_first', payUrl: null });
    const btn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Pay the first half ($175)')!;
    await act(async () => { btn.click(); });
    expect(choose).toHaveBeenCalledWith('tok');
  });

  it('awaiting the second half with its page expired: the Pay button asks order-full for a new one', async () => {
    await show({ ...VIEW, stage: 'full_build', paymentState: 'released', path2: { ...P2, state: 'awaiting_second' } });
    expect(actions()).toEqual(['Pay the second half ($174)']);
    const choose = vi.spyOn(api, 'chooseFull').mockResolvedValue({ state: 'awaiting_second', payUrl: null });
    const btn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Pay the second half ($174)')!;
    await act(async () => { btn.click(); });
    expect(choose).toHaveBeenCalledWith('tok');
  });
});

describe('the order page once both halves are paid (stage complete)', () => {
  const done = { ...VIEW, stage: 'complete', paymentState: 'released', path2: { ...P2, state: 'complete' as const } } as OrderView;
  it('shows the full-build view and headline, not the Path 1 app cards, download news or plan card', async () => {
    await show(done);
    expect(host.querySelector('h1')?.textContent).toBe('Your app is finished');
    const text = host.textContent ?? '';
    expect(text).toContain('Thanks! Both halves are paid.');
    expect(text).not.toContain('You can download it');
    expect(text).not.toContain('Your plan and payment');
    expect(host.querySelector('.nw-ac')).toBeNull();
    expect(text).not.toContain('Connect');
  });
  it('a Path 1 complete order still shows its app cards and plan card', async () => {
    await show({ ...VIEW, stage: 'complete', paymentState: 'captured', path2: null } as OrderView);
    expect(host.textContent).toContain('Your plan and payment');
  });
});

describe('etaDay', () => {
  it('reads a stored Eastern date as itself', () => {
    expect(etaDay('2026-12-19')).toBe('Sat Dec 19');
    expect(etaDay('2027-01-02')).toBe('Sat Jan 2');
  });
});

describe('What happens next, for a basic order at the brief stage', () => {
  it('names the three choices and the one check, with no old approve/rounds wording', async () => {
    await show(VIEW);
    const steps = [...host.querySelectorAll('.nw-order__steps li')].map((l) => l.textContent ?? '');
    expect(steps[1]).toContain('Build the $39 version');
    expect(steps[1]).toContain("we charge the $24 we're holding");
    expect(steps[1]).toContain("No thanks, I'll keep my brief");
    expect(steps[1]).toContain('the hold is released');
    expect(steps[1]).toContain('the bigger version if we quote one');
    expect(steps[1]).not.toContain('or the full version');
    expect(steps[2]).toContain("tell us once and we'll fix it");
    expect(host.textContent).not.toContain("rounds of changes");
    expect(host.textContent).not.toContain('Approve, and we charge');
  });
  it('an older plan keeps its copy', async () => {
    await show({ ...VIEW, plan: 'starter', path2: null, holdCents: 8400 });
    const steps = [...host.querySelectorAll('.nw-order__steps li')].map((l) => l.textContent ?? '');
    expect(steps[1]).toContain("Approve, and we charge the $84 we're holding");
    expect(steps[2]).toContain("rounds of changes");
  });
});
