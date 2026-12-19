import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { OwnerOrder } from '../api.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { Order } = await import('./Order.tsx');

const view = (o: Partial<OwnerOrder['order']> = {}): OwnerOrder => ({
  order: {
    id: 'o1', number: 1001, firstName: 'Ann', plan: 'two_weeks', stage: 'submitted', paymentState: 'held', feeCents: 1500, holdCents: 8400,
    holdExpiresAt: null, createdAt: '2026-12-06T10:00:00Z', dueAt: null, briefVersion: 0, briefChanges: 0, secondChanceUntil: null, ...o,
  },
  summary: [], refLinks: [], photos: [], briefs: [], timeline: [], build: null, buildPlan: null, previewUrl: null, appSlug: null,
  buildDueAt: null, approvedAt: null, autoBuildHours: null,
});

let host: HTMLDivElement;
let root: Root;
let scrollTo: ReturnType<typeof vi.fn>;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const matchMedia = (reduced: boolean) => vi.fn(() => ({ matches: reduced, addEventListener() {}, removeEventListener() {} }));

beforeEach(() => {
  fetchMock.mockReset();
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  scrollTo = vi.fn();
  Object.assign(window, { scrollTo, matchMedia: matchMedia(false) });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** Opens the order, types a brief and presses Send brief. */
async function sendBrief(answer: 'ok' | Error) {
  let sent = false;
  fetchMock.mockImplementation(async (path: string) => {
    if (path === 'owner-order') return view(sent ? { stage: 'brief', briefVersion: 1 } : {});
    if (answer instanceof Error) throw answer;
    sent = true;
    return { outcome: 'sent', version: 1, changes: 0, emailed: true, texted: false };
  });
  act(() => root.render(<Order id="o1" />));
  await flush();
  const box = host.querySelector('textarea') as HTMLTextAreaElement;
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => { set.call(box, '# Water\n\nCount glasses.'); box.dispatchEvent(new Event('input', { bubbles: true })); });
  const send = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Send brief')!;
  act(() => send.click());
  await flush();
}

describe('Order: back to the order after Send brief', () => {
  it('scrolls to the top (smoothly), focuses the order heading, keeps the Sent message, and reloads', async () => {
    await sendBrief('ok');
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    expect(document.activeElement).toBe(host.querySelector('h1'));
    expect(host.querySelector('[role=status]')?.textContent).toBe('Sent. Emailed ✓ · Texted —');
    expect(fetchMock.mock.calls.filter((c) => c[0] === 'owner-order')).toHaveLength(2);
    expect(host.textContent).toContain('Brief');
  });

  it('jumps without animation under reduced motion', async () => {
    window.matchMedia = matchMedia(true) as never;
    await sendBrief('ok');
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });
  });

  it('does not scroll when the send fails', async () => {
    const { OwnerError } = await import('../api.ts');
    await sendBrief(new OwnerError(400, 'bad_request'));
    expect(scrollTo).not.toHaveBeenCalled();
  });
});

// ---------- plan 3a-3 Task 9: drafts in the brief box ----------

