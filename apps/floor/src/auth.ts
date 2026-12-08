import { createClient, isAuthApiError, isAuthError, isAuthRetryableFetchError, isAuthImplicitGrantRedirectError, type Session } from '@supabase/supabase-js';
import { create } from 'zustand';
import { isAuthHash } from './router.ts';

/**
 * The owner's sign-in, with Supabase Auth. Passkeys (the fingerprint) are the normal way in; "Email me a login link"
 * (the owner-login-link function, which only ever mails OWNER_EMAIL) is the recovery, after which the Floor offers to
 * register a fingerprint once if the account has none. Supabase Auth's passkey support is a beta switched on in the
 * dashboard (docs/setup-business-app.md step 5); supabase-js 2.120 has it on by default, so no client flag is needed. Until it is
 * switched on, the fingerprint answers in plain words and the email link still works.
 */

const env = import.meta.env;
const supabaseUrl = (env.VITE_SUPABASE_URL ?? '').replace(/\/+$/, '');

/** Where the functions live and the public key they are called with. */
export const config = {
  functionsUrl: (env.VITE_FUNCTIONS_URL || (supabaseUrl && `${supabaseUrl}/functions/v1`)).replace(/\/+$/, ''),
  anonKey: env.VITE_SUPABASE_ANON_KEY ?? '',
};

// An email link lands on /floor/#access_token=… (or #error=…). Noted before the client reads the hash and clears it.
const cameFromLink = isAuthHash(location.hash);

export const supabase = createClient(supabaseUrl || 'https://unconfigured.invalid', config.anonKey || 'unconfigured', {
  auth: { persistSession: true, storageKey: 'nw-floor-auth', autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' },
});

export type SessionState = {
  status: 'loading' | 'signedOut' | 'signedIn';
  session: Session | null;
  /** Why the owner is on the sign-in screen, in plain words (an expired link, a lost session), or null. */
  notice: string | null;
  /** Offer to register a fingerprint: once, after an email-link sign-in, when the account has no passkey. */
  offerPasskey: boolean;
};

export const useSession = create<SessionState>(() => ({ status: 'loading', session: null, notice: null, offerPasskey: false }));

const NO_CONNECTION = 'No connection. Check your signal and try again.';
export const SIGNED_OUT = 'You were signed out. Sign in again.';
export const NOT_OWNER = "This account can't open the Floor.";

/** What went wrong with a fingerprint sign-in or registration, in words the owner can act on. */
export function passkeyErrorWords(e: unknown): string {
  const err = e as { name?: string; message?: string; code?: string; status?: number; cause?: { name?: string } } | null;
  if (err?.name === 'NotAllowedError' || err?.cause?.name === 'NotAllowedError' || err?.code === 'ERROR_CEREMONY_ABORTED') {
    return 'Fingerprint sign-in was cancelled. Try again, or email yourself a login link.';
  }
  if (isAuthRetryableFetchError(e)) return NO_CONNECTION;
  if (isAuthApiError(e) && (e.status === 404 || /disabled|not_enabled/.test(e.code ?? ''))) {
    return "Passkeys aren't switched on yet. Email yourself a login link instead.";
  }
  if (isAuthError(e) && /does not support WebAuthn/i.test(e.message)) {
    return "This browser can't use your fingerprint. Email yourself a login link instead.";
  }
  return "That didn't work. Try again, or email yourself a login link.";
}

/** Why an email link did not sign in. */
export function linkErrorWords(e: unknown): string {
  if (isAuthImplicitGrantRedirectError(e) && e.details?.code === 'otp_expired') {
    return 'That login link has expired or was already used. Ask for a new one.';
  }
  return "That login link didn't work. Ask for a new one.";
}

let started: Promise<void> | null = null;

/** Reads the saved session (or an email link's) once, then follows sign-ins, refreshes and sign-outs. */
export function startAuth(): Promise<void> {
  started ??= (async () => {
    let session: Session | null = null;
    let notice: string | null = null;
    try {
      const { error } = await supabase.auth.initialize();
      session = (await supabase.auth.getSession()).data.session;
      if (error) notice = linkErrorWords(error);
    } catch {
      // Auth could not start (storage blocked, a broken saved session): show sign-in rather than stay on loading
      session = null;
    }
    // a failed link leaves its error in the address; a good one leaves a bare '#'
    if (cameFromLink && (isAuthHash(location.hash) || location.hash === '#' || location.hash === '')) {
      history.replaceState(history.state, '', `${location.pathname}${location.search}`);
    }
    useSession.setState({ status: session ? 'signedIn' : 'signedOut', session, notice });
    supabase.auth.onAuthStateChange((event, s) => {
      if (event === 'INITIAL_SESSION') return;
      // never call supabase from inside this callback: it runs under the client's lock
      useSession.setState(s ? { status: 'signedIn', session: s } : { status: 'signedOut', session: null, offerPasskey: false });
    });
    if (session && cameFromLink) void offerPasskeyIfNone();
  })();
  return started;
}

/** After an email-link sign-in: offer the fingerprint if the account has no passkey (and passkeys are on at all). */
async function offerPasskeyIfNone(): Promise<void> {
  try {
    const { data, error } = await supabase.auth.passkey.list();
    if (!error && Array.isArray(data) && data.length === 0) useSession.setState({ offerPasskey: true });
  } catch { /* no offer, the email link still works */ }
}

export async function signInWithPasskey(): Promise<void> {
  let failure: unknown = null;
  try {
    const { data, error } = await supabase.auth.signInWithPasskey();
    if (error) failure = error;
    else if (data?.session) useSession.setState({ status: 'signedIn', session: data.session, notice: null });
  } catch (e) {
    failure = e;
  }
  if (failure) throw new Error(passkeyErrorWords(failure));
}

/** Registers this phone's fingerprint for the signed-in owner. */
export async function registerPasskey(): Promise<void> {
  let failure: unknown = null;
  try {
    const { error } = await supabase.auth.registerPasskey();
    if (error) failure = error;
  } catch (e) {
    failure = e;
  }
  if (failure) throw new Error(passkeyErrorWords(failure));
}

/** Not now (or done): the offer goes until the next email-link sign-in. */
export const declinePasskey = () => useSession.setState({ offerPasskey: false });

/**
 * Asks owner-login-link to email the owner a sign-in link. The server always answers `{ sent: true }` and only ever
 * mails the owner's own address, so nothing is sent with the request.
 */
export async function emailMeALink(): Promise<void> {
  if (!config.functionsUrl) throw new Error("The Floor isn't set up yet: no server address.");
  let res: Response;
  try {
    res = await fetch(`${config.functionsUrl}/owner-login-link`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: config.anonKey, authorization: `Bearer ${config.anonKey}` },
      body: '{}',
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new Error(NO_CONNECTION);
  }
  if (res.status === 429) throw new Error('Too many links asked for. Wait ten minutes, then try again.');
  if (!res.ok) throw new Error("The link couldn't be sent. Try again in a minute.");
}

/** The current access token, or null when signed out. */
export async function accessToken(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

/**
 * Signs out on this phone and shows the sign-in screen (with `notice`, if given). The address is kept, so signing in
 * again returns to the same screen.
 */
export async function signOut(notice: string | null = null): Promise<void> {
  useSession.setState({ status: 'signedOut', session: null, offerPasskey: false, notice });
  try {
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    // a sign-out that could not reach Supabase still forgets the session here
    if (error) localStorage.removeItem('nw-floor-auth');
  } catch {
    localStorage.removeItem('nw-floor-auth');
  }
}
