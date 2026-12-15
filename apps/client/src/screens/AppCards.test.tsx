import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AppCards, localTime } from './AppCards.tsx';
import { api, ApiError, type OrderView } from '../api.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

const VIEW = {
  number: 1001, firstName: 'Maria', stage: 'delivered', paymentState: 'captured', plan: 'two_weeks', feeCents: 1500, holdCents: 8400,
  holdExpiresAt: null, createdAt: '2026-12-01T10:00:00.000Z', summary: [],
  appUrl: 'https://apps.example.test/nw-abc/', roundsLeft: 12, roundsMax: 14, perDay: false,
  planEndsAt: '2026-12-20T21:00:00.000Z', paused: false, closing: false,
  rounds: [{ number: 1, status: 'delivered', dueAt: '2026-12-09T21:00:00.000Z' }, { number: 2, status: 'queued', dueAt: '2026-12-10T21:00:00.000Z' }],
  hostedUntil: null, downloadUrl: null,
} as unknown as OrderView;

const ALL_BACK = { rounds: [{ number: 1, status: 'delivered', dueAt: '2026-12-09T21:00:00.000Z' }] } as Partial<OrderView>;
const show = (v: Partial<OrderView> = {}, opts: { howOpen?: boolean; refresh?: () => void } = {}) =>
  act(() => root.render(<AppCards view={{ ...VIEW, ...v } as OrderView} token="tok" howOpen={opts.howOpen} onChanged={opts.refresh ?? (() => {})} />));
const btn = (t: string | RegExp) => [...host.querySelectorAll('button')].find((b) => (typeof t === 'string' ? b.textContent?.trim() === t : t.test(b.textContent ?? '')))!;
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click(); }); };

describe('localTime', () => {
  it('reads "Thu 10 Dec, 4:00 pm" in the given zone, no "ET"', () => {
    expect(localTime('2026-12-10T21:00:00Z', 'America/New_York')).toBe('Thu 10 Dec, 4:00 pm');
    expect(localTime('2026-12-10T21:00:00Z', 'America/Los_Angeles')).toBe('Thu 10 Dec, 1:00 pm');
    expect(localTime('2026-07-10T20:05:00Z', 'UTC')).toBe('Fri 10 Jul, 8:05 pm');
    expect(localTime('2026-12-10T05:00:00Z', 'UTC')).toBe('Thu 10 Dec, 5:00 am');
  });
});

