import { create } from 'zustand';
import { api, ApiError } from './api.ts';
import { useFlow } from './state.ts';

/**
 * Keeping the server's copy of the draft in step with this phone. Answers always live in `useFlow` first; the server
 * gets them on every Next. When that fails the client carries on, a banner says the answers are safe here, and the
 * save is tried again on the next Next or when the browser comes back online.
 *
 * - `ok`: nothing waiting (or nothing to sync yet).
 * - `offline`: the last save could not reach the server (no network, or no answer in time).
 * - `failed`: the server answered with an error (rate limit, bot check); answers are still safe here.
 */
export type SyncStatus = 'ok' | 'offline' | 'failed';

export const useSync = create<{ status: SyncStatus }>(() => ({ status: 'ok' }));

let running: Promise<void> | null = null;
let again = false;

/** Saves the draft now. Calls made while a save is running are folded into one more save after it. Never throws. */
export function syncDraft(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      await saveOnce();
    } while (again);
  })().finally(() => { running = null; });
  return running;
}

async function saveOnce(): Promise<void> {
  const f = useFlow.getState();
  try {
    const r = await api.saveDraft({ resumeToken: f.resumeToken, answers: f.answers, source: f.source });
    // Only the server's token is kept, and only in useFlow: it is never shown or logged.
    if (r.resumeToken !== useFlow.getState().resumeToken) useFlow.getState().setResumeToken(r.resumeToken);
    useSync.setState({ status: 'ok' });
  } catch (e) {
    const err = e instanceof ApiError ? e : new ApiError(0, 'network');
    if (err.code === 'unconfigured') return useSync.setState({ status: 'ok' }); // a dev build with no backend
    if ((err.status === 404 || err.status === 410) && f.resumeToken) {
      // The server no longer has this draft (deleted after 7 days): start a new one with the same answers.
      // Its photos went with it.
      useFlow.getState().setResumeToken(null);
      useFlow.getState().setUploads([]);
      again = true;
      return;
    }
    const offline = err.status === 0 && (err.code === 'network' || err.code === 'timeout');
    useSync.setState({ status: offline ? 'offline' : 'failed' });
  }
}

/** Retries a waiting save when the browser says it is back online. Returns the cleanup. */
export function syncWhenOnline(): () => void {
  const on = () => { if (useSync.getState().status !== 'ok') void syncDraft(); };
  addEventListener('online', on);
  return () => removeEventListener('online', on);
}

/** Makes sure the server has a draft (photos need its token). Null when it could not be created right now. */
export async function ensureDraft(): Promise<string | null> {
  const t = useFlow.getState().resumeToken;
  if (t) return t;
  await syncDraft();
  return useFlow.getState().resumeToken;
}
