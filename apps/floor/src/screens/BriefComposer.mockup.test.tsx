import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { BriefDraft, DraftMockup, OwnerOrder } from '../api.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { BriefComposer, sameText } = await import('./BriefComposer.tsx');
const { OwnerError } = await import('../api.ts');
const { orderView } = await import('./fixtures.ts');

const BRIEF = '# Plants\n\nA plant tracker.';
const SHOTS = ['/test-signed/o1/d7-b3/shot-1.png?token=a',
  '/test-signed/o1/d7-b3/shot-2.png?token=b'];
const PDF = '/test-signed/o1/d7-b3/brief.pdf?token=c';
const READY: DraftMockup = { status: 'ready', shots: SHOTS, pdfUrl: PDF, screens: ['Today', 'Plants'] };
const draft = (mockup: DraftMockup | null, over: Partial<BriefDraft> = {}): BriefDraft => ({
  id: 7, n: 1, status: 'ready', fit: 'fits', fitNote: null, title: 'Plants', brief: BRIEF, buildPlan: 'plan', ownerNote: null,
  createdAt: '2026-12-10T10:00:00Z', estimateHours: 6, suggestions: [], mockup, ...over,
});
const view = (drafts: BriefDraft[], plan = 'basic') => orderView({ stage: 'submitted', paymentState: 'held', briefVersion: 0, plan },
  { buildPlan: null, drafts, path2: null });
const DESIGNED = 'Goes out as: Designed brief ✓';
const WORDS = "you changed the brief's words (the designed pages would show the old ones)";
const plain = (why: string) => `Goes out as: PLAIN PDF, because ${why}`;
const goesOut = () => host.querySelector('.fl-goesout')?.textContent ?? null;

