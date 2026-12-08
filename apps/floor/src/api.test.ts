import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./auth.ts', () => ({
  config: { functionsUrl: 'https://fn.test/functions/v1', anonKey: 'anon-key' },
  accessToken: vi.fn(async () => 'owner-jwt'),
  signOut: vi.fn(async () => {}),
  SIGNED_OUT: 'signed-out words',
  NOT_OWNER: 'not-owner words',
}));

const { ownerFetch, OwnerError } = await import('./api.ts');
const auth = await import('./auth.ts');

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('ownerFetch', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn(async () => reply(200, { ok: 1 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(auth.signOut).mockClear();
    vi.mocked(auth.accessToken).mockResolvedValue('owner-jwt');
  });
  afterEach(() => vi.unstubAllGlobals());

  it('POSTs to the function with the bearer token and the anon key, and returns the JSON', async () => {
    expect(await ownerFetch('owner-floor', { body: JSON.stringify({}) })).toEqual({ ok: 1 });
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe('https://fn.test/functions/v1/owner-floor');
    expect(init.method).toBe('POST');
    const h = new Headers(init.headers);
    expect(h.get('authorization')).toBe('Bearer owner-jwt');
    expect(h.get('apikey')).toBe('anon-key');
    expect(h.get('content-type')).toBe('application/json');
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('leaves a form body (a PDF upload) to set its own content type', async () => {
    await ownerFetch('owner-brief', { body: new FormData() });
    expect(new Headers((fetchMock.mock.calls[0]![1] as RequestInit).headers).has('content-type')).toBe(false);
  });

  it('401 signs out (back to sign-in) and throws', async () => {
    fetchMock.mockResolvedValueOnce(reply(401, { error: 'signed_out' }));
    await expect(ownerFetch('owner-floor')).rejects.toMatchObject({ status: 401, code: 'signed_out' });
    expect(vi.mocked(auth.signOut).mock.calls).toEqual([['signed-out words']]);
  });

  it('403 (not the owner) signs out too', async () => {
    fetchMock.mockResolvedValueOnce(reply(403, { error: 'not_owner' }));
    await expect(ownerFetch('owner-order')).rejects.toMatchObject({ status: 403, code: 'not_owner' });
    expect(vi.mocked(auth.signOut).mock.calls).toEqual([['not-owner words']]);
  });

  it('other errors keep the session and carry the server code', async () => {
    fetchMock.mockResolvedValueOnce(reply(409, { error: 'stale' }));
    const e = await ownerFetch('owner-brief').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(OwnerError);
    expect(e).toMatchObject({ status: 409, code: 'stale' });
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('no session at all is signed out without asking the server', async () => {
    vi.mocked(auth.accessToken).mockResolvedValueOnce(null);
    await expect(ownerFetch('owner-floor')).rejects.toMatchObject({ status: 401, code: 'signed_out' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(auth.signOut).toHaveBeenCalledOnce();
  });

  it('a network failure is status 0 and keeps the session', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(ownerFetch('owner-floor')).rejects.toMatchObject({ status: 0, code: 'network' });
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('a 2xx whose body is not JSON throws in plain words instead of answering null', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>', { status: 200 }));
    const e = await ownerFetch('owner-floor').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(OwnerError);
    expect(e).toMatchObject({ status: 200, code: 'bad_response', message: "The server's answer didn't make sense. Try again." });
  });

  it('a body that stops arriving (aborted or timed out) is a timeout, in plain words', async () => {
    const abort = new AbortController();
    fetchMock.mockImplementationOnce(async () => {
      abort.abort();
      return { ok: true, status: 200, json: () => Promise.reject(new DOMException('aborted', 'AbortError')) } as unknown as Response;
    });
    await expect(ownerFetch('owner-floor', { signal: abort.signal })).rejects.toMatchObject({
      status: 0, code: 'timeout', message: 'The server took too long to answer. Try again.' });
  });

  it("uses the caller's own signal when given one", async () => {
    const abort = new AbortController();
    await ownerFetch('owner-floor', { signal: abort.signal });
    expect((fetchMock.mock.calls[0]![1] as RequestInit).signal).toBe(abort.signal);
  });

  it('waits 20 s by default, 2 minutes for a form upload (the brief PDF), or what the caller asks', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await ownerFetch('owner-floor', { body: '{}' });
    await ownerFetch('owner-brief', { body: new FormData() });
    await ownerFetch('owner-brief', { body: new FormData(), timeoutMs: 5_000 });
    expect(timeout.mock.calls.map((c) => c[0])).toEqual([20_000, 120_000, 5_000]);
    expect('timeoutMs' in (fetchMock.mock.calls[2]![1] as object)).toBe(false);
    timeout.mockRestore();
  });
});
