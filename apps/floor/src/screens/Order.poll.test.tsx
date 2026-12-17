import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { OwnerOrder } from '../api.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { Order } = await import('./Order.tsx');
const { orderView, round } = await import('./fixtures.ts');

const deliver = (status: string) => ({ id: 9, kind: 'deliver', status, startedBy: 'owner', startedAt: '2026-12-10T10:01:00Z', finishedAt: null, summary: null, previewUrl: null, } as OwnerOrder['build']);

let host: HTMLDivElement;
let root: Root;
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const orderCalls = () => fetchMock.mock.calls.filter((c) => c[0] === 'owner-order').length;

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('Order: looks again while a build runs', () => {
  it('reloads every 15 s while the latest build is running, and stops once it has ended', async () => {
    let build: OwnerOrder['build'] = deliver('running');
    fetchMock.mockImplementation(async () => orderView({}, { rounds: [round(1, build!.status === 'ok' ? 'delivered' : 'testing')], build }));
    act(() => root.render(<Order id="o1" />));
    await tick(0);
    expect(orderCalls()).toBe(1);
    expect(host.textContent).toContain('Delivering round 1…');
    await tick(14_000);
    expect(orderCalls()).toBe(1);
    await tick(1_000);
    expect(orderCalls()).toBe(2);
    await tick(15_000);
    expect(orderCalls()).toBe(3);
    build = deliver('ok'); // the job reports back
    await tick(15_000);
    expect(orderCalls()).toBe(4);
    expect(host.textContent).not.toContain('Delivering');
    await tick(60_000);
    expect(orderCalls()).toBe(4); // no build running: no more polling
  });

  it('reloads while a sketch is running even with no build', async () => {
    let st = 'running';
    fetchMock.mockImplementation(async () => orderView({}, { build: null, sketches: [{ id: 4, status: st, createdAt: null }] }));
    act(() => root.render(<Order id="o1" />));
    await tick(0);
    await tick(15_000);
    expect(orderCalls()).toBe(2);
    st = 'ok';
    await tick(15_000);
    expect(orderCalls()).toBe(3);
    await tick(60_000);
    expect(orderCalls()).toBe(3);
  });

  it('does not poll with no build, and stops on unmount', async () => {
    fetchMock.mockImplementation(async () => orderView({}, { build: null }));
    act(() => root.render(<Order id="o1" />));
    await tick(60_000);
    expect(orderCalls()).toBe(1);
    fetchMock.mockImplementation(async () => orderView({}, { build: deliver('starting') }));
    act(() => root.render(<Order id="o2" />));
    await tick(0);
    const n = orderCalls();
    act(() => root.unmount());
    await tick(60_000);
    expect(orderCalls()).toBe(n);
    root = createRoot(host); // for afterEach
  });
});

describe('Order: looks again while a draft is written', () => {
  it('reloads every 10 s while the newest draft is queued or running, and stops when it is ready', async () => {
    let status = 'running';
    fetchMock.mockImplementation(async () => orderView({ stage: 'submitted', briefVersion: 0 }, {
      drafts: [{ id: 1, n: 1, status, fit: null, fitNote: null, title: null, brief: status === 'ready' ? 'B' : null, buildPlan: null, ownerNote: null, createdAt: '2026-12-12T02:00:00Z' }] as OwnerOrder['drafts'],
    }));
    act(() => root.render(<Order id="o1" />));
    await tick(0);
    expect(host.textContent).toContain('Drafting');
    await tick(10_000);
    expect(orderCalls()).toBe(2);
    status = 'ready';
    await tick(10_000);
    expect(orderCalls()).toBe(3);
    await tick(60_000);
    expect(orderCalls()).toBe(3);
  });

  it('uses one timer at 10 s when a build and a draft run together', async () => {
    fetchMock.mockImplementation(async () => orderView({ stage: 'brief', briefVersion: 0 }, {
      build: null, sketches: [{ id: 4, status: 'running', createdAt: null }],
      drafts: [{ id: 1, n: 1, status: 'queued', fit: null, fitNote: null, title: null, brief: null, buildPlan: null, ownerNote: null, createdAt: '2026-12-12T02:00:00Z' }],
    }));
    act(() => root.render(<Order id="o1" />));
    await tick(0);
    for (let i = 0; i < 3; i++) await tick(10_000);
    expect(orderCalls()).toBe(4);
  });

  it('reloads every 15 s while the offered draft\'s mockup is being made, and stops once it is ready', async () => {
    let status = 'running';
    fetchMock.mockImplementation(async () => orderView({ stage: 'submitted', briefVersion: 0, plan: 'basic' }, {
      drafts: [{ id: 1, n: 1, status: 'ready', fit: 'fits', fitNote: null, title: 'T', brief: 'B', buildPlan: 'P', ownerNote: null, createdAt: '2026-12-12T02:00:00Z',
        mockup: { status, shots: [], pdfUrl: null, screens: [] } }] as OwnerOrder['drafts'],
    }));
    act(() => root.render(<Order id="o1" />));
    await tick(0);
    expect(host.textContent).toContain('Making the mockup…');
    await tick(15_000);
    expect(orderCalls()).toBe(2);
    status = 'ready';
    await tick(15_000);
    expect(orderCalls()).toBe(3);
    expect(host.textContent).toContain('Mockup ready');
    await tick(60_000);
    expect(orderCalls()).toBe(3);
  });
});
