import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { OwnerError, type OwnerPath2, type Path2HeadStart } from '../api.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { Path2Panel, path2Shown, path2Summary, prefilled } = await import('./Path2Panel.tsx');
const { orderView } = await import('./fixtures.ts');

const LINES = ['Claude build work: $15.00', 'Review and setup, 6 hours: $240.00', 'Margin (15%): $38.25',
  'Your $24 start, credited: −$24.00', "Total: $269.00 (half to start, half at the halfway check)"];
const job = (state: OwnerPath2['state'], over: Partial<OwnerPath2> = {}): OwnerPath2 => ({
  state, kind: 'full', items: ['Sign-in, synced across devices'], hours: 6, claudeCents: 1500, hostingCents: 0, totalCents: 26900,
  halfCents: 13500, lines: LINES, eta: '2026-12-19', firstPaidAt: null, secondPaidAt: null,
  halfway: null, appUrl: null, deliveredAt: null, stoppedAt: null, ...over,
});
const SETTINGS = { rateCents: 2500, marginPct: 5, baseCents: 15000, baseHours: 5, recBaseCents: 7500, recBaseHours: 3, paused: false, slots: 2, busy: 1 };

let host: HTMLDivElement;
let root: Root;
const changed = vi.fn();
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const render = (p: OwnerPath2, settings = SETTINGS) =>
  act(() => root.render(<Path2Panel order={orderView({ stage: 'full_build', paymentState: 'released' }, { path2: p, path2Settings: settings })} onChanged={changed} />));
