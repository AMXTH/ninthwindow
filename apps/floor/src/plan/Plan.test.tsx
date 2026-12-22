import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { OwnerError } from '../api.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { Plan } = await import('./Plan.tsx');
const { usePlan } = await import('./store.ts');
const { DRAFT_KEY } = await import('./Composer.tsx');
const { useGhToken } = await import('@nw/devtools/store.ts');

const plan = {
  asOf: '2026-12-21T12:00:00Z', faces: ['Base'], dates: [{ id: 'd', title: 'Renew token', on: '2099-03-02' }],
  windows: [
    { id: 'company', name: 'Company', stand: 'Waiting on the state', gadgets: [{ kind: 'lamps', title: 'Board', items: [{ item: 'llc', label: 'LLC' }] }], items: [{ id: 'llc', title: 'Form it', state: 'o', minutes: 10 }, { id: 'ein', title: 'Get the number', state: 'o', needs: ['llc'] }] },
    { id: 'brand', name: 'Brand', items: [{ id: 'logo', title: 'Logo', state: 'd' }] },
  ],
};
const N = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
let answer: Record<string, unknown>;
let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const show = async (view: string) => { act(() => root.render(<Plan view={view} />)); await flush(); };
const button = (name: string) => [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name) as HTMLButtonElement;
const press = async (name: string) => { act(() => button(name).click()); await flush(); };
const posts = () => fetchMock.mock.calls.flatMap((c) => ((c[1] as { body?: string }).body ? [JSON.parse((c[1] as { body: string }).body)] : []));
const type = (el: Element, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});

beforeEach(() => {
  localStorage.clear();
  useGhToken.setState({ token: '' });
  usePlan.getState().reset();
  answer = { plan, updatedAt: null, ticks: {}, notes: [], dates: [] };
  fetchMock.mockReset().mockImplementation((_p: string, init: { method?: string; body?: string }) =>
    Promise.resolve(init.method === 'GET' ? answer : init.body?.includes('"tidy"') ? { title: 'Bank fees', points: ['Ask about fees'], asks: [] } : { ok: true }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('Plan', () => {
  it('windows: the sum and a card for each window', async () => {
    await show('');
    expect(host.textContent).toContain('1 of 3');
    expect([...host.querySelectorAll('.pl-card')].map((a) => a.getAttribute('href'))).toEqual(['#plan-w-company', '#plan-w-brand']);
  });

  it('a window: a tap moves a step on at once, and it goes back when the server refuses', async () => {
    await show('w-company');
    expect(host.textContent).toContain('Waits for: Form it');
    await press('Form it: to do. Tap for in motion.');
    expect(posts()).toEqual([{ tick: { item: 'llc', state: 'p' } }]);
    fetchMock.mockRejectedValue(new OwnerError(500, 'server'));
    await press('Form it: in motion. Tap for done.');
    expect(button('Form it: in motion. Tap for done.')).toBeTruthy();
    expect(host.querySelector('[role="alert"]')).toBeTruthy();
  });

  it('next: only what is free; Done ticks it and the step behind it appears', async () => {
    await show('next');
    expect(host.textContent).not.toContain('Get the number');
    await press('Done: Form it');
    expect(host.textContent).toContain('Get the number');
  });

  it('a note is kept as said, then tidied with its words beside it', async () => {
    await show('notes');
    await press('New note');
    type(document.querySelector('[role="dialog"] textarea')!, 'um ask the bank about fees');
    await press('Keep it');
    await flush();
    const [first, tidy, second] = posts();
    expect(first.note).toMatchObject({ raw: 'um ask the bank about fees', title: null, points: [], win: null, pri: 1 });
    expect(tidy).toEqual({ tidy: { words: 'um ask the bank about fees' } });
    expect(second.note).toMatchObject({ id: first.note.id, raw: 'um ask the bank about fees', title: 'Bank fees', points: ['Ask about fees'] });
    expect(host.textContent).toContain('Ask about fees');
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  it('no signal: the sheet stays open and the words are kept on the phone', async () => {
    await show('notes');
    await press('New note');
    type(document.querySelector('[role="dialog"] textarea')!, 'do not lose this');
    fetchMock.mockRejectedValue(new OwnerError(0, 'network'));
    await press('Keep it');
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Your words are still here');
    expect(localStorage.getItem(DRAFT_KEY)).toContain('do not lose this');
  });

  it('a note shows Claude’s answer; an unknown window falls back to the plan', async () => {
    answer = { ...answer, plan: { ...plan, replies: { [N]: 'Fees are $0.' } }, notes: [{ id: N, win: 'company', pri: 1, raw: 'fees?', title: 'Fees', points: ['Ask'], asks: [], sentAt: '2026-12-21T12:00:00Z', createdAt: '2026-12-21T12:00:00Z' }] };
    await show('notes');
    expect(host.textContent).toContain('Fees are $0.');
    expect(host.textContent).toContain('Claude answered');
    await show('w-nope');
    expect(host.querySelectorAll('.pl-card')).toHaveLength(2);
  });

  it('before the first sync it asks for one; Sync without a token says where to add it', async () => {
    answer = { ...answer, plan: null };
    await show('');
    expect(host.textContent).toContain("Your plan isn't here yet");
    await press('Sync');
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('Add your GitHub token first');
    expect(posts()).toEqual([]);
  });
});
