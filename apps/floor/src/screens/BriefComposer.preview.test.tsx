import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { BriefDraft, DraftMockup, OwnerOrder } from '../api.ts';

// Preview PDF and the mockup card after a send (the brief is paramount, owner 2026-12-18).
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { BriefComposer, PREVIEW_WHY } = await import('./BriefComposer.tsx');
const { OwnerError } = await import('../api.ts');
const { orderView } = await import('./fixtures.ts');

const BRIEF = '# Plants\n\nA plant tracker.';
const PDF_B64 = btoa('%PDF-1.7\n%preview');
const READY: DraftMockup = { status: 'ready', shots: ['/s/shot-1.png'], pdfUrl: '/s/brief.pdf', screens: ['Today'] };
const draft = (mockup: DraftMockup | null, over: Partial<BriefDraft> = {}): BriefDraft => ({
  id: 7, n: 1, status: 'ready', fit: 'fits', fitNote: null, title: 'Plants', brief: BRIEF, buildPlan: 'plan', ownerNote: null,
  createdAt: '2026-12-10T10:00:00Z', estimateHours: 6, suggestions: [], mockup, ...over,
});
const view = (drafts: BriefDraft[]) => orderView({ stage: 'submitted', paymentState: 'held', briefVersion: 0, plan: 'basic' },
  { buildPlan: null, drafts, path2: null });
const SENT = { version: 1, markdown: BRIEF, pdfUrl: null, counted: false, createdAt: '2026-12-11T10:00:00Z' };
/** After the first brief went from draft 7: the box still follows it (as the composer leaves it). */
const afterSend = (mockup: DraftMockup | null) => {
  localStorage.setItem('nw-floor-brief-o1', BRIEF);
  localStorage.setItem('nw-floor-brief-from-o1', JSON.stringify({ from: 7, seen: 7 }));
  return orderView({ stage: 'brief', paymentState: 'held', briefVersion: 1, plan: 'basic' },
    { buildPlan: 'plan', drafts: [draft(mockup)], path2: null, briefs: [SENT] });
};

let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const render = (v: OwnerOrder) => act(() => root.render(<BriefComposer view={v} onSent={() => {}} onStale={() => {}} onChanged={() => {}} />));
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement | undefined;
const link = (name: string) => [...host.querySelectorAll('a')].find((a) => a.textContent === name) as HTMLAnchorElement | undefined;
const box = () => [...host.querySelectorAll('textarea')][0] as HTMLTextAreaElement;
const type = (el: HTMLTextAreaElement, value: string) => {
  act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
};
const said = () => host.querySelector('.fl-previewpdf p')?.textContent ?? null;
const bodyOf = (i = 0) => JSON.parse((fetchMock.mock.calls[i]![1] as { body: string }).body);

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue({ pdfBase64: PDF_B64, designed: true });
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('BriefComposer: Preview PDF', () => {
  it('asks owner-brief for a preview with the body Send would send, and says designed with an Open link', async () => {
    render(view([draft(READY)]));
    act(() => button('Preview PDF')!.click());
    expect(button('Making the preview…')).toBeDefined();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe('owner-brief');
    expect(bodyOf()).toEqual({ orderId: 'o1', expectedVersion: 0, markdown: BRIEF, draftId: 7, buildPlan: 'plan', preview: true });
    expect(said()).toBe('Preview: designed ✓');
    const open = link('Open preview PDF')!;
    expect(open.href).toMatch(/^blob:/);
    expect(open.target).toBe('_blank');
    const pdf = await (await fetch(open.href)).text();
    expect(pdf.startsWith('%PDF-')).toBe(true);
    expect(link('Save it')!.getAttribute('download')).toBe('NinthWindow-brief-1001-preview.pdf');
    expect(button('Send brief')).toBeDefined();
  });

  it('plain: "Preview: PLAIN PDF" and why, in plain words', async () => {
    fetchMock.mockResolvedValue({ pdfBase64: PDF_B64, designed: false, plainWhy: 'edited' });
    render(view([draft(READY)]));
    act(() => button('Preview PDF')!.click());
    await flush();
    expect(said()).toBe(`Preview: PLAIN PDF, because ${PREVIEW_WHY.edited}`);
    fetchMock.mockResolvedValue({ pdfBase64: PDF_B64, designed: false, plainWhy: 'mockup_running' });
    act(() => button('Preview PDF')!.click());
    await flush();
    expect(said()).toBe("Preview: PLAIN PDF, because the pictures aren't ready yet");
  });

  it('an error is said in the same words as the send', async () => {
    fetchMock.mockRejectedValue(new OwnerError(400, 'past_line'));
    render(view([draft(READY)]));
    act(() => button('Preview PDF')!.click());
    await flush();
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/^Past our line/);
    expect(link('Open preview PDF')).toBeUndefined();
  });

  it('editing the text hides the preview: it is no longer what goes out', async () => {
    render(view([draft(READY)]));
    act(() => button('Preview PDF')!.click());
    await flush();
    expect(link('Open preview PDF')).toBeDefined();
    type(box(), `${BRIEF} More.`);
    expect(link('Open preview PDF')).toBeUndefined();
    type(box(), BRIEF);
    expect(link('Open preview PDF')).toBeDefined();
  });

  it('on the same terms as Send: none with an empty box or on the Upload PDF tab', () => {
    render(view([]));
    expect(button('Preview PDF')).toBeUndefined();
    type(box(), '# Mine');
    expect(button('Preview PDF')).toBeDefined();
    act(() => button('Upload PDF')!.click());
    expect(button('Preview PDF')).toBeUndefined();
  });

  it('after a send: previews the update (no draftId needed in the box, it is kept) at the current version', async () => {
    render(afterSend(READY));
    act(() => button('Preview PDF')!.click());
    await flush();
    expect(bodyOf()).toMatchObject({ expectedVersion: 1, markdown: BRIEF, draftId: 7, preview: true });
  });
});

describe('BriefComposer: the mockup card after a send', () => {
  it('stays: the pictures and Open designed PDF', () => {
    render(afterSend(READY));
    expect(host.textContent).toContain('Mockup ready');
    expect(link('Open designed PDF')!.getAttribute('href')).toBe('/s/brief.pdf');
  });

  it('a failed mockup has no Try again once the brief is sent (owner-order would refuse it)', () => {
    render(afterSend({ status: 'failed', shots: [], pdfUrl: null, screens: [] }));
    expect(host.textContent).toContain('Mockup failed');
    expect(button('Try the mockup again')).toBeUndefined();
    act(() => root.unmount());
    root = createRoot(host);
    localStorage.clear();
    render(view([draft({ status: 'failed', shots: [], pdfUrl: null, screens: [] })]));
    expect(button('Try the mockup again')).toBeDefined();
  });

  it('an order on an old plan shows none', () => {
    const v = afterSend(READY);
    render({ ...v, order: { ...v.order, plan: 'two_weeks' } });
    expect(host.textContent).not.toContain('Mockup');
  });
});
