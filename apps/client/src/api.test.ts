import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, apiConfig, ApiError } from './api.ts';

const json = (body: unknown, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status });

const saved = { ...apiConfig };
beforeEach(() => {
  apiConfig.functionsUrl = 'https://fn.test/functions/v1/';
  apiConfig.anonKey = 'anon';
});
afterEach(() => {
  Object.assign(apiConfig, saved);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('api', () => {
  it('track posts {kind, source} without Turnstile and returns at once', async () => {
    const f = vi.fn(async () => json(null, 204));
    vi.stubGlobal('fetch', f);
    expect(api.track('start', 'eight-windows')).toBeUndefined();
    await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://fn.test/functions/v1/track');
    expect(JSON.parse(String(init.body))).toEqual({ kind: 'start', source: 'eight-windows' });
    expect((init.headers as Record<string, string>).apikey).toBe('anon');
  });

  it('track never throws, whatever the network does', async () => {
    const f = vi.fn(async () => { throw new TypeError('offline'); });
    vi.stubGlobal('fetch', f);
    const unhandled = vi.fn();
    addEventListener('unhandledrejection', unhandled);
    expect(() => api.track('open')).not.toThrow();
    apiConfig.functionsUrl = '';
    expect(() => api.track('open')).not.toThrow();
    await new Promise((r) => setTimeout(r, 20));
    removeEventListener('unhandledrejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('maps the server error code and status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'hold_not_active' }, 409)));
    await expect(api.approveOrder('tok')).rejects.toMatchObject({ status: 409, code: 'hold_not_active' });
  });

  it('gives up after the timeout with ApiError(0, "timeout")', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_u: string, init: RequestInit) => new Promise((_r, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })));
    const p = api.viewOrder('tok');
    const done = expect(p).rejects.toEqual(new ApiError(0, 'timeout'));
    await vi.advanceTimersByTimeAsync(20_000);
    await done;
  });

  it('resumeDraft maps the server\'s stored [{path}] uploads to the useFlow shape', async () => {
    // draft-resume sends drafts.uploads as claim_upload_slots stored it: [{ path }]
    vi.stubGlobal('fetch', vi.fn(async () => json({ answers: {}, uploads: [{ path: 'drafts/d/0.jpg' }, { path: 'drafts/d/1.jpg' }],
      summary: null, plan: null, expiresAt: 'x' })));
    const d = await api.resumeDraft('tok');
    expect(d.uploads).toEqual([{ path: 'drafts/d/0.jpg' }, { path: 'drafts/d/1.jpg' }]);
  });

  it('resumeDraft also accepts plain path strings and drops anything else', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ answers: {}, uploads: ['drafts/d/1.jpg', { path: 3 }, null, { nope: 'x' }],
      summary: null, plan: null, expiresAt: 'x' })));
    const d = await api.resumeDraft('tok');
    expect(d.uploads).toEqual([{ path: 'drafts/d/1.jpg' }]);
  });

  it('refuses a guarded call before asking Turnstile when the functions URL is missing', async () => {
    apiConfig.functionsUrl = '';
    const before = document.querySelectorAll('script[src*="turnstile"]').length;
    await expect(api.summarize('tok', 'initial')).rejects.toMatchObject({ code: 'unconfigured' });
    expect(document.querySelectorAll('script[src*="turnstile"]').length).toBe(before);
  });
});

describe('api: the order app actions', () => {
  it('connectApp and finishApp post order-app with the action, and no Turnstile', async () => {
    const f = vi.fn(async () => json({ code: 'ABC234', expiresAt: '2026-12-10T10:10:00.000Z' }));
    vi.stubGlobal('fetch', f);
    expect((await api.connectApp('tok')).code).toBe('ABC234');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://fn.test/functions/v1/order-app');
    expect(JSON.parse(String(init.body))).toEqual({ orderToken: 'tok', action: 'connect' });
    await api.finishApp('tok');
    expect(JSON.parse(String((f.mock.calls[1] as unknown as [string, RequestInit])[1].body))).toEqual({ orderToken: 'tok', action: 'finish' });
  });
  it('stopFull posts order-full with action stop and the state the page showed', async () => {
    const f = vi.fn(async () => json({ state: 'stopped' }));
    vi.stubGlobal('fetch', f);
    expect(await api.stopFull('tok', 'awaiting_second')).toEqual({ state: 'stopped' });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://fn.test/functions/v1/order-full');
    expect(JSON.parse(String(init.body))).toEqual({ orderToken: 'tok', action: 'stop', from: 'awaiting_second' });
  });
  it('a wrong_stage answer is an ApiError 409', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'wrong_stage' }, 409)));
    await expect(api.connectApp('tok')).rejects.toMatchObject({ status: 409, code: 'wrong_stage' });
  });
});
