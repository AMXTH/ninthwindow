import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { Settings } = await import('./Settings.tsx');

const PATH2 = { rateCents: 4000, marginPct: 15, slots: 2, weeklyHours: 15, paused: false };
const SETTINGS = { smsEnabled: false, keyDates: [], alertSounds: {}, briefHours: 24, briefAutoHours: 3, idleMinutes: 15, path2: PATH2 };

let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const field = (label: string) => {
  const l = [...host.querySelectorAll('label')].find((x) => x.textContent?.startsWith(label))!;
  return host.querySelector(`#${CSS.escape(l.htmlFor)}`) as HTMLInputElement;
};
const type = (el: HTMLInputElement, value: string) =>
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
const card = () => [...host.querySelectorAll('.fl-set')].find((c) => c.querySelector('h2')?.textContent === 'Full version')!;
const saveKey = () => [...card().querySelectorAll('button')].find((b) => b.textContent === 'Save') as HTMLButtonElement;
const posts = () => fetchMock.mock.calls.filter((c) => c[1]?.body).map((c) => JSON.parse(c[1].body));

beforeEach(async () => {
  fetchMock.mockReset().mockImplementation(async (_p: string, init: RequestInit) =>
    (init?.body ? { ...SETTINGS, ...JSON.parse(String(init.body)) } : SETTINGS));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<Settings />));
  await flush();
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('Settings: the full version', () => {
  it('shows the rate in dollars, the margin, jobs at once and weekly hours; Save sends the whole path2 object', async () => {
    expect([field('Rate').value, field('Margin').value, field('Jobs at once').value, field('Your hours a week').value]).toEqual(['40', '15', '2', '15']);
    expect(saveKey().disabled).toBe(true);
    type(field('Rate'), '50');
    type(field('Jobs at once'), '3');
    act(() => saveKey().click());
    await flush();
    expect(posts()).toEqual([{ path2: { ...PATH2, rateCents: 5000, slots: 3 } }]);
  });

  it('out of range turns Save off', () => {
    type(field('Jobs at once'), '6');
    expect(saveKey().disabled).toBe(true);
    expect(card().textContent).toContain('Whole numbers in the ranges shown.');
    type(field('Jobs at once'), '5');
    type(field('Your hours a week'), '61');
    expect(saveKey().disabled).toBe(true);
  });

  it('"Pause full-version offers" saves at once with the rest kept', async () => {
    const sw = card().querySelector('[role=switch]') as HTMLButtonElement;
    expect(sw.getAttribute('aria-checked')).toBe('false');
    act(() => sw.click());
    await flush();
    expect(posts()).toEqual([{ path2: { ...PATH2, paused: true } }]);
  });
});
