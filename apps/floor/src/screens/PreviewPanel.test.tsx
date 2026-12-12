import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { OwnerError, type OwnerOrder } from '../api.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { PreviewPanel } = await import('./PreviewPanel.tsx');
const { BriefsSent, Order } = await import('./Order.tsx');
const { Floor } = await import('./Floor.tsx');
const { orderView } = await import('./fixtures.ts');

let host: HTMLDivElement;
let root: Root;
const changed = vi.fn();
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name);
const body = (i = 0) => JSON.parse(fetchMock.mock.calls[i]![1].body);
const sketch = (id: number, status: string) => ({ id, status, createdAt: '2026-12-12T03:14:00Z' });
const preview = (x: Partial<OwnerOrder> = {}) => orderView({ stage: 'submitted', briefVersion: 0 }, { addPreview: true, sketches: [], sketchUrl: null, ...x });
const render = (order: OwnerOrder, plan = 'Screens (3): Today, Shelf, Plant') =>
  act(() => root.render(<PreviewPanel order={order} plan={plan} onChanged={changed} />));

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue({ buildId: 9 });
  changed.mockReset();
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('PreviewPanel', () => {
  it('Make preview posts action sketch with the build plan text, then reloads', async () => {
    render(preview());
    expect(host.textContent).toContain('+$20 paid');
    act(() => button('Make preview')!.click());
    await flush();
    expect(fetchMock.mock.calls[0]![0]).toBe('owner-build');
    expect(body()).toEqual({ orderId: 'o1', action: 'sketch', plan: 'Screens (3): Today, Shelf, Plant' });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('with an empty build plan, Make preview waits and says "Add a build plan first"', async () => {
    render(preview(), '  ');
    expect(button('Make preview')!.disabled).toBe(true);
    expect(host.textContent).toContain('Add a build plan first');
    act(() => button('Make preview')!.click());
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('busy and limit answers show plain words', async () => {
    render(preview());
    fetchMock.mockRejectedValueOnce(new OwnerError(409, 'busy'));
    act(() => button('Make preview')!.click());
    await flush();
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('A sketch is being made already. Wait for it to finish.');
    fetchMock.mockRejectedValueOnce(new OwnerError(409, 'limit'));
    act(() => button('Make preview')!.click());
    await flush();
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('All 3 sketches are used.');
  });

  it('a ready sketch shows its state, its link, Make again… with a note, and how many more are allowed', async () => {
    render(preview({ sketches: [sketch(4, 'ok')], sketchUrl: 'https://sketch.nw-7k2q9xw4fd.pages.dev' }));
    expect(host.textContent).toContain('Sketch 1 ready');
    expect(host.textContent).toMatch(/made (Fri 11 Dec, )?10:14 pm ET/);
    const link = host.querySelector('a[href="https://sketch.nw-7k2q9xw4fd.pages.dev"]')!;
    expect(link.textContent).toBe('sketch.nw-7k2q9xw4fd.pages.dev');
    expect(host.textContent).toContain('It goes out with Send brief. 2 more sketches allowed.');
    expect(button('Make preview')).toBeUndefined();
    act(() => button('Make again…')!.click());
    const note = host.querySelector('textarea') as HTMLTextAreaElement;
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    act(() => { set.call(note, 'bigger buttons'); note.dispatchEvent(new Event('input', { bubbles: true })); });
    act(() => button('Make again')!.click());
    await flush();
    expect(body()).toEqual({ orderId: 'o1', action: 'sketch', plan: 'Screens (3): Today, Shelf, Plant', note: 'bigger buttons' });
  });

  it('while a sketch is being made: says so, and offers no key', () => {
    render(preview({ sketches: [sketch(5, 'running'), sketch(4, 'ok')], sketchUrl: 'https://sketch.nw-7k2q9xw4fd.pages.dev' }));
    expect(host.textContent).toContain('Making sketch 2…');
    expect(button('Make again…')).toBeUndefined();
    expect(button('Make preview')).toBeUndefined();
  });

  it('after 3 sketches: no Make again, and says none are left', () => {
    render(preview({ sketches: [sketch(6, 'failed'), sketch(5, 'ok'), sketch(4, 'ok')], sketchUrl: 'https://sketch.x.pages.dev' }));
    expect(host.textContent).toContain('Sketch 3 failed');
    expect(button('Make again…')).toBeUndefined();
    expect(host.textContent).toContain('All 3 sketches are used.');
  });
});

describe('Briefs sent: Use as example', () => {
  const sent = (x: Partial<OwnerOrder['briefs'][number]> = {}) => ({
    version: 1, markdown: '# Plan', pdfUrl: 'https://pdf.example.test/1', counted: false, createdAt: '2026-12-13T02:58:00Z', draftId: 7, example: false, ...x,
  });
  const drafts = [{ id: 7, n: 2, status: 'ready' as const, fit: 'fits' as const, fitNote: null, title: 'T', brief: 'b', buildPlan: 'p', ownerNote: null, createdAt: '2026-12-12T02:00:00Z' }];

  it('the switch posts action example and shows the reminder', async () => {
    fetchMock.mockResolvedValue({ briefVersion: 1, example: true });
    act(() => root.render(<BriefsSent view={orderView({ stage: 'brief' }, { briefs: [sent()], drafts })} onChanged={changed} />));
    expect(host.textContent).toContain('Version 1 · Sat 12 Dec, 9:58 pm ET');
    expect(host.textContent).toContain('from Draft 2 · the client sees this');
    expect(host.textContent).toContain('Use as example');
    expect(host.textContent).toContain('Claude reads your 3 latest examples on every new draft. Check it has no contact details.');
    const sw = host.querySelector('[role="switch"]') as HTMLButtonElement;
    expect(sw.getAttribute('aria-checked')).toBe('false');
    act(() => sw.click());
    await flush();
    expect(fetchMock.mock.calls[0]![0]).toBe('owner-order');
    expect(body()).toEqual({ orderId: 'o1', action: 'example', briefVersion: 1, on: true });
    expect(sw.getAttribute('aria-checked')).toBe('true');
  });

  it('a PDF-only brief answers pdf_only: plain words, and the switch goes back off', async () => {
    fetchMock.mockRejectedValue(new OwnerError(409, 'pdf_only'));
    act(() => root.render(<BriefsSent view={orderView({ stage: 'brief' }, { briefs: [sent({ markdown: null })] })} onChanged={changed} />));
    const sw = host.querySelector('[role="switch"]') as HTMLButtonElement;
    act(() => sw.click());
    await flush();
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("A PDF-only brief can't be an example: Claude only reads typed briefs.");
    expect(sw.getAttribute('aria-checked')).toBe('false');
  });
});

describe('Order: Make preview sends the brief box plan', () => {
  it("sends the plan kept on this phone by the brief box, else the saved plan", async () => {
    localStorage.setItem('nw-floor-plan-o1', 'Phone plan');
    fetchMock.mockImplementation(async (path: string) => (path === 'owner-order' ? preview({ buildPlan: 'Saved plan' }) : { buildId: 9 }));
    act(() => root.render(<Order id="o1" />));
    await flush();
    act(() => button('Make preview')!.click());
    await flush();
    const call = fetchMock.mock.calls.find((c) => c[0] === 'owner-build')!;
    expect(JSON.parse(call[1].body)).toMatchObject({ action: 'sketch', plan: 'Phone plan' });
  });
});

describe('Floor: Needs you rows for drafts and the preview refund', () => {
  it('shows the three titles with their dots; the refund row has Done', async () => {
    fetchMock.mockImplementation(async (path: string) => {
      if (path === 'owner-floor') {
        return {
          briefsOwed: 0, nextDue: null, line: {}, keys: [],
          needsYou: [
            { id: 1, kind: 'draft_ready', orderId: 'o1', number: 1009, title: 'Draft brief ready: #1009 · Fits', createdAt: new Date().toISOString(), priority: 0 },
            { id: 2, kind: 'draft_failed', orderId: 'o2', number: 1011, title: 'Draft failed: write it in the Claude app: #1011', createdAt: new Date().toISOString(), priority: 0 },
            { id: 3, kind: 'preview_refund', orderId: 'o3', number: 1007, title: 'Refund the $20 in Stripe: #1007', createdAt: new Date().toISOString(), priority: 0 },
          ],
        };
      }
      return { orders: [] };
    });
    act(() => root.render(<Floor />));
    await flush();
    const items = [...host.querySelectorAll('ul[aria-label="Needs you"] > li')];
    expect(items.map((li) => li.querySelector('b')!.textContent)).toEqual([
      'Draft brief ready', 'Draft failed: write it in the Claude app', 'Refund the $20 in Stripe',
    ]);
    expect(items[0]!.textContent).toContain('#1009 · Fits');
    expect(items[2]!.textContent).toContain('#1007 · brief went without the preview');
    expect(items[0]!.querySelector('.nw-led')!.classList.contains('nw-led--on')).toBe(true);
    expect(items[1]!.querySelector('.nw-led')!.classList.contains('fl-led--red')).toBe(true);
    expect(items[2]!.querySelector('.nw-led')!.classList.contains('fl-led--purple')).toBe(true);
    expect(items[2]!.querySelector('button')!.textContent).toBe('Done');
    expect(items[0]!.querySelector('button')).toBeNull();
    act(() => items[2]!.querySelector('button')!.click());
    await flush();
    const call = fetchMock.mock.calls.find((c) => c[0] === 'owner-alerts')!;
    expect(JSON.parse(call[1].body)).toEqual({ dismiss: 3 });
  });
});