let host: HTMLDivElement;
let root: Root;
let changed: ReturnType<typeof vi.fn>;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const render = (v: OwnerOrder) => act(() => root.render(<BriefComposer view={v} onSent={() => {}} onStale={() => {}} onChanged={changed} />));
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement | undefined;
const link = (name: string) => [...host.querySelectorAll('a')].find((a) => a.textContent === name) as HTMLAnchorElement | undefined;
const box = () => [...host.querySelectorAll('textarea')][0] as HTMLTextAreaElement;
const type = (el: HTMLTextAreaElement, value: string) => {
  act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
};

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue({ buildId: 3, draftId: 7 });
  changed = vi.fn();
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('BriefComposer: the mockup', () => {
  it('no mockup yet: nothing about it', () => {
    render(view([draft(null)]));
    expect(host.textContent).not.toMatch(/Mockup|mockup/);
  });

  it('running: "Making the mockup…"', () => {
    render(view([draft({ status: 'running', shots: [], pdfUrl: null, screens: ['Today'] })]));
    expect(host.textContent).toContain('Making the mockup…');
    expect(button('Try the mockup again')).toBeUndefined();
    expect(link('Open designed PDF')).toBeUndefined();
    expect(button('Stop the mockup')).toBeDefined();
  });

  it('running: Stop the mockup asks owner-build to stop, then reloads', async () => {
    fetchMock.mockResolvedValue({ stage: 'submitted', cancelled: true });
    render(view([draft({ status: 'running', shots: [], pdfUrl: null, screens: ['Today'] })]));
    act(() => button('Stop the mockup')!.click());
    await flush();
    expect(fetchMock).toHaveBeenCalledWith('owner-build', { body: JSON.stringify({ orderId: 'o1', action: 'stop' }) });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('Stop the mockup when it already finished: the words, and a reload', async () => {
    fetchMock.mockRejectedValue(new OwnerError(409, 'not_building'));
    render(view([draft({ status: 'running', shots: [], pdfUrl: null, screens: ['Today'] })]));
    act(() => button('Stop the mockup')!.click());
    await flush();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('The mockup had already finished.');
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('not a $39 order: no mockup block and no edited-text note', () => {
    for (const m of [READY, { status: 'running', shots: [], pdfUrl: null, screens: [] } as DraftMockup]) {
      localStorage.clear();
      render(view([draft(m)], 'two_weeks'));
      type(box(), `${BRIEF} More.`);
      expect(host.textContent).not.toMatch(/Mockup|mockup/);
      expect(host.querySelector('.fl-mockup')).toBeNull();
    }
  });

  it('Try the mockup again on an order that is not $39: the words', async () => {
    fetchMock.mockRejectedValue(new OwnerError(409, 'wrong_plan'));
    render(view([draft({ status: 'failed', shots: [], pdfUrl: null, screens: [] })]));
    act(() => button('Try the mockup again')!.click());
    await flush();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Mockups are only made for $39 orders.');
  });

  it('ready: "Mockup ready", phone thumbnails (lazy, alt from the screens, each opening the full picture), Open designed PDF', () => {
    render(view([draft(READY)]));
    expect(host.textContent).toContain('Mockup ready');
    const imgs = [...host.querySelectorAll<HTMLImageElement>('.fl-mockup__shots img')];
    expect(imgs.map((i) => [i.getAttribute('src'), i.alt, i.getAttribute('loading')])).toEqual([[SHOTS[0], 'Today', 'lazy'], [SHOTS[1], 'Plants', 'lazy']]);
    const anchors = imgs.map((i) => i.closest('a')!);
    expect(anchors.map((a) => [a.getAttribute('href'), a.target, a.rel])).toEqual(SHOTS.map((u) => [u, '_blank', 'noopener noreferrer']));
    const pdf = link('Open designed PDF')!;
    expect([pdf.getAttribute('href'), pdf.target]).toEqual([PDF, '_blank']);
    expect(goesOut()).toBe(DESIGNED);
  });

  it('ready with the full version\'s 2 pictures: a labelled second row, named from fullScreens', () => {
    render(view([draft({ ...READY, fullShots: ['/f1.png?t=1', '/f2.png?t=2'], fullScreens: ['Sign in', 'Shared list'] })]));
    expect(host.textContent).toContain('Full version preview');
    const row = host.querySelector('[aria-label="Full version screens"]')!;
    expect([...row.querySelectorAll('img')].map((i) => i.getAttribute('alt'))).toEqual(['Sign in', 'Shared list']);
    expect(host.querySelectorAll('[aria-label="Mockup screens"] img').length).toBe(2);
  });

  it('ready without full pictures: no second row', () => {
    render(view([draft(READY)]));
    expect(host.textContent).not.toContain('Full version preview');
  });

  it('ready with fewer screen names than shots: a plain alt for the rest', () => {
    render(view([draft({ ...READY, screens: ['Today'] })]));
    expect([...host.querySelectorAll<HTMLImageElement>('.fl-mockup__shots img')].map((i) => i.alt)).toEqual(['Today', 'Screen 2']);
  });

  it('failed: "Mockup failed" and Try the mockup again asks owner-order for the newest draft, then reloads', async () => {
    render(view([draft({ status: 'failed', shots: [], pdfUrl: null, screens: [] })]));
    expect(host.textContent).toContain('Mockup failed');
    act(() => button('Try the mockup again')!.click());
    await flush();
    expect(fetchMock).toHaveBeenCalledWith('owner-order', { body: JSON.stringify({ orderId: 'o1', action: 'mockup' }) });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('Try the mockup again refused: the reason in words', async () => {
    fetchMock.mockRejectedValue(new OwnerError(409, 'limit'));
    render(view([draft({ status: 'failed', shots: [], pdfUrl: null, screens: [] })]));
    act(() => button('Try the mockup again')!.click());
    await flush();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('All 8 mockups for this order are used.');
    expect(changed).not.toHaveBeenCalled();
  });

  it('no Try the mockup again while a Redraft is being written (it brings its own mockup)', () => {
    const queued = draft(null, { id: 8, n: 2, status: 'queued', brief: null, buildPlan: null, createdAt: '2026-12-10T11:00:00Z' });
    render(view([queued, draft({ status: 'failed', shots: [], pdfUrl: null, screens: [] })]));
    expect(host.textContent).toContain('Mockup failed');
    expect(button('Try the mockup again')).toBeUndefined();
  });

  it('"Goes out as:" says Designed brief ✓ for the draft\'s own text, PLAIN PDF once the words differ (as the server compares)', () => {
    render(view([draft(READY)]));
    expect(box().value).toBe(BRIEF);
    expect(goesOut()).toBe(DESIGNED);
    expect(host.querySelector('.fl-goesout')!.className).toContain('fl-ok');
    type(box(), `  ${BRIEF.replace(/\n/g, '\r\n')}\n\n`); // line endings and the ends: the same text to the server
    expect(goesOut()).toBe(DESIGNED);
    type(box(), `${BRIEF} More.`);
    expect(goesOut()).toBe(plain(WORDS));
    expect(host.querySelector('.fl-goesout')!.className).toContain('nw-error');
    type(box(), BRIEF);
    expect(goesOut()).toBe(DESIGNED);
  });

  it('"Goes out as:" PLAIN PDF while the pictures are not ready, and nothing without a mockup or on another plan', () => {
    for (const status of ['running', 'failed'] as const) {
      localStorage.clear();
      render(view([draft({ status, shots: [], pdfUrl: null, screens: [] })]));
      expect(goesOut()).toBe(plain("the pictures aren't ready yet"));
    }
    localStorage.clear();
    render(view([draft(null)]));
    expect(goesOut()).toBeNull();
    localStorage.clear();
    render(view([draft(READY)], 'two_weeks'));
    expect(goesOut()).toBeNull();
  });

  it('"Goes out as:" PLAIN PDF when the hold is not active', () => {
    render(orderView({ stage: 'submitted', paymentState: 'hold_failed', briefVersion: 0, plan: 'basic' }, { buildPlan: null, drafts: [draft(READY)], path2: null }));
    expect(goesOut()).toBe(plain("the card hold isn't active"));
  });

  it('"Goes out as:" PLAIN PDF for an uploaded PDF', () => {
    render(view([draft(READY)]));
    act(() => button('Upload PDF')!.click());
    expect(goesOut()).toBeNull(); // nothing chosen yet: nothing to send
    const input = host.querySelector('input[type=file]') as HTMLInputElement;
    const dt = new DataTransfer();
    dt.items.add(new File(['%PDF-1.4'], 'brief.pdf', { type: 'application/pdf' }));
    act(() => { input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(goesOut()).toBe(plain('this is an uploaded PDF'));
  });

  it('the owner\'s own text in the box (not from the draft): PLAIN PDF, the words changed', () => {
    localStorage.setItem('nw-floor-brief-o1', '# Mine');
    render(view([draft(READY)]));
    expect(host.textContent).toContain('Use draft');
    expect(goesOut()).toBe(plain(WORDS));
  });
});

describe('BriefComposer: Send asks before a plain PDF when the pictures are ready', () => {
  const ASK = 'This brief will go as the plain PDF, without the pictures. Send it plain?';

  it('edited words: Send asks with the reason; Cancel sends nothing; Send plain now sends', async () => {
    render(view([draft(READY)]));
    type(box(), `${BRIEF} More.`);
    act(() => button('Send brief')!.click());
    expect(host.textContent).toContain(ASK);
    expect(host.textContent).toContain(`It goes plain because ${WORDS}.`);
    act(() => button('Cancel')!.click());
    expect(host.textContent).not.toContain(ASK);
    expect(fetchMock).not.toHaveBeenCalled();
    act(() => button('Send brief')!.click());
    act(() => button('Send plain now')!.click());
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchMock.mock.calls[0]![1] as { body: string }).body);
    expect(body).toMatchObject({ markdown: `${BRIEF} More.`, draftId: 7 });
    expect(body.plainOk).toBeUndefined();
  });

  it('designed: no question', async () => {
    render(view([draft(READY)]));
    act(() => button('Send brief')!.click());
    await flush();
    expect(host.textContent).not.toContain(ASK);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('past the 3 changes: the limit question, then the plain one, then it sends with force', async () => {
    localStorage.setItem('nw-floor-brief-o1', `${BRIEF} More.`);
    localStorage.setItem('nw-floor-brief-from-o1', JSON.stringify({ from: 7, seen: 7 }));
    const sent = { version: 4, markdown: BRIEF, pdfUrl: null, counted: true, createdAt: '2026-12-11T10:00:00Z' };
    render(orderView({ stage: 'brief', paymentState: 'held', briefVersion: 4, briefChanges: 3, plan: 'basic' },
      { buildPlan: null, drafts: [draft(READY)], path2: null, briefs: [sent] }));
    act(() => button('Send updated brief (beyond the 3 changes)')!.click());
    expect(host.textContent).toContain('beyond the 3 changes');
    act(() => button('Send anyway')!.click());
    expect(host.textContent).toContain(ASK);
    expect(fetchMock).not.toHaveBeenCalled();
    act(() => button('Send plain now')!.click());
    await flush();
    expect(JSON.parse((fetchMock.mock.calls[0]![1] as { body: string }).body)).toMatchObject({ force: true, draftId: 7 });
  });
});

describe('BriefComposer: after a send (the brief is paramount, 2026-12-18)', () => {
  it('keeps the sent text and its draft, so the update carries the draftId and still goes designed', async () => {
    fetchMock.mockResolvedValue({ outcome: 'sent', version: 1, changes: 0, emailed: true, texted: true, planSaved: true });
    render(view([draft(READY)]));
    act(() => button('Send brief')!.click());
    await flush();
    expect(box().value).toBe(BRIEF);
    expect(localStorage.getItem('nw-floor-brief-o1')).toBe(BRIEF);
    expect(JSON.parse(localStorage.getItem('nw-floor-brief-from-o1')!)).toMatchObject({ from: 7 });
    // the order reloads at version 1: the draft is no longer offered, the box still follows it
    const sent = { version: 1, markdown: BRIEF, pdfUrl: null, counted: false, createdAt: '2026-12-11T10:00:00Z' };
    const after = orderView({ stage: 'brief', paymentState: 'held', briefVersion: 1, plan: 'basic' },
      { buildPlan: 'plan', drafts: [draft(READY)], path2: null, briefs: [sent] });
    act(() => root.unmount());
    root = createRoot(host);
    render(after);
    expect(box().value).toBe(BRIEF);
    expect(goesOut()).toBe(DESIGNED);
    fetchMock.mockClear();
    act(() => button('Send updated brief (uses 1 of 3)')!.click());
    await flush();
    expect(JSON.parse((fetchMock.mock.calls[0]![1] as { body: string }).body)).toMatchObject({ expectedVersion: 1, markdown: BRIEF, draftId: 7 });
  });

  it('a newer draft after the send is offered with Use draft, as before', () => {
    localStorage.setItem('nw-floor-brief-o1', BRIEF);
    localStorage.setItem('nw-floor-brief-from-o1', JSON.stringify({ from: 7, seen: 7 }));
    const sent = { version: 1, markdown: BRIEF, pdfUrl: null, counted: false, createdAt: '2026-12-11T10:00:00Z' };
    const newer = draft(READY, { id: 8, n: 2, brief: '# Newer', createdAt: '2026-12-12T10:00:00Z' });
    render(orderView({ stage: 'brief', paymentState: 'held', briefVersion: 1, plan: 'basic' },
      { buildPlan: 'plan', drafts: [newer, draft(READY)], path2: null, briefs: [sent] }));
    expect(box().value).toBe(BRIEF);
    expect(host.textContent).toContain('Draft 2');
    act(() => button('Use draft')!.click());
    expect(box().value).toBe('# Newer');
  });
});

describe('BriefComposer: sending before the mockup is ready', () => {
  const RUNNING: DraftMockup = { status: 'running', shots: [], pdfUrl: null, screens: [] };
  const ASK = "The mockup isn't ready yet. Send the plain brief?";

  it('running: Send brief asks first; Wait for it sends nothing', () => {
    render(view([draft(RUNNING)]));
    act(() => button('Send brief')!.click());
    expect(host.textContent).toContain(ASK);
    expect(host.textContent).toContain('still making the pictures');
    expect(fetchMock).not.toHaveBeenCalled();
    act(() => button('Wait for it')!.click());
    expect(host.textContent).not.toContain(ASK);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('running: Send plain now sends the brief as usual', async () => {
    render(view([draft(RUNNING)]));
    act(() => button('Send brief')!.click());
    act(() => button('Send plain now')!.click());
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchMock.mock.calls[0]![1] as { body: string }).body);
    expect(body).toMatchObject({ orderId: 'o1', draftId: 7, markdown: BRIEF });
    expect(body.force).toBeUndefined();
  });

  it('not started yet: asks too, with its own words', () => {
    render(view([draft(null)]));
    act(() => button('Send brief')!.click());
    expect(host.textContent).toContain(ASK);
    expect(host.textContent).toContain('have not been started yet');
  });

  it('no question when it would go plain anyway or is ready: ready, failed, edited words, not $39, a later send', async () => {
    const cases: Array<[BriefDraft, string, string | null]> = [
      [draft(READY), 'basic', null],
      [draft({ status: 'failed', shots: [], pdfUrl: null, screens: [] }), 'basic', null],
      [draft(RUNNING), 'basic', `${BRIEF} More.`],
      [draft(null), 'standard', null],
    ];
    for (const [d, plan, edit] of cases) {
      localStorage.clear();
      fetchMock.mockClear();
      render(view([d], plan));
      if (edit) type(box(), edit);
      act(() => button('Send brief')!.click());
      await flush();
      expect(host.textContent).not.toContain(ASK);
      expect(fetchMock).toHaveBeenCalled();
      act(() => root.unmount());
      root = createRoot(host);
    }
  });
});

describe('sameText mirrors the server', () => {
  it('ignores line endings and the ends, nothing else', () => {
    expect(sameText('a \r\nb', 'a\nb')).toBe(false); // a space inside the text stays
    expect(sameText('a\r\nb\rc  ', '\na\nb\nc')).toBe(true);
    expect(sameText('a  b', 'a b')).toBe(false);
  });
});
