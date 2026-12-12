import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { RoundsPanel } = await import('./RoundsPanel.tsx');
const { orderView, round } = await import('./fixtures.ts');

let host: HTMLDivElement;
let root: Root;
const changed = vi.fn();
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const render = async (v: ReturnType<typeof orderView>) => { act(() => root.render(<RoundsPanel order={v} onChanged={changed} />)); await flush(); };
const button = (name: string | RegExp) =>
  [...host.querySelectorAll('button, a.nw-key')].find((b) => (typeof name === 'string' ? b.textContent === name : name.test(b.textContent ?? ''))) as HTMLElement | undefined;
const press = async (name: string | RegExp) => { act(() => button(name)!.click()); await flush(); };
const bodies = () => fetchMock.mock.calls.map((c) => JSON.parse((c[1] as { body: string }).body));
const typeInto = (el: HTMLInputElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => { set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
};

const flagged = (over = {}) => ({ id: 7, text: 'Add a shop page', kind: 'change' as const, tag: 'feature', flagged: true, reason: 'May be outside a revision', ruling: null, rulingReason: null, photoUrl: null, ...over });
const plain = { id: 6, text: 'Make the title blue', kind: 'change' as const, tag: 'style', flagged: false, reason: null, ruling: null, rulingReason: null, photoUrl: null };

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue({});
  changed.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('RoundsPanel', () => {
  it('Send back at testing opens a note box and starts a rebuild with the note', async () => {
    await render(orderView({}, { rounds: [round(1, 'testing')], previewUrl: 'https://p.test/x' }));
    await press('Send back');
    const box = host.querySelector('textarea')!;
    expect(box.maxLength).toBe(2000);
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    act(() => { set.call(box, 'The title is still red'); box.dispatchEvent(new Event('input', { bubbles: true })); });
    await press('Build again');
    expect(bodies()).toEqual([{ orderId: 'o1', action: 'start', note: 'The title is still red' }]);
    expect(host.querySelector('textarea')).toBeNull();
  });

  it('Send back with no note starts without one, and a failure is shown in words', async () => {
    await render(orderView({}, { rounds: [round(1, 'testing')] }));
    await press('Send back');
    await press('Build again');
    expect(bodies()).toEqual([{ orderId: 'o1', action: 'start' }]);
    fetchMock.mockReset().mockRejectedValue(new (await import('../api.ts')).OwnerError(409, 'busy'));
    await press('Send back');
    await press('Build again');
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('Build the changes shows while a round is testing and more are queued', async () => {
    await render(orderView({}, { rounds: [round(1, 'testing'), round(2, 'queued')] }));
    await press('Build the changes');
    expect(bodies()).toEqual([{ orderId: 'o1', action: 'start' }]);
  });

  it('shows each round with its badge, tag, amber flag word and the raw words collapsed', async () => {
    await render(orderView({}, { rounds: [round(2, 'testing', { notes: [plain, flagged()], rawWords: 'make it blue and add a shop' })] }));
    const r = host.querySelector('[data-testid="round-2"]')!;
    expect(r.textContent).toContain('Round 2 · check it');
    expect(r.textContent).toContain('Style');
    expect(r.textContent).toContain('Flagged: May be outside a revision');
    const words = r.querySelector('details')!;
    expect(words.open).toBe(false);
    expect(words.querySelector('summary')!.textContent).toBe('What they said');
    expect(words.querySelector('p')!.textContent).toBe('make it blue and add a shop');
  });

  it('Strike needs a reason; Let through needs none', async () => {
    await render(orderView({}, { rounds: [round(1, 'queued', { notes: [flagged()] })] }));
    await press('Strike');
    expect(button('Strike this line')!.hasAttribute('disabled')).toBe(true);
    typeInto(host.querySelector('input')!, 'Not in the brief');
    await press('Strike this line');
    expect(bodies()).toEqual([{ orderId: 'o1', action: 'rule', noteId: 7, ruling: 'struck', reason: 'Not in the brief' }]);
    fetchMock.mockClear();
    await press('Let through');
    expect(bodies()).toEqual([{ orderId: 'o1', action: 'rule', noteId: 7, ruling: 'let_through' }]);
    expect(changed).toHaveBeenCalled();
  });

  it('a ruled line shows its ruling instead of keys; an unflagged line has no keys', async () => {
    await render(orderView({}, { rounds: [round(1, 'queued', { notes: [plain, flagged({ ruling: 'struck', rulingReason: 'No shop' })] })] }));
    expect(host.querySelector('[data-testid="ruling"]')!.textContent).toBe('Struck: No shop');
    expect(button('Strike')).toBeUndefined();
    expect(button('Let through')).toBeUndefined();
  });

  it('a delivered round cannot be ruled on', async () => {
    await render(orderView({}, { rounds: [round(1, 'delivered', { notes: [flagged()] })] }));
    expect(button('Strike')).toBeUndefined();
  });

  it('each key appears only at its moment', async () => {
    await render(orderView({}, { rounds: [round(1, 'queued')] }));
    expect(button('Build the changes')).toBeDefined();
    expect(button('Stop')).toBeUndefined();
    expect(button('Deliver the changes')).toBeUndefined();
    expect(button('Close job')).toBeDefined();
    expect(button(/Disconnect the client/)).toBeUndefined();

    await render(orderView({}, { rounds: [round(1, 'building')], keysActive: 2 }));
    expect(button('Build the changes')).toBeUndefined();
    expect(button('Stop')).toBeDefined();
    expect(button(/Disconnect the client's app \(2 paired\)/)).toBeDefined();

    await render(orderView({}, { rounds: [round(1, 'testing')], previewUrl: 'https://p.test/x' }));
    expect(button('Deliver the changes')).toBeDefined();
    expect(button('Open preview')).toBeDefined();
    expect(button('Send back')).toBeDefined();
    expect(button('Build the changes')).toBeUndefined();

    // closing: no Close job key
    await render(orderView({}, { rounds: [], closingAt: '2026-12-10T10:00:00Z' }));
    expect(button('Close job')).toBeUndefined();
    expect(host.textContent).toContain('Job closed');
    expect(host.textContent).not.toContain('waits for the open rounds');
  });

  it('Close job asks first, then closes; Disconnect revokes the keys', async () => {
    fetchMock.mockResolvedValue({ closing: true, handover: 'started' });
    await render(orderView({}, { keysActive: 1 }));
    await press('Close job');
    expect(fetchMock).not.toHaveBeenCalled();
    const dialog = document.querySelector('[role="dialog"]')!;
    act(() => ([...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Close job')!).click());
    await flush();
    expect(bodies()).toEqual([{ orderId: 'o1', action: 'close' }]);
    fetchMock.mockReset().mockResolvedValue({ revoked: 1 });
    await press(/Disconnect the client/);
    expect(fetchMock).not.toHaveBeenCalled();
    const sheet = document.querySelector('[role="dialog"]')!;
    expect(sheet.textContent).toContain('Disconnect 1 phone?');
    act(() => ([...sheet.querySelectorAll('button')].find((b) => b.textContent === 'Disconnect')!).click());
    await flush();
    expect(bodies()).toEqual([{ orderId: 'o1', action: 'revoke_keys' }]);
    expect(host.textContent).toContain('Disconnected 1 phone.');
  });

  it('a touch-start alone (pointerdown) on Deliver the changes, Build the changes or Disconnect makes no call', async () => {
    const down = (el: HTMLElement) => act(() => { el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); });
    await render(orderView({}, { rounds: [round(2, 'testing', { notes: [plain] })], keysActive: 2, previewUrl: 'https://p.test' }));
    down(button('Deliver the changes')!);
    down(button(/Disconnect the client/)!);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await render(orderView({}, { rounds: [round(2, 'queued', { notes: [plain] })], keysActive: 0 }));
    down(button('Build the changes')!);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Stop is offered while the handover is building', async () => {
    await render(orderView({}, { rounds: [], closingAt: '2026-12-10T10:00:00Z', build: { kind: 'handover', status: 'running', startedAt: '2026-12-10T10:01:00Z', startedBy: 'owner', summary: null } as never }));
    expect(button('Stop')).toBeDefined();
    await press('Stop');
    expect(bodies()).toEqual([{ orderId: 'o1', action: 'stop' }]);
  });
  const CLOSED = '2026-12-10T10:00:00Z';
  const stamped = 'Thu 10 Dec, 5:00 am ET';
  const handoverBuild = (status: string) => ({ id: 9, kind: 'handover', status, startedBy: 'owner', startedAt: '2026-12-10T10:01:00Z', finishedAt: null, summary: null, previewUrl: null }) as never;

  it('closed with a round in testing: says to deliver it to start the handover', async () => {
    await render(orderView({}, { rounds: [round(2, 'testing')], closingAt: CLOSED }));
    expect(host.textContent).toContain(`Job closed ${stamped}. Deliver round 2 to start the handover.`);
  });

  it('closed with a round queued or building: says the handover starts once it is built and delivered', async () => {
    for (const st of ['queued', 'building'] as const) {
      await render(orderView({}, { rounds: [round(3, st)], closingAt: CLOSED }));
      expect(host.textContent).toContain(`Job closed ${stamped}. The handover starts once round 3 is built and delivered.`);
    }
  });

  it('a failed or stopped handover build says so, with the retry key and no "waits for the open rounds"', async () => {
    for (const [status, word] of [['failed', 'failed'], ['stopped', 'was stopped']] as const) {
      await render(orderView({}, { rounds: [round(1, 'delivered')], closingAt: CLOSED, build: handoverBuild(status) }));
      expect(host.textContent).toContain(`Job closed ${stamped}. The handover build ${word}.`);
      expect(host.textContent).not.toContain('waits for the open rounds');
      expect(button('Try the handover again')).toBeDefined();
    }
  });

  it('a running handover says Building the handover…, with no retry key', async () => {
    await render(orderView({}, { rounds: [round(1, 'delivered')], closingAt: CLOSED, build: handoverBuild('running') }));
    expect(host.textContent).toContain('Building the handover…');
    expect(button('Try the handover again')).toBeUndefined();
  });

  it('hides "What they said" when there are no raw words', async () => {
    await render(orderView({}, { rounds: [round(1, 'testing', { rawWords: null }), round(2, 'testing', { rawWords: '   ' })] }));
    expect(host.textContent).not.toContain('What they said');
  });

  it('while Deliver runs: says Delivering round n…, and the keys that would start it again are gone', async () => {
    const deliver = { id: 9, kind: 'deliver', status: 'running', startedBy: 'owner', startedAt: '2026-12-10T10:01:00Z', finishedAt: null, summary: null, previewUrl: null } as never;
    await render(orderView({}, { rounds: [round(1, 'testing')], previewUrl: 'https://p.test/x', build: deliver }));
    expect(host.textContent).toContain('Delivering round 1…');
    expect(button('Deliver the changes')).toBeUndefined();
    expect(button('Send back')).toBeUndefined();
  });

  it('a delivered round shows Delivered <stamp>', async () => {
    await render(orderView({}, { rounds: [round(1, 'delivered', { deliveredAt: '2026-12-10T10:00:00Z' })] }));
    expect(host.querySelector('[data-testid="round-1"]')!.textContent).toContain(`Delivered ${stamped}`);
  });
});
