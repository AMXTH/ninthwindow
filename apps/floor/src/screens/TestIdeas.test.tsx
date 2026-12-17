import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { TestIdeasCard, SAMPLES } = await import('./TestIdeas.tsx');

let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const buttons = () => [...host.querySelectorAll('button')];

beforeEach(() => {
  fetchMock.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<TestIdeasCard />));
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('Test ideas', () => {
  it('lists the three ideas the server knows (SAMPLE_IDEAS ids)', () => {
    expect(SAMPLES.map((x) => x.id)).toEqual(['plants', 'chores', 'workout']);
    expect(buttons().map((b) => b.textContent)).toEqual(SAMPLES.map((x) => `${x.label} (${x.note})`));
  });

  it('a tap asks owner-order for that idea and shows the link to open', async () => {
    fetchMock.mockResolvedValueOnce({ link: 'https://ninthwindow.app/#resume-xyz', expiresAt: '2026-12-24T00:00:00Z' });
    act(() => buttons()[1]!.click());
    await flush();
    expect(JSON.parse((fetchMock.mock.calls[0]![1] as { body: string }).body)).toEqual({ sample: 'chores' });
    const a = [...host.querySelectorAll('a')].find((x) => x.textContent === 'Open the questionnaire')!;
    expect(a.getAttribute('href')).toBe('https://ninthwindow.app/#resume-xyz');
  });

  it('a failure shows the words and no link', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    act(() => buttons()[0]!.click());
    await flush();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(host.querySelector('a')).toBeNull();
  });
});
