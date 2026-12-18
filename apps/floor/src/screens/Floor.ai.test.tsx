import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { Floor } = await import('./Floor.tsx');

let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

it('the AI alerts (no order) show under Needs you with a Done key, red for the limit and amber for the warning', async () => {
  const now = new Date().toISOString();
  fetchMock.mockReset().mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === 'owner-floor') {
      return {
        briefsOwed: 0, nextDue: null, line: {}, keys: [],
        needsYou: [
          { id: 1, kind: 'ai_limit', orderId: null, number: null, priority: 2, createdAt: now,
            title: 'AI limit reached: Anthropic is refusing calls (credit or monthly limit). Check console Spend limits.' },
          { id: 2, kind: 'ai_spend', orderId: null, number: null, priority: 1, createdAt: now, title: 'AI spend at 75%: $30 of $40 this month' },
        ],
      };
    }
    if (path === 'owner-alerts') return { dismissed: JSON.parse(String(init?.body)).dismiss > 0 };
    return { orders: [] };
  });
  act(() => root.render(<Floor />));
  await flush();
  const items = [...host.querySelectorAll('ul[aria-label="Needs you"] > li')];
  expect(items.map((li) => li.querySelector('b')!.textContent)).toEqual([
    'AI limit reached: Anthropic is refusing calls (credit or monthly limit). Check console Spend limits.',
    'AI spend at 75%: $30 of $40 this month',
  ]);
  expect(items[0]!.querySelector('.nw-led')!.classList.contains('fl-led--red')).toBe(true);
  expect(items[1]!.querySelector('.nw-led')!.classList.contains('nw-led--amber')).toBe(true);
  expect(items.map((li) => li.querySelector('button')?.textContent)).toEqual(['Done', 'Done']);
  act(() => items[1]!.querySelector('button')!.click());
  await flush();
  const done = fetchMock.mock.calls.find((c) => c[0] === 'owner-alerts');
  expect(JSON.parse(done![1].body)).toEqual({ dismiss: 2 });
});
