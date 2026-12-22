import { create } from 'zustand';
import { visibleAnswers } from '@ninthwindow/shared';
import { api, ApiError } from './api.ts';
import { useFlow } from './state.ts';

/**
 * Keeping the server's copy of the draft in step with this phone. Answers always live in `useFlow` first; the server
 * gets them on every Next. When that fails the client carries on, a banner says the answers are safe here, and the
 * save is tried again on the next Next or when the browser comes back online.
 *
 * - `ok`: nothing waiting (or nothing to sync yet).
 * - `offline`: the last save could not reach the server (no signal, or no answer in time).
 * - `failed`: the server answered with an error (rate limit, bot check); answers are still safe here.
 */
export type SyncStatus = 'ok' | 'offline' | 'failed';

export const useSync = create<{ status: SyncStatus }>(() => ({ status: 'ok' }));

export type SaveOutcome = { ok: true } | { ok: false; error: ApiError };

/**
 * A status-0 failure is "offline" when the request never got an answer (network, timeout), and also, whatever its
 * code, while the browser says it has no connection: Turnstile then fails or times out first.
 */
export function isOffline(err: ApiError): boolean {
  return err.status === 0 && (err.code === 'network' || err.code === 'timeout' || navigator.onLine === false);
}

let chain: Promise<unknown> = Promise.resolve();
let waiting: Promise<SaveOutcome> | null = null;

type SaveOpts = { email?: string; summary?: boolean };

/**
 * Saves the draft. Every save, with or without an email, runs through one queue, so two can never race to create
 * two drafts. Plain saves requested while one is already waiting share it (it reads the latest answers when it runs).
 * `summary: true` also sends this phone's summary cards (with their flags and notes, read when the save runs); the
 * server keeps its own answersHash. Never throws.
 */
export function syncDraft(opts: SaveOpts = {}): Promise<SaveOutcome> {
  const plain = !opts.email && !opts.summary;
  if (plain && waiting) return waiting;
  const p = chain.then(() => {
    if (plain) waiting = null;
    return saveOnce(opts);
  });
  if (plain) waiting = p;
  chain = p.catch(() => undefined);
  return p;
}

async function saveOnce({ email, summary }: SaveOpts): Promise<SaveOutcome> {
  for (let attempt = 0; ; attempt++) {
    const f = useFlow.getState();
    try {
      const r = await api.saveDraft({
        resumeToken: f.resumeToken,
        answers: visibleAnswers(f.answers), // answers to a branch the client turned off never leave the phone
        source: f.source,
        ...(email ? { email } : {}),
        // only the cards: the fingerprint and ticks stay on this phone
        ...(summary && f.summary ? { summary: { cards: f.summary.cards } } : {}),
      });
      // Only the server's token is kept, and only in useFlow: it is never shown or logged.
      if (r.resumeToken !== useFlow.getState().resumeToken) useFlow.getState().setResumeToken(r.resumeToken);
      if (email) useFlow.getState().setEmail(email);
      useSync.setState({ status: 'ok' });
      return { ok: true };
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(0, 'network');
      if (err.code === 'unconfigured') { // a dev build with no backend
        useSync.setState({ status: 'ok' });
        return { ok: false, error: err };
      }
      if ((err.status === 404 || err.status === 410) && f.resumeToken && attempt === 0) {
        // The server no longer has this draft (it stops opening after 7 days): start a new one with the same answers.
        // Its photos went with it.
        useFlow.getState().setResumeToken(null);
        useFlow.getState().setUploads([]);
        continue;
      }
      // the sheet reports its own errors; other saves drive the banner
      if (!email) useSync.setState({ status: isOffline(err) ? 'offline' : 'failed' });
      return { ok: false, error: err };
    }
  }
}

/** Retries a waiting save when the browser says it is back online. Returns the cleanup. */
export function syncWhenOnline(): () => void {
  const on = () => { if (useSync.getState().status !== 'ok') void syncDraft(); };
  addEventListener('online', on);
  return () => removeEventListener('online', on);
}

/** Makes sure the server has a draft (photos need its token). The token, or the error when it could not be made. */
export async function ensureDraft(): Promise<{ token: string } | { error: ApiError }> {
  const t = useFlow.getState().resumeToken;
  if (t) return { token: t };
  const r = await syncDraft();
  const now = useFlow.getState().resumeToken;
  if (now) return { token: now };
  return { error: r.ok ? new ApiError(0, 'network') : r.error };
}
