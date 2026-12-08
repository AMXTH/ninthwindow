import { accessToken, config, signOut, NOT_OWNER, SIGNED_OUT } from './auth.ts';

/**
 * Calls an owner function (supabase/functions/owner-*) as the signed-in owner: a POST (unless `init.method` says
 * otherwise) with the session's bearer token. JSON bodies given as a string get `content-type: application/json`; a
 * FormData body (a PDF upload) sets its own. Answers the parsed JSON.
 *
 * 401 (signed out, expired) and 403 (not the owner) sign out on this phone, which shows the sign-in screen and keeps
 * the address, so the owner comes back to the same screen (Review Focus 1). Every failure throws `OwnerError` with the
 * HTTP status and the server's `error` code; a network failure is status 0, `network`, and no answer in 20 s `timeout`.
 */
export class OwnerError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(`${status} ${code}`);
    this.name = 'OwnerError';
  }
}

const TIMEOUT_MS = 20_000;

export async function ownerFetch<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await accessToken();
  if (!token) {
    await signOut(SIGNED_OUT);
    throw new OwnerError(401, 'signed_out');
  }
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${token}`);
  headers.set('apikey', config.anonKey);
  if (typeof init.body === 'string' && !headers.has('content-type')) headers.set('content-type', 'application/json');

  const signal = init.signal ?? AbortSignal.timeout(TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${config.functionsUrl}/${path.replace(/^\/+/, '')}`, { method: 'POST', ...init, headers, signal });
  } catch {
    throw new OwnerError(0, signal.aborted ? 'timeout' : 'network');
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: unknown }) | null;
  const code = typeof data?.error === 'string' ? data.error : 'http_error';
  if (res.status === 401 || res.status === 403) {
    await signOut(res.status === 403 ? NOT_OWNER : SIGNED_OUT);
    throw new OwnerError(res.status, code);
  }
  if (!res.ok) throw new OwnerError(res.status, code);
  return data as T;
}
