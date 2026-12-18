import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { Settings } = await import('./Settings.tsx');

const PATH2 = { rateCents: 2500, marginPct: 5, baseCents: 15000, baseHours: 5, recBaseCents: 7500, recBaseHours: 3, slots: 2, weeklyHours: 15, paused: false };
const SETTINGS = {
  smsEnabled: false, keyDates: [], alertSounds: {}, briefHours: 24, briefAutoHours: 3, idleMinutes: 15, path2: PATH2,
  aiMonthlyLimitUsd: null, aiSpendMonthUsd: 3.35,
};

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
    expect([field('Rate').value, field('Margin').value, field('Jobs at once').value, field('Your hours a week').value]).toEqual(['25', '5', '2', '15']);
    expect(saveKey().disabled).toBe(true);
    type(field('Rate'), '50');
    type(field('Jobs at once'), '3');
    act(() => saveKey().click());
    await flush();
    expect(posts()).toEqual([{ path2: { ...PATH2, rateCents: 5000, slots: 3 } }]);
  });

  it('shows each version\'s base in whole dollars and the hours it covers; Save sends them in cents', async () => {
    expect([field('Full version base ($').value, field('Hours the base covers').value, field('Recommended version base ($').value,
      field('Hours the recommended base covers').value]).toEqual(['150', '5', '75', '3']);
    type(field('Full version base ($'), '200');
    type(field('Hours the base covers'), '6');
    type(field('Recommended version base ($'), '90');
    type(field('Hours the recommended base covers'), '4');
    act(() => saveKey().click());
    await flush();
    expect(posts()).toEqual([{ path2: { ...PATH2, baseCents: 20000, baseHours: 6, recBaseCents: 9000, recBaseHours: 4 } }]);
  });

  it('a base out of range (0 to $1,000, 0 to 20 hours) or not whole turns Save off', () => {
    type(field('Full version base ($'), '1001');
    expect(saveKey().disabled).toBe(true);
    type(field('Full version base ($'), '0');
    type(field('Hours the base covers'), '0');
    expect(saveKey().disabled).toBe(false);
    type(field('Hours the recommended base covers'), '21');
    expect(saveKey().disabled).toBe(true);
    type(field('Hours the recommended base covers'), '3');
    type(field('Recommended version base ($'), '75.5');
    expect(saveKey().disabled).toBe(true);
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

describe('Settings: the monthly AI limit', () => {
  const aiCard = () => [...host.querySelectorAll('.fl-set')].find((c) => c.querySelector('h2')?.textContent === 'Monthly AI limit ($)')!;
  const aiSave = () => [...aiCard().querySelectorAll('button')].find((b) => b.textContent === 'Save') as HTMLButtonElement;

  it('starts blank (off) and shows this month\'s estimate', () => {
    expect(field('Monthly AI limit').value).toBe('');
    expect(aiSave().disabled).toBe(true);
    expect(aiCard().textContent).toContain('This month so far: about $3.35');
    expect(aiCard().textContent).toContain('estimate');
    expect(aiCard().textContent).toContain('75%');
  });

  it('saves whole dollars; out of range or not whole turns Save off', async () => {
    for (const bad of ['0', '10001', '40.5']) {
      type(field('Monthly AI limit'), bad);
      expect(aiSave().disabled).toBe(true);
      expect(aiCard().textContent).toContain('Blank, or a whole number from 1 to 10,000.');
    }
    type(field('Monthly AI limit'), '40');
    expect(aiSave().disabled).toBe(false);
    act(() => aiSave().click());
    await flush();
    expect(posts()).toEqual([{ aiMonthlyLimitUsd: 40 }]);
    expect(aiCard().textContent).toContain('Saved.');
    expect(field('Monthly AI limit').value).toBe('40');
  });

  it('clearing it saves null (warnings off)', async () => {
    type(field('Monthly AI limit'), '40');
    act(() => aiSave().click());
    await flush();
    type(field('Monthly AI limit'), '');
    expect(aiSave().disabled).toBe(false);
    act(() => aiSave().click());
    await flush();
    expect(posts()).toEqual([{ aiMonthlyLimitUsd: 40 }, { aiMonthlyLimitUsd: null }]);
  });

  it('the two AI alerts are listed with their default sounds', () => {
    const sel = (k: string) => host.querySelector(`#sound-${k}`) as HTMLSelectElement;
    expect([sel('ai_limit').value, sel('ai_spend').value]).toEqual(['siren', 'climb']);
    expect(host.textContent).toContain('AI limit reached');
    expect(host.textContent).toContain('AI spend warning');
  });
});