const keys = () => [...host.querySelectorAll('button')].map((b) => b.textContent);
const press = async (name: string) => {
  const b = [...host.querySelectorAll('button')].find((x) => x.textContent === name) as HTMLButtonElement;
  expect(b, name).toBeTruthy();
  act(() => b.click());
  await flush();
};

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue({ state: 'awaiting_first', emailed: true });
  changed.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('Path2Panel', () => {
  it('shows the quote lines, the items, the state and the estimated finish (ET date)', () => {
    render(job('queued'));
    const text = host.textContent ?? '';
    expect(text).toContain('The full version');
    expect(text).toContain('Sign-in, synced across devices');
    for (const l of LINES) expect(text).toContain(l);
    expect(text).toContain('Queued');
    expect(text).toContain('Sat 19 Dec');
    expect(text).toContain('1 of 2 jobs in progress');
  });

  it('shows the right keys for each state', () => {
    const cases: [OwnerPath2['state'], string[]][] = [
      ['offered', ['Withdraw the offer']],
      ['queued', ['Start the build', 'Cancel the full build']],
      ['awaiting_first', ['Cancel the full build']],
      ['in_progress', ['Robot head start', 'Send the halfway check']],
      ['awaiting_second', []],
      ['finishing', ['Deliver the finished app']],
      ['complete', []],
      ['stopped', []],
      ['cancelled', []],
    ];
    for (const [state, want] of cases) {
      render(job(state));
      expect(keys(), state).toEqual(want);
    }
  });

  it('Start the build: owner-order path2_start, then the order reloads and says the client was emailed', async () => {
    render(job('queued'));
    await press('Start the build');
    expect(fetchMock).toHaveBeenCalledWith('owner-order', { body: JSON.stringify({ orderId: 'o1', action: 'path2_start' }) });
    expect(changed).toHaveBeenCalled();
    expect(host.querySelector('[role=status]')?.textContent).toBe('Started. The client was emailed the link to pay the first half.');
  });

  it('Start with every slot taken (409 full) says so in plain words', async () => {
    fetchMock.mockRejectedValue(new OwnerError(409, 'full'));
    render(job('queued'), { ...SETTINGS, busy: 2 });
    await press('Start the build');
    expect(host.querySelector('[role=alert]')?.textContent).toBe(
      'Every slot is taken (2 of 2 jobs in progress). Finish or cancel one first, or allow more jobs at once in Settings.');
  });

  it('in progress: the halfway check form (preview link, built, left) sends owner-order path2_halfway', async () => {
    fetchMock.mockResolvedValue({ state: 'awaiting_second', emailed: true });
    render(job('in_progress', { firstPaidAt: '2026-12-10T15:00:00Z' }));
    expect(host.textContent).toContain('First half paid');
    expect(keys()).not.toContain('Ready: ask for the second half');
    const field = (label: string) => {
      const l = [...host.querySelectorAll('label')].find((x) => x.textContent?.startsWith(label))!;
      expect(l, label).toBeTruthy();
      return host.querySelector(`#${CSS.escape(l.htmlFor)}`) as HTMLInputElement | HTMLTextAreaElement;
    };
    const type = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => act(() => {
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!;
      set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    type(field('Preview link'), 'https://preview.example.com/b1');
    type(field('Built so far'), 'Home screen\nLog a plant');
    type(field('Still to build'), 'Reminders');
    await press('Send the halfway check');
    expect(fetchMock).toHaveBeenCalledWith('owner-order', { body: JSON.stringify({
      orderId: 'o1', action: 'path2_halfway', previewUrl: 'https://preview.example.com/b1', done: 'Home screen\nLog a plant', left: 'Reminders',
    }) });
    expect(changed).toHaveBeenCalled();
    expect(host.querySelector('[role=status]')?.textContent).toBe('Halfway check sent. The client was emailed the preview and the link to pay the second half.');
  });

  it('the halfway check: the client stopped while it was sent: says so (no email asked them to pay)', async () => {
    fetchMock.mockResolvedValue({ state: 'stopped', emailed: false });
    render(job('in_progress'));
    await press('Send the halfway check');
    expect(host.querySelector('[role=status]')?.textContent)
      .toBe("The client stopped the build before the halfway email went, so it wasn't sent. Send them what's built so far.");
  });

  it('the halfway check: a bad field (400) says which, in plain words', async () => {
    fetchMock.mockRejectedValue(new OwnerError(400, 'preview_url'));
    render(job('in_progress'));
    await press('Send the halfway check');
    expect(host.querySelector('[role=alert]')?.textContent).toBe('The preview link must start with https:// (500 characters at most).');
    fetchMock.mockRejectedValue(new OwnerError(400, 'done'));
    await press('Send the halfway check');
    expect(host.querySelector('[role=alert]')?.textContent).toBe('Built so far: 1 to 10 lines, each 160 characters at most.');
  });

  it('awaiting the second half: the halfway check sent is shown (the preview link and the two lists)', () => {
    render(job('awaiting_second', { halfway: { previewUrl: 'https://preview.example.com/b1', done: ['Home'], left: ['Reminders'], at: '2026-12-11T15:00:00Z' } }));
    expect(host.querySelector('a[href="https://preview.example.com/b1"]')).not.toBeNull();
    const text = host.textContent ?? '';
    expect(text).toContain('Halfway check sent: waiting on the second half');
    expect(text).toContain('Home');
    expect(text).toContain('Reminders');
  });

  it('finishing: Deliver the finished app sends owner-order path2_deliver with the app link', async () => {
    fetchMock.mockResolvedValue({ state: 'complete', emailed: true });
    render(job('finishing', { secondPaidAt: '2026-12-12T15:00:00Z' }));
    expect(host.textContent).toContain('Second half paid: finish the build');
    const l = [...host.querySelectorAll('label')].find((x) => x.textContent?.startsWith('App link'))!;
    const input = host.querySelector(`#${CSS.escape(l.htmlFor)}`) as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'https://app.example.com/b1');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press('Deliver the finished app');
    expect(fetchMock).toHaveBeenCalledWith('owner-order', { body: JSON.stringify({ orderId: 'o1', action: 'path2_deliver', appUrl: 'https://app.example.com/b1' }) });
    expect(host.querySelector('[role=status]')?.textContent).toBe('Delivered. The client was emailed the link to their finished app.');
  });

  it('stopped: says the client stopped the build, where, and to send them what is built so far; no keys', () => {
    render(job('stopped', { stoppedFrom: 'awaiting_second',
      halfway: { previewUrl: 'https://preview.example.com/b1', done: ['Home'], left: ['Reminders'], at: null } }));
    expect(host.textContent).toContain("Client stopped the build at the halfway check — send them what's built so far");
    expect(keys()).toEqual([]);
    for (const [from, at] of [['in_progress', 'mid-build'], ['finishing', 'while finishing']] as const) {
      render(job('stopped', { stoppedFrom: from }));
      expect(host.textContent, from).toContain(`Client stopped the build ${at} — send them what's built so far`);
    }
    render(job('stopped'));
    expect(host.textContent).toContain("Client stopped the build — send them what's built so far");
  });


  // ---- 0043: the robot's head start ----
  const head = (over: Partial<Path2HeadStart> = {}): Path2HeadStart => ({
    id: 7, status: 'ok', startedBy: 'auto', previewUrl: 'https://b7.nw-abcdefghij.pages.dev', summary: 'Built the plant app',
    startedAt: '2026-12-18T15:00:00Z', finishedAt: '2026-12-18T15:40:00Z', count: 1,
    prefill: { previewUrl: 'https://b7.nw-abcdefghij.pages.dev', done: ['Built the plant app', 'Today screen'], left: ['Sign-in'] },
    ...over,
  });
  const field = (label: string) => {
    const l = [...host.querySelectorAll('label')].find((x) => x.textContent?.startsWith(label))!;
    return host.querySelector(`#${CSS.escape(l.htmlFor)}`) as HTMLInputElement | HTMLTextAreaElement;
  };

  it('Robot head start: owner-build head_start, then the order reloads', async () => {
    render(job('in_progress'));
    await press('Robot head start');
    expect(fetchMock).toHaveBeenCalledWith('owner-build', { body: JSON.stringify({ orderId: 'o1', action: 'head_start' }) });
    expect(changed).toHaveBeenCalled();
    expect(host.querySelector('[role=status]')?.textContent).toBe("Head start started. You'll get an alert when it's ready to review.");
  });

  it('Robot head start refused (409 limit) says so in plain words and reloads', async () => {
    fetchMock.mockRejectedValue(new OwnerError(409, 'limit'));
    render(job('in_progress'));
    await press('Robot head start');
    expect(host.querySelector('[role=alert]')?.textContent).toBe('The robot has run as often as it can for this order: build the rest by hand.');
    expect(changed).toHaveBeenCalled();
  });

  it('a running head start says so and offers no second; three in all is the most', () => {
    render(job('in_progress', { headStart: head({ status: 'running', previewUrl: null, prefill: null }) }));
    expect(host.textContent).toContain('Robot head start: building since');
    expect(host.textContent).toContain('started automatically');
    expect(keys()).toEqual(['Send the halfway check']);
    render(job('in_progress', { headStart: head({ status: 'stopped', summary: null, count: 3, prefill: null }) }));
    expect(host.textContent).toContain('Robot head start stopped');
    expect(keys()).toEqual(['Send the halfway check']);
    render(job('in_progress', { headStart: head({ status: 'failed', summary: 'tests_failed', count: 2, prefill: null }) }));
    expect(host.textContent).toContain('Robot head start failed: tests_failed');
    expect(keys()).toEqual(['Run the head start again', 'Send the halfway check']);
  });

  it('after the halfway check the owner can build again, with a note, up to six in all', async () => {
    fetchMock.mockResolvedValue({ buildId: 9 });
    render(job('awaiting_second', { headStart: head({ count: 3, prefill: null }) }));
    expect(host.textContent).toContain('The client keeps the one you sent.');
    const box = field('What to fix or finish') as HTMLTextAreaElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'Fix the dial');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press('Build again');
    expect(fetchMock).toHaveBeenCalledWith('owner-build', { body: JSON.stringify({ orderId: 'o1', action: 'head_start', note: 'Fix the dial' }) });
    render(job('finishing', { headStart: head({ count: 6, prefill: null }) }));
    expect(keys()).not.toContain('Build again');
  });

  it('a ready head start shows its preview and fills the halfway check, which still sends as the owner edits it', async () => {
    fetchMock.mockResolvedValue({ state: 'awaiting_second', emailed: true });
    render(job('in_progress', { headStart: head() }));
    expect([...host.querySelectorAll('a[href="https://b7.nw-abcdefghij.pages.dev"]')].map((x) => x.textContent))
      .toEqual(['Preview the head start', 'Preview what the client gets']);
    expect(host.textContent).toContain('Nothing goes to the client by itself.');
    expect(field('Preview link').value).toBe('https://b7.nw-abcdefghij.pages.dev');
    expect(field('Built so far').value).toBe('Built the plant app\nToday screen');
    expect(field('Still to build').value).toBe('Sign-in');
    await press('Send the halfway check');
    expect(fetchMock).toHaveBeenCalledWith('owner-order', { body: JSON.stringify({
      orderId: 'o1', action: 'path2_halfway', previewUrl: 'https://b7.nw-abcdefghij.pages.dev', done: 'Built the plant app\nToday screen',
      left: 'Sign-in',
    }) });
  });

  it("a ready head start shows the robot's report: its halfway note, what it built and what it left", () => {
    render(job('in_progress', { headStart: head({ report: { built: ['Export: WAV share'], left: ['Sign in: needs a server'], note: 'Phone part done.' } }) }));
    const r = host.querySelector('[aria-label="What the robot built"]')!;
    expect(r.textContent).toContain("Robot's halfway note: Phone part done.");
    expect(r.textContent).toContain('Built (1)Export: WAV share');
    expect(r.textContent).toContain('Not built (1)Sign in: needs a server');
    render(job('in_progress', { headStart: head({ report: null }) }));
    expect(host.querySelector('[aria-label="What the robot built"]')).toBeNull();
  });

  it('the fold summary says when the head start is building or ready', () => {
    expect(path2Summary(job('in_progress', { headStart: head({ status: 'running' }) }))).toBe('In progress: the robot is building');
    expect(path2Summary(job('in_progress', { headStart: head() }))).toBe('In progress: head start ready');
    expect(path2Summary(job('in_progress', { headStart: head({ status: 'failed' }) }))).toBe('In progress');
    expect(path2Summary(job('awaiting_second', { headStart: head() }))).toBe('Halfway check sent');
  });

  it('prefilled keeps what the owner typed and fills only empty fields from an ok head start', () => {
    const now = { preview: '', built: 'My own words', left: ' ' };
    expect(prefilled(now, head())).toEqual({ preview: 'https://b7.nw-abcdefghij.pages.dev', built: 'My own words', left: 'Sign-in' });
    expect(prefilled(now, head({ status: 'failed', prefill: null }))).toBe(now);
    expect(prefilled(now, null)).toBe(now);
  });

  it('Cancel asks first, then sends path2_cancel; Keep it closes the question', async () => {
    fetchMock.mockResolvedValue({ state: 'cancelled' });
    render(job('awaiting_first'));
    await press('Cancel the full build');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(host.textContent).toContain('The order is declined and its payment page closed. Tell the client yourself.');
    await press('Keep it');
    expect(keys()).toEqual(['Cancel the full build']);
    await press('Cancel the full build');
    await press('Yes, cancel');
    expect(fetchMock).toHaveBeenCalledWith('owner-order', { body: JSON.stringify({ orderId: 'o1', action: 'path2_cancel' }) });
    expect(changed).toHaveBeenCalled();
  });

  it('a stale offer is hidden once the client took the $39 version or said no thanks (stage past brief)', () => {
    const at = (stage: 'brief' | 'approved' | 'building' | 'declined' | 'full_build' | 'complete', p: OwnerPath2) =>
      orderView({ stage, paymentState: 'released' }, { path2: p, path2Settings: SETTINGS });
    for (const stage of ['approved', 'building', 'declined'] as const) {
      expect(path2Shown(at(stage, job('offered'))), stage).toBe(false);
      act(() => root.render(<Path2Panel order={at(stage, job('offered'))} onChanged={changed} />));
      expect(host.textContent, stage).toBe('');
    }
    expect(path2Shown(at('brief', job('offered')))).toBe(true);
    expect(path2Shown(at('full_build', job('queued')))).toBe(true);
    expect(path2Shown(at('complete', job('complete')))).toBe(true);
    // a job that was chosen or cancelled is history worth keeping in view (a full build cancelled -> declined)
    expect(path2Shown(at('declined', job('cancelled')))).toBe(true);
    expect(path2Shown(orderView({ stage: 'brief' }, { path2: null }))).toBe(false);
  });

  it('path2Summary: the state in a few words', () => {
    expect(path2Summary(job('queued'))).toBe('Queued');
    expect(path2Summary(job('awaiting_second'))).toBe('Halfway check sent');
    expect(path2Summary(job('finishing'))).toBe('Second half paid: finish it');
    expect(path2Summary(job('stopped', { stoppedFrom: 'in_progress' }))).toBe('Client stopped');
    expect(path2Summary(null)).toBe('');
  });
});