describe('AppCards, delivered', () => {
  it('shows Install, steps for both phones, Connect my app, rounds, How it works and Finish', () => {
    show();
    const text = host.textContent!;
    expect(btn('Install')).toBeTruthy();
    expect(text).toContain('Android');
    expect(text).toContain('iPhone');
    expect(btn('Connect my app')).toBeTruthy();
    expect(text).toContain('12 of 14 rounds left');
    expect(text).toContain(`Your plan ends ${localTime('2026-12-20T21:00:00.000Z')}`);
    expect(text).not.toContain(' ET');
    expect(text).toContain('Round 1: back with you');
    expect(text).toContain(`Round 2: in the queue · back by ${localTime('2026-12-10T21:00:00.000Z')}`);
    expect(text).toContain('How it works');
    expect(btn("I'm happy: finish my app")).toBeUndefined(); // Round 2 is queued: the line shows instead
  });
  it('a 30-day plan counts rounds per day', () => {
    show({ perDay: true, roundsLeft: 2, roundsMax: 3 });
    expect(host.textContent).toContain('2 of 3 rounds left for the day');
  });
  it('the talk-through line opens How it works', async () => {
    show();
    expect(host.textContent).toContain('New: you can just talk your changes through. Tap the mic in your app.');
    expect(host.querySelector('details')!.open).toBe(false);
    await click(btn('How it works'));
    expect(host.querySelector('details')!.open).toBe(true);
  });
  it('Install: a tab closed before the code arrives shows the code instead', async () => {
    const tab = { opener: 1, close: vi.fn(), location: { replace: vi.fn(() => { throw new Error('closed'); }) } };
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    vi.spyOn(api, 'connectApp').mockResolvedValue({ code: 'K7M2QX', expiresAt: '2026-12-10T10:10:00.000Z' });
    show();
    await click(btn('Install'));
    expect(host.querySelector('[data-testid="pair-code"]')?.textContent).toBe('K7M2QX');
  });
  it('paused: says the plan waits', () => {
    show({ paused: true });
    expect(host.textContent).toContain('Paused while we work on your changes');
    expect(host.textContent).not.toContain('Your plan ends');
  });
  it('the three tutorial cards use the exact copy; closed by default, open with ?how=1', () => {
    show();
    const d = host.querySelector('details')!;
    expect(d.open).toBe(false);
    for (const t of ['Talk it through', 'Check the list', 'Send when ready',
      'Tap the mic and say everything you\'d like changed, in your own words. Take your time.',
      'This is exactly what we\'ll read. Fix any line, remove it, or add one.',
      'Each send is one round. Collect everything first, then send once.']) expect(d.textContent).toContain(t);
    show({}, { howOpen: true });
    expect(host.querySelector('details')!.open).toBe(true);
  });
  it('Connect my app shows the 6-character code large with its validity', async () => {
    vi.spyOn(api, 'connectApp').mockResolvedValue({ code: 'K7M2QX', expiresAt: '2026-12-10T10:10:00.000Z' });
    show();
    await click(btn('Connect my app'));
    const code = host.querySelector('[data-testid="pair-code"]')!;
    expect(code.textContent).toBe('K7M2QX');
    expect(host.textContent).toContain('Valid for 10 minutes');
  });
  it('Connect my app: a rate limit is said in words', async () => {
    vi.spyOn(api, 'connectApp').mockRejectedValue(new ApiError(429, 'rate_limited'));
    show();
    await click(btn('Connect my app'));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Lots of tries');
  });
  it('Install calls connect, then opens appUrl#pair=<code>', async () => {
    vi.spyOn(api, 'connectApp').mockResolvedValue({ code: 'K7M2QX', expiresAt: 'x' });
    const replace = vi.fn();
    const open = vi.spyOn(window, 'open').mockReturnValue({ location: { replace }, close: vi.fn() } as unknown as Window);
    show();
    await click(btn('Install'));
    expect(open).toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith('https://apps.example.test/nw-abc/#pair=K7M2QX');
  });
  it('Finish asks first: nothing is sent until the sheet confirms', async () => {
    const finish = vi.spyOn(api, 'finishApp').mockResolvedValue({ closing: true });
    const changed = vi.fn();
    show(ALL_BACK, { refresh: changed });
    await click(btn("I'm happy: finish my app"));
    expect(finish).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    await click(btn('Not yet'));
    expect(finish).not.toHaveBeenCalled();
    await click(btn("I'm happy: finish my app"));
    await click(btn('Yes, finish my app'));
    expect(finish).toHaveBeenCalledWith('tok');
    expect(changed).toHaveBeenCalled();
  });
  it('a round open (queued, building or testing): no finish key, one plain line instead', () => {
    for (const status of ['queued', 'building', 'testing'] as const) {
      show({ rounds: [{ number: 1, status, dueAt: null }] } as Partial<OrderView>);
      expect(btn("I'm happy: finish my app"), status).toBeUndefined();
      expect(host.textContent).toContain("Your latest changes are on their way. You can finish once they're in your app.");
    }
    show(ALL_BACK);
    expect(btn("I'm happy: finish my app")).toBeTruthy();
    expect(host.textContent).not.toContain('on their way');
  });
  it('a 409 rounds_open from the server shows the same line and hides the key', async () => {
    vi.spyOn(api, 'finishApp').mockRejectedValue(new ApiError(409, 'rounds_open'));
    const changed = vi.fn();
    show(ALL_BACK, { refresh: changed });
    await click(btn("I'm happy: finish my app"));
    await click(btn('Yes, finish my app'));
    expect(host.textContent).toContain("Your latest changes are on their way. You can finish once they're in your app.");
    expect(btn("I'm happy: finish my app")).toBeUndefined();
    expect(changed).toHaveBeenCalled();
  });
  it('after a 409 rounds_open, the key returns once the refreshed view shows the round delivered', async () => {
    vi.spyOn(api, 'finishApp').mockRejectedValue(new ApiError(409, 'rounds_open'));
    show(ALL_BACK);
    await click(btn("I'm happy: finish my app"));
    await click(btn('Yes, finish my app'));
    expect(btn("I'm happy: finish my app")).toBeUndefined();
    show({ rounds: [{ number: 1, status: 'delivered', dueAt: null }, { number: 2, status: 'delivered', dueAt: null }] } as Partial<OrderView>);
    expect(btn("I'm happy: finish my app")).toBeTruthy();
    expect(host.textContent).not.toContain('on their way');
  });
  it('closing: no Connect, no Install, no finish, no more rounds; says it is closing', () => {
    show({ closing: true });
    expect(btn('Connect my app')).toBeUndefined();
    expect(btn("I'm happy: finish my app")).toBeUndefined();
    expect(host.textContent).toContain("We're finishing your app");
    expect(host.textContent).toContain('no more rounds');
    expect(host.textContent).not.toContain('rounds left');
  });
});

