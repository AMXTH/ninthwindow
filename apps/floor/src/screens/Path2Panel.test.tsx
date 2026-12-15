import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { OwnerError, type OwnerPath2 } from '../api.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { Path2Panel, path2Shown, path2Summary } = await import('./Path2Panel.tsx');
const { orderView } = await import('./fixtures.ts');

const LINES = ['Claude build work: $15.00', 'Review and setup, 6 hours: $240.00', 'Margin (15%): $38.25',
  'Your $24 start, credited: −$24.00', "Total: $269.00 (half to start, half when you're happy)"];
const job = (state: OwnerPath2['state'], over: Partial<OwnerPath2> = {}): OwnerPath2 => ({
  state, kind: 'full', items: ['Sign-in, synced across devices'], hours: 6, claudeCents: 1500, hostingCents: 0, totalCents: 26900,
  halfCents: 13500, lines: LINES, eta: '2026-12-19', firstPaidAt: null, secondPaidAt: null, ...over,
});
const SETTINGS = { rateCents: 2500, marginPct: 5, baseCents: 15000, baseHours: 5, recBaseCents: 7500, recBaseHours: 3, paused: false, slots: 2, busy: 1 };

let host: HTMLDivElement;
let root: Root;
const changed = vi.fn();
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const render = (p: OwnerPath2, settings = SETTINGS) =>
  act(() => root.render(<Path2Panel order={orderView({ stage: 'full_build', paymentState: 'released' }, { path2: p, path2Settings: settings })} onChanged={changed} />));
const keys = () => [...host.querySelectorAll('button')].map((b) => b.textContent);
const press = async (name: string) => {
  const b = [...host.querySelectorAll('button')].find((x) => x.textContent === name) as HTMLButtonElement;
  expect(b, name).toBeTruthy();
  act(() => b.click());
  await flush();
};

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue({ state: 'awaiting_first', emailed: true });
  changed.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('Path2Panel', () => {
  it('shows the quote lines, the items, the state and the estimated finish (ET date)', () => {
    render(job('queued'));
    const text = host.textContent ?? '';
    expect(text).toContain('The full version');
    expect(text).toContain('Sign-in, synced across devices');
    for (const l of LINES) expect(text).toContain(l);
    expect(text).toContain('Queued');
    expect(text).toContain('Sat 19 Dec');
    expect(text).toContain('1 of 2 jobs in progress');
  });

  it('shows the right keys for each state', () => {
    const cases: [OwnerPath2['state'], string[]][] = [
      ['offered', ['Withdraw the offer']],
      ['queued', ['Start the build', 'Cancel the full build']],
      ['awaiting_first', ['Cancel the full build']],
      ['in_progress', ['Ready: ask for the second half']],
      ['awaiting_second', []],
      ['complete', []],
      ['cancelled', []],
    ];
    for (const [state, want] of cases) {
      render(job(state));
      expect(keys(), state).toEqual(want);
    }
  });

  it('Start the build: owner-order path2_start, then the order reloads and says the client was emailed', async () => {
    render(job('queued'));
    await press('Start the build');
    expect(fetchMock).toHaveBeenCalledWith('owner-order', { body: JSON.stringify({ orderId: 'o1', action: 'path2_start' }) });
    expect(changed).toHaveBeenCalled();
    expect(host.querySelector('[role=status]')?.textContent).toBe('Started. The client was emailed the link to pay the first half.');
  });

  it('Start with every slot taken (409 full) says so in plain words', async () => {
    fetchMock.mockRejectedValue(new OwnerError(409, 'full'));
    render(job('queued'), { ...SETTINGS, busy: 2 });
    await press('Start the build');
    expect(host.querySelector('[role=alert]')?.textContent).toBe(
      'Every slot is taken (2 of 2 jobs in progress). Finish or cancel one first, or allow more jobs at once in Settings.');
  });

  it('Ready: owner-order path2_ready', async () => {
    fetchMock.mockResolvedValue({ state: 'awaiting_second', emailed: false });
    render(job('in_progress', { firstPaidAt: '2026-12-10T15:00:00Z' }));
    expect(host.textContent).toContain('First half paid');
    await press('Ready: ask for the second half');
    expect(fetchMock).toHaveBeenCalledWith('owner-order', { body: JSON.stringify({ orderId: 'o1', action: 'path2_ready' }) });
    expect(host.querySelector('[role=status]')?.textContent).toBe("Asked for the second half. The email didn't go: tell the client yourself.");
  });

  it('Cancel asks first, then sends path2_cancel; Keep it closes the question', async () => {
    fetchMock.mockResolvedValue({ state: 'cancelled' });
    render(job('awaiting_first'));
    await press('Cancel the full build');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(host.textContent).toContain('The order is declined and its payment page closed. Tell the client yourself.');
    await press('Keep it');
    expect(keys()).toEqual(['Cancel the full build']);
    await press('Cancel the full build');
    await press('Yes, cancel');
    expect(fetchMock).toHaveBeenCalledWith('owner-order', { body: JSON.stringify({ orderId: 'o1', action: 'path2_cancel' }) });
    expect(changed).toHaveBeenCalled();
  });

  it('a stale offer is hidden once the client took the $39 version or said no thanks (stage past brief)', () => {
    const at = (stage: 'brief' | 'approved' | 'building' | 'declined' | 'full_build' | 'complete', p: OwnerPath2) =>
      orderView({ stage, paymentState: 'released' }, { path2: p, path2Settings: SETTINGS });
    for (const stage of ['approved', 'building', 'declined'] as const) {
      expect(path2Shown(at(stage, job('offered'))), stage).toBe(false);
      act(() => root.render(<Path2Panel order={at(stage, job('offered'))} onChanged={changed} />));
      expect(host.textContent, stage).toBe('');
    }
    expect(path2Shown(at('brief', job('offered')))).toBe(true);
    expect(path2Shown(at('full_build', job('queued')))).toBe(true);
    expect(path2Shown(at('complete', job('complete')))).toBe(true);
    // a job that was chosen or cancelled is history worth keeping in view (a full build cancelled -> declined)
    expect(path2Shown(at('declined', job('cancelled')))).toBe(true);
    expect(path2Shown(orderView({ stage: 'brief' }, { path2: null }))).toBe(false);
  });

  it('path2Summary: the state in a few words', () => {
    expect(path2Summary(job('queued'))).toBe('Queued');
    expect(path2Summary(job('awaiting_second'))).toBe('Waiting on the second half');
    expect(path2Summary(null)).toBe('');
  });
});
