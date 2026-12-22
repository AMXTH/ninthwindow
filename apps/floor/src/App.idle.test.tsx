import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { signOutMock, fetchMock } = vi.hoisted(() => ({ signOutMock: vi.fn(), fetchMock: vi.fn() }));
vi.mock('./auth.ts', async () => {
  const { create } = await import('zustand');
  const useSession = create(() => ({ status: 'signedIn', session: {}, notice: null as string | null, offerPasskey: false }));
  return { useSession, startAuth: async () => {}, registerPasskey: async () => {}, declinePasskey: () => {}, signOut: (n: string) => { signOutMock(n); useSession.setState({ status: 'signedOut' }); } };
});
vi.mock('./api.ts', () => ({ ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
vi.mock('./screens/Floor.tsx', async () => { const { createElement } = await import('react'); return { Floor: () => createElement('input', { 'aria-label': 'typing' }) }; });
vi.mock('./screens/SignIn.tsx', async () => { const { createElement } = await import('react'); return { SignIn: () => createElement('p', null, 'sign in') }; });
vi.mock('./screens/parts.tsx', () => ({ BottomBar: () => null }));
vi.mock('./screens/Orders.tsx', () => ({ Orders: () => null }));
vi.mock('./screens/Order.tsx', () => ({ Order: () => null }));
vi.mock('./plan/Plan.tsx', () => ({ Plan: () => null }));
vi.mock('./screens/ClientData.tsx', () => ({ ClientData: () => null }));
vi.mock('./screens/Settings.tsx', () => ({ Settings: () => null }));
const { App } = await import('./App.tsx');
const { useIdleMinutes } = await import('./idle.ts');
const { useSession } = await import('./auth.ts');

const MIN = 60_000;
let host: HTMLDivElement;
let root: Root;
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const stillThere = () => document.body.textContent?.includes('Still there?');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  signOutMock.mockReset();
  useSession.setState({ status: 'signedIn' });
  fetchMock.mockReset().mockResolvedValue({ idleMinutes: 5 });
  useIdleMinutes.setState({ minutes: 5 });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

describe('App idle sign-out', () => {
  it('warns after the idle minutes, signs out 30 s later, and shows the sign-in screen', async () => {
    act(() => root.render(<App />));
    await tick(5 * MIN);
    expect(stillThere()).toBe(true);
    await tick(30_000);
    expect(signOutMock).toHaveBeenCalledOnce();
    expect(signOutMock.mock.calls[0]![0]).toBe('Signed out after 5 minutes without activity.');
    expect(stillThere()).toBe(false);
    expect(host.textContent).toContain('sign in');
  });

  it('typing counts as activity, including input with no keydown (dictation)', async () => {
    act(() => root.render(<App />));
    const field = host.querySelector('input')!;
    await tick(4 * MIN);
    act(() => { field.dispatchEvent(new Event('input', { bubbles: true })); });
    await tick(4 * MIN);
    expect(stillThere()).toBe(false);
    await tick(MIN);
    expect(stillThere()).toBe(true);
  });

  it('a changed setting takes effect at once, without a reload', async () => {
    act(() => root.render(<App />));
    await tick(MIN);
    act(() => useIdleMinutes.getState().set(1));
    await tick(MIN);
    expect(stillThere()).toBe(true);
    await tick(30_000);
    expect(signOutMock.mock.calls[0]![0]).toBe('Signed out after 1 minute without activity.');
  });

  it('coming back from the background: too long signs out; briefly away keeps the clock fair', async () => {
    act(() => root.render(<App />));
    const vis = (state: 'hidden' | 'visible') => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    };
    await tick(MIN);
    vis('hidden');
    vi.setSystemTime(Date.now() + 2 * MIN);
    vis('visible');
    expect(signOutMock).not.toHaveBeenCalled();
    vis('hidden');
    vi.setSystemTime(Date.now() + 6 * MIN);
    vis('visible');
    expect(signOutMock).toHaveBeenCalledOnce();
    await tick(10 * MIN);
    expect(signOutMock).toHaveBeenCalledOnce();
  });

  it('while "Still there?" shows, the tap on I\'m here ends it and the clock starts again', async () => {
    act(() => root.render(<App />));
    await tick(5 * MIN + 10_000);
    const here = [...document.querySelectorAll('button')].find((b) => b.textContent === "I'm here")!;
    act(() => here.click());
    expect(stillThere()).toBe(false);
    await tick(5 * MIN - 1);
    expect(stillThere()).toBe(false);
    await tick(1);
    expect(stillThere()).toBe(true);
    expect(signOutMock).not.toHaveBeenCalled();
  });
});
