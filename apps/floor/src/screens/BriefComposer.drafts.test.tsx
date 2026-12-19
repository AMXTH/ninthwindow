import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { BriefDraft, DraftMockup, OwnerOrder } from '../api.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { BriefComposer } = await import('./BriefComposer.tsx');
const { orderView } = await import('./fixtures.ts');

const shots = (d: number): DraftMockup => ({ status: 'ready', shots: [`/s/d${d}-1.png`, `/s/d${d}-2.png`], pdfUrl: `/s/d${d}.pdf`, screens: ['A', 'B'] });
const D1: BriefDraft = { id: 7, n: 1, status: 'ready', fit: 'fits', fitNote: null, title: 'Plants', brief: '# One\n\nFirst.', buildPlan: 'plan 1',
  ownerNote: null, createdAt: '2026-12-18T10:00:00Z', estimateHours: 6, suggestions: [], mockup: shots(1) };
const D2: BriefDraft = { ...D1, id: 8, n: 2, brief: '# Two\n\nSecond.', buildPlan: 'plan 2', ownerNote: 'warmer', createdAt: '2026-12-18T11:00:00Z', mockup: shots(2) };
const view = (drafts: BriefDraft[], over: Record<string, unknown> = {}, briefs: unknown[] = []) => {
  const v = orderView({ stage: 'submitted', paymentState: 'held', briefVersion: 0, plan: 'basic', ...over }, { buildPlan: null, drafts, path2: null });
  return { ...v, briefs } as OwnerOrder;
};

let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const render = (v: OwnerOrder) => act(() => root.render(<BriefComposer view={v} onSent={() => {}} onStale={() => {}} onChanged={() => {}} />));
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement | undefined;
const box = () => host.querySelector('textarea') as HTMLTextAreaElement;
const keep = (d: BriefDraft) => {
  localStorage.setItem('nw-floor-brief-o1', d.brief!);
  localStorage.setItem('nw-floor-plan-o1', 'my own plan');
  localStorage.setItem('nw-floor-brief-from-o1', JSON.stringify({ from: d.id, seen: d.id }));
};
const sentBody = () => JSON.parse((fetchMock.mock.calls.find((c) => c[0] === 'owner-brief')![1] as { body: string }).body);

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue({ emailed: true, texted: false, planSaved: true });
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('BriefComposer: the newest draft is never left behind', () => {
  it('a Redraft lands after the plan box was touched: the new words come in, the owner\'s plan stays', () => {
    keep(D1);
    render(view([D1, D2]));
    expect(box().value).toBe(D2.brief);
    expect([...host.querySelectorAll('textarea')][1]!.value).toBe('my own plan');
  });

  it('the box holds draft 1 while draft 2 is ready: Send asks first, and Use draft 2 sends draft 2', async () => {
    keep(D1);
    localStorage.setItem('nw-floor-brief-o1', D1.brief + ' and my words'); // the owner's own words: draft 2 waits
    render(view([D1, D2]));
    expect(box().value).toBe(D1.brief + ' and my words');
    expect(host.textContent).toContain('Pictures for draft 2');
    act(() => button('Send brief')!.click());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(host.textContent).toContain('The box holds draft 1, not the newest draft (2). Send it anyway?');
    act(() => [...host.querySelectorAll('.fl-confirm button')].find((b) => b.textContent === 'Use draft 2')!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(box().value).toBe(D2.brief);
    act(() => button('Send brief')!.click());
    await flush();
    expect(sentBody()).toMatchObject({ markdown: D2.brief, draftId: 8 });
  });

  it('Send anyway sends the box as it is', async () => {
    keep(D1);
    localStorage.setItem('nw-floor-brief-o1', D1.brief + ' and my words');
    render(view([D1, D2]));
    act(() => button('Send brief')!.click());
    act(() => button('Send anyway')!.click());
    await flush();
    // the owner's words: still asked about the plain PDF (draft 1's pictures are ready), then sent
    if (button('Send plain now')) act(() => button('Send plain now')!.click());
    await flush();
    expect(sentBody()).toMatchObject({ markdown: D1.brief + ' and my words', draftId: 7 });
  });

  it('the box holds the newest draft: no question', async () => {
    render(view([D1, D2]));
    expect(box().value).toBe(D2.brief);
    act(() => button('Send brief')!.click());
    await flush();
    expect(sentBody()).toMatchObject({ markdown: D2.brief, draftId: 8 });
  });

  it('after draft 1 was sent, All drafts still offers draft 2 with its pictures, and it goes as an update', async () => {
    keep(D1);
    render(view([D1, D2], { briefVersion: 1, briefChanges: 0, stage: 'brief' }, [{ version: 1, createdAt: '2026-12-18T12:00:00Z' }]));
    const fold = host.querySelector('.fl-alldrafts')!;
    expect(fold.textContent).toContain('All drafts (1 not in the box)');
    expect(fold.textContent).toContain('Draft 2');
    expect(fold.querySelector('img')?.getAttribute('src')).toBe('/s/d2-1.png');
    act(() => button('Use draft 2')!.click());
    expect(box().value).toBe(D2.brief);
    act(() => button('Send updated brief (uses 1 of 3)')!.click());
    await flush();
    expect(sentBody()).toMatchObject({ markdown: D2.brief, draftId: 8 });
  });
});