describe('AppCards, delivered basic order: one check, one fix', () => {
  const BASIC = { plan: 'basic', roundsLeft: 1, roundsMax: 1, rounds: [] } as Partial<OrderView>;
  it('shows Works for me and Something\'s broken, no rounds line and no finish line', () => {
    show(BASIC);
    expect(btn('Works for me')).toBeTruthy();
    expect(btn("Something's broken")).toBeTruthy();
    expect(btn("I'm happy: finish my app")).toBeUndefined();
    expect(host.textContent).not.toContain('rounds left');
  });
  it('Something\'s broken gives the hint; Works for me opens the finish sheet', async () => {
    show(BASIC);
    await click(btn("Something's broken"));
    expect(document.body.textContent).toContain("Tell us what doesn't work or doesn't match your brief. For new ideas, use your notes and your own AI.");
    await click(btn('Got it'));
  });
  it('Works for me finishes the app through the same sheet', async () => {
    const fin = vi.spyOn(api, 'finishApp').mockResolvedValue(undefined as never);
    show(BASIC);
    await click(btn('Works for me'));
    await click(btn('Yes, finish my app'));
    expect(fin).toHaveBeenCalledWith('tok');
  });
  it('after the one round the Something\'s broken button is gone', () => {
    show({ ...BASIC, roundsLeft: 0, rounds: [{ number: 1, status: 'delivered', dueAt: '2026-12-09T21:00:00.000Z' }] } as Partial<OrderView>);
    expect(btn("Something's broken")).toBeUndefined();
    expect(btn('Works for me')).toBeTruthy();
  });
  it('older plans keep their rounds line and finish key', () => {
    show(ALL_BACK);
    expect(host.textContent).toContain('rounds left');
    expect(btn("I'm happy: finish my app")).toBeTruthy();
    expect(btn("Something's broken")).toBeUndefined();
  });
});

describe('AppCards, complete', () => {
  it('Download your app is the signed link, and the hosting end is named', () => {
    show({ stage: 'complete', downloadUrl: 'https://storage.test/zip?token=1', hostedUntil: '2027-01-09T15:00:00.000Z', closing: true });
    const a = host.querySelector('a[href="https://storage.test/zip?token=1"]')!;
    expect(a.textContent).toContain('Download your app');
    expect(host.textContent).toContain('Hosted by us until Sat 9 Jan');
    expect(btn('Install')).toBeUndefined();
    expect(btn("I'm happy: finish my app")).toBeUndefined();
  });
  it('no link (hosting over): says so, no broken button', () => {
    show({ stage: 'complete', downloadUrl: null, hostedUntil: '2026-12-01T00:00:00.000Z' });
    expect(host.querySelector('a[download], a[href*="zip"]')).toBeNull();
    expect(host.textContent).toContain('The download link is not available');
  });
});