const { pickDraft } = await import('./BriefComposer.tsx');
const { OwnerError: OE } = await import('../api.ts');
type Draft = NonNullable<OwnerOrder['drafts']>[number];
const draft = (over: Partial<Draft> = {}): Draft => ({
  id: 7, n: 1, status: 'ready', fit: 'fits', fitNote: null, title: 'Plant Shelf', brief: '### Plant Shelf\n\nA calm shelf.',
  buildPlan: 'Screens (3): Today, Shelf, Plant', ownerNote: null, createdAt: '2026-12-12T02:52:00Z', ...over,
});
const withDrafts = (drafts: Draft[], x: Partial<OwnerOrder> = {}, o: Partial<OwnerOrder['order']> = {}): OwnerOrder => ({ ...view(o), drafts, ...x });
const setValue = (el: HTMLTextAreaElement | HTMLInputElement, value: string) => act(() => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name);
const box = (label: RegExp) => {
  const l = [...host.querySelectorAll('label')].find((x) => label.test(x.textContent ?? ''))!;
  return host.querySelector(`#${CSS.escape(l.htmlFor)}`) as HTMLTextAreaElement;
};
const briefBox = () => box(/^Brief text/);
const planBox = () => box(/^Build plan \(only you/);
async function openWith(answer: (path: string, body: Record<string, unknown>) => unknown) {
  fetchMock.mockImplementation(async (path: string, init?: { body?: string }) => answer(path, init?.body ? JSON.parse(init.body) : {}));
  act(() => root.unmount()); // each call opens the order afresh
  root = createRoot(host);
  act(() => root.render(<Order id="o1" />));
  await flush();
}
const briefCall = () => JSON.parse(fetchMock.mock.calls.filter((c) => c[0] === 'owner-brief').at(-1)![1].body);

describe('pickDraft: which draft the box offers', () => {
  it('offers the newest ready draft, and none written before the latest brief was sent (Review Focus 4)', () => {
    const v = withDrafts([draft({ id: 9, n: 3, status: 'failed', createdAt: '2026-12-12T04:00:00Z' }), draft({ id: 8, n: 2, createdAt: '2026-12-12T03:00:00Z' }), draft()]);
    expect(pickDraft(v).offered?.id).toBe(8);
    expect(pickDraft(v).failed?.id).toBe(9);
    const sent = { ...v, briefs: [{ version: 1, markdown: 'x', pdfUrl: null, counted: false, createdAt: '2026-12-12T03:30:00Z' }] };
    expect(pickDraft(sent).offered).toBeNull();
    expect(pickDraft(sent).failed?.id).toBe(9);
    const after = { ...sent, briefs: [{ ...sent.briefs[0]!, createdAt: '2026-12-12T05:00:00Z' }] };
    expect(pickDraft(after)).toMatchObject({ offered: null, failed: null, pending: null });
  });
  it('reports a queued or running newest draft as pending', () => {
    expect(pickDraft(withDrafts([draft({ id: 8, n: 2, status: 'running' }), draft()])).pending?.id).toBe(8);
    expect(pickDraft(withDrafts([draft({ status: 'queued' })])).pending?.id).toBe(7);
  });
});

describe('BriefComposer: drafts', () => {
  it('fills the brief and the build plan from a ready draft when the phone has nothing stored', async () => {
    await openWith(() => withDrafts([draft({ n: 2, ownerNote: 'simpler, 3 screens' })]));
    expect(briefBox().value).toBe('### Plant Shelf\n\nA calm shelf.');
    expect(planBox().value).toBe('Screens (3): Today, Shelf, Plant');
    expect(host.textContent).toContain('Draft 2 · Fits');
    expect(host.textContent).toMatch(/written \d{1,2}:\d\d (am|pm) ET|written \w{3} \d+ \w{3}, \d{1,2}:\d\d (am|pm) ET/);
    expect(host.textContent).toContain('from your note “simpler, 3 screens”');
    expect(button('Use draft')).toBeUndefined();
  });

  it('shows Trimmed with the note', async () => {
    await openWith(() => withDrafts([draft({ fit: 'trimmed', fitNote: 'sharing needs a server; moved to Later' })]));
    expect(host.textContent).toContain('Trimmed: sharing needs a server; moved to Later');
  });

  it('keeps text the owner already typed and offers Use draft instead (Review Focus 2)', async () => {
    localStorage.setItem('nw-floor-brief-o1', 'My own brief');
    await openWith(() => withDrafts([draft()]));
    expect(briefBox().value).toBe('My own brief');
    expect(planBox().value).toBe('');
    expect(button('Use draft')).toBeDefined();
    act(() => button('Use draft')!.click());
    expect(briefBox().value).toBe('### Plant Shelf\n\nA calm shelf.');
    expect(planBox().value).toBe('Screens (3): Today, Shelf, Plant');
    expect(button('Use draft')).toBeUndefined();
  });

  it('sends draftId and buildPlan with the brief, even after an edit', async () => {
    let sent = false;
    await openWith((path) => {
      if (path === 'owner-order') return withDrafts([draft()], {}, sent ? { stage: 'brief', briefVersion: 1 } : {});
      sent = true;
      return { outcome: 'sent', version: 1, changes: 0, emailed: true, texted: true, planSaved: true };
    });
    await setValue(briefBox(), '### Plant Shelf\n\nA calm shelf, edited.');
    act(() => button('Send brief')!.click());
    await flush();
    expect(briefCall()).toEqual({ orderId: 'o1', expectedVersion: 0, markdown: '### Plant Shelf\n\nA calm shelf, edited.', draftId: 7, buildPlan: 'Screens (3): Today, Shelf, Plant' });
  });

  it('drops draftId once the box is emptied and refilled by hand', async () => {
    await openWith((path) => (path === 'owner-order' ? withDrafts([draft()]) : { outcome: 'sent', version: 1, changes: 0, emailed: true, texted: true }));
    await setValue(briefBox(), '');
    await setValue(briefBox(), 'Mine');
    act(() => button('Send brief')!.click());
    // the box holds the owner's own text, not the newest draft: Send asks first (2026-12-19)
    expect(host.textContent).toContain('The box holds your own text, not the newest draft (1). Send it anyway?');
    act(() => button('Send anyway')!.click());
    await flush();
    expect(briefCall().draftId).toBeUndefined();
  });

  it('tells the owner when the plan was not saved', async () => {
    await openWith((path) => (path === 'owner-order' ? withDrafts([draft()]) : { outcome: 'sent', version: 1, changes: 0, emailed: true, texted: true, planSaved: false }));
    act(() => button('Send brief')!.click());
    await flush();
    expect(host.textContent).toContain("The build plan wasn't saved");
  });

  it('keeps the plan text in the box when the server did not save it', async () => {
    await openWith((path) => (path === 'owner-order' ? withDrafts([draft()]) : { outcome: 'sent', version: 1, changes: 0, emailed: true, texted: true, planSaved: false }));
    act(() => button('Send brief')!.click());
    await flush();
    expect(host.textContent).toContain("It's still in the box");
    expect(host.textContent).not.toContain('Build section');
    expect(localStorage.getItem('nw-floor-plan-o1')).toBe('Screens (3): Today, Shelf, Plant');
  });

  it('a saved plan is not replaced by a landing draft; Use draft offers it', async () => {
    await openWith(() => withDrafts([draft()], { buildPlan: 'My saved plan' }));
    expect(planBox().value).toBe('My saved plan');
    expect(briefBox().value).toBe('');
    expect(button('Use draft')).toBeDefined();
    act(() => button('Use draft')!.click());
    expect(planBox().value).toBe('Screens (3): Today, Shelf, Plant');
  });

  it('a no_preview answer asks "Send without the preview?" and Send anyway resends with withoutPreview', async () => {
    let tries = 0;
    await openWith((path) => {
      if (path === 'owner-order') return withDrafts([draft()], { addPreview: true, sketches: [], sketchUrl: null });
      if (++tries === 1) throw new OE(409, 'no_preview');
      return { outcome: 'sent', version: 1, changes: 0, emailed: true, texted: true };
    });
    act(() => button('Send brief')!.click());
    await flush();
    const group = host.querySelector('[role=group]')!;
    expect(group.querySelector('p')!.textContent).toBe('Send without the preview?');
    act(() => button('Send anyway')!.click());
    await flush();
    expect(briefCall()).toMatchObject({ withoutPreview: true, draftId: 7 });
    expect(host.textContent).toContain('Sent.');
  });

  it('Redraft… posts the note and shows Redrafting… until the new draft is ready', async () => {
    let drafts = [draft()];
    await openWith((path, body) => {
      if (path === 'owner-order' && body.action === 'redraft') {
        drafts = [draft({ id: 8, n: 2, status: 'queued', ownerNote: 'simpler', createdAt: '2026-12-12T03:00:00Z' }), ...drafts];
        return { draftId: 8 };
      }
      return withDrafts(drafts);
    });
    act(() => button('Redraft…')!.click());
    const note = box(/^What should change/);
    expect(note.maxLength).toBe(500);
    await setValue(note, '  simpler  ');
    act(() => button('Redraft')!.click());
    await flush();
    expect(fetchMock.mock.calls.find((c) => c[0] === 'owner-order' && JSON.parse(c[1].body).action === 'redraft')![1].body)
      .toBe(JSON.stringify({ orderId: 'o1', action: 'redraft', note: 'simpler' }));
    expect(host.textContent).toContain('Redrafting…');
    expect(button('Redraft…')).toBeUndefined();
    // the new draft lands; the box still held draft 1 unedited, so it refreshes
    drafts = [draft({ id: 8, n: 2, ownerNote: 'simpler', brief: 'Simpler brief', buildPlan: 'Simpler plan', createdAt: '2026-12-12T03:00:00Z' }), draft()];
    const { Order: O } = await import('./Order.tsx');
    act(() => root.render(<O id="o1" key="again" />));
    await flush();
    expect(host.textContent).not.toContain('Redrafting…');
    expect(briefBox().value).toBe('Simpler brief');
    expect(host.textContent).toContain('Draft 2 · Fits');
  });

  it('Redraft answers limit, busy and note in plain words', async () => {
    for (const [code, words] of [['limit', 'All 5 drafts are used'], ['busy', 'A draft is being written'], ['note', 'Write what should change']] as const) {
      fetchMock.mockReset();
      await openWith((path, body) => {
        if (body.action === 'redraft') throw new OE(code === 'note' ? 400 : 409, code);
        return withDrafts([draft()]);
      });
      act(() => button('Redraft…')!.click());
      await setValue(box(/^What should change/), 'x');
      act(() => button('Redraft')!.click());
      await flush();
      expect(host.querySelector('[role=alert]')?.textContent).toContain(words);
    }
  });

  it('offers no Redraft… at 5 drafts, nor with no ready draft; a failed draft says so with Copy for Claude', async () => {
    await openWith(() => withDrafts([5, 4, 3, 2, 1].map((n) => draft({ id: n, n }))));
    expect(button('Redraft…')).toBeUndefined();
    await openWith(() => withDrafts([draft({ status: 'failed', brief: null, buildPlan: null })]));
    expect(host.textContent).toContain('Draft failed: write it in the Claude app');
    expect(button('Redraft…')).toBeUndefined();
    expect(host.querySelector('.fl-brief')!.textContent).toContain('Copy for Claude');
  });
});
