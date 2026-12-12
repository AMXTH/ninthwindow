import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { OwnerError } from '../api.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { BuildPanel } = await import('./BuildPanel.tsx');
const { orderView } = await import('./fixtures.ts');

let host: HTMLDivElement;
let root: Root;
const changed = vi.fn();
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const keys = () => [...host.querySelectorAll('button')].map((b) => b.textContent);
const render = (stage: NonNullable<Parameters<typeof orderView>[0]>['stage']) => act(() => root.render(<BuildPanel order={orderView({ stage })} onChanged={changed} />));

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue({ stage: 'delivered', buildId: 3 });
  changed.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('BuildPanel plan editor', () => {
  it('shows no plan editor before approval: the brief box is the only one', () => {
    for (const stage of ['submitted', 'brief'] as const) {
      render(stage);
      expect(host.querySelector('textarea')).toBeNull();
      expect(keys()).not.toContain('Save plan');
      expect(host.textContent).toContain('The build plan is in The brief.');
    }
    render('approved');
    expect(host.querySelector('textarea')).not.toBeNull();
    expect(keys()).toContain('Save plan');
  });
});

describe('BuildPanel keys by stage', () => {
  it('Deliver appears only at testing, beside Send back', () => {
    for (const stage of ['approved', 'building'] as const) {
      render(stage);
      expect(keys()).not.toContain('Deliver');
    }
    render('testing');
    expect(keys()).toEqual(expect.arrayContaining(['Deliver', 'Send back']));
  });

  it('Build is only at approved, Stop only at building', () => {
    render('approved');
    expect(keys()).toContain('Build');
    expect(keys()).not.toContain('Stop');
    render('building');
    expect(keys()).toContain('Stop');
    expect(keys()).not.toContain('Build');
  });

  it('a touch-start alone (pointerdown) on Deliver makes no call', async () => {
    render('testing');
    const down = (name: string) => act(() => { [...host.querySelectorAll('button')].find((b) => b.textContent === name)!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); });
    down('Deliver');
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });

  it('Deliver posts deliver and reloads; a ready handover says to use Send to client', async () => {
    render('testing');
    act(() => ([...host.querySelectorAll('button')].find((b) => b.textContent === 'Deliver')!).click());
    await flush();
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ orderId: 'o1', action: 'deliver' });
    expect(changed).toHaveBeenCalledTimes(1);
    fetchMock.mockRejectedValue(new OwnerError(409, 'use_send_handover'));
    act(() => ([...host.querySelectorAll('button')].find((b) => b.textContent === 'Deliver')!).click());
    await flush();
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('The handover is ready: use Send to client.');
  });

  it('while the first Deliver runs: says Delivering…, and Deliver and Send back are gone', () => {
    const build = { id: 5, kind: 'deliver', status: 'running', startedBy: 'owner', startedAt: '2026-12-10T10:00:00Z', finishedAt: null, summary: null, previewUrl: null };
    act(() => root.render(<BuildPanel order={orderView({ stage: 'testing' }, { build })} onChanged={changed} />));
    expect(host.textContent).toContain('Delivering…');
    expect(keys()).not.toContain('Deliver');
    expect(keys()).not.toContain('Send back');
  });
});
