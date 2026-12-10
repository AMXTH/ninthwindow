// Talk-through for the Dev tools notes: the phone's own speech recognition turns speech into words, and the owner's
// `owner-tidy` function arranges them into a list. No audio is recorded, stored or sent: only words.
// createRecognizer mirrors the client panel's (studio repo, panel/src/speech.ts): pauses end a recognition session on
// most phones, so it restarts until the owner taps stop.

export type RecState = 'idle' | 'listening' | 'denied' | 'error';

export interface Recognizer {
  start(): void;
  stop(): void;
  supported: boolean;
}

interface Options {
  lang: string;
  /** All words since start(), finals and the current guess, joined with spaces. */
  onWords: (words: string) => void;
  onState: (state: RecState) => void;
}

// A pause or a cancelled session: carry on listening. Anything else not listed as denied stops with `error`.
const PAUSES = new Set(['no-speech', 'aborted']);
const DENIED = new Set(['not-allowed', 'service-not-allowed']);

const join = (...parts: string[]) => parts.map((p) => p.trim()).filter(Boolean).join(' ');

export function createRecognizer(opts: Options, win: Window = window): Recognizer {
  const w = win as unknown as Record<string, unknown>;
  const Ctor = (w.SpeechRecognition ?? w.webkitSpeechRecognition) as (new () => any) | undefined;
  if (typeof Ctor !== 'function') return { start() {}, stop() {}, supported: false };

  let rec: any = null;
  let wanted = false; // the client wants it listening
  let before = ''; // words from sessions before the last pause
  let session = ''; // final words of this session

  function begin() {
    try {
      rec.start();
    } catch {
      // The browser refused to start. If the client still wants to listen, say so instead of a silent "Listening…".
      if (wanted) finish('error');
    }
  }

  function finish(state: RecState) {
    wanted = false;
    before = join(before, session);
    session = '';
    opts.onState(state);
  }

  function make() {
    const r = new Ctor!();
    r.continuous = true;
    r.interimResults = true;
    r.lang = opts.lang;
    r.onresult = (ev: any) => {
      let finals = '';
      let guess = '';
      for (let i = 0; i < ev.results.length; i++) {
        const res = ev.results[i];
        const t = res[0]?.transcript ?? '';
        if (res.isFinal) finals += t;
        else guess += t;
      }
      session = finals;
      opts.onWords(join(before, finals, guess));
    };
    r.onerror = (ev: any) => {
      const code = String(ev?.error ?? '');
      if (PAUSES.has(code)) return;
      if (!wanted) return;
      finish(DENIED.has(code) ? 'denied' : 'error');
      try {
        r.abort?.();
      } catch {
        /* ignore */
      }
    };
    r.onend = () => {
      before = join(before, session);
      session = '';
      if (wanted) begin();
    };
    return r;
  }

  return {
    supported: true,
    start() {
      if (wanted) return;
      before = '';
      session = '';
      rec = rec ?? make();
      wanted = true;
      opts.onState('listening');
      begin();
    },
    stop() {
      if (!wanted) return;
      finish('idle');
      try {
        rec?.stop();
      } catch {
        /* ignore */
      }
    },
  };
}

/** Words so far, kept on the phone as they come, so a lost session or a closed app loses nothing. */
export const WORDS_KEY = 'nw-dev-words';
export const saveWords = (words: string) => {
  try { if (words) localStorage.setItem(WORDS_KEY, words); else localStorage.removeItem(WORDS_KEY); } catch { /* memory only */ }
};
export const keptWords = (): string => { try { return localStorage.getItem(WORDS_KEY) ?? ''; } catch { return ''; } };

/** The Floor's Supabase auth storage key (apps/floor/src/auth.ts): same origin, so /dev/ can use the owner's session. */
export const FLOOR_AUTH_KEY = 'nw-floor-auth';

/** The owner's access token from the Floor's saved session, or null (signed out, no session, or already expired). */
export function ownerToken(now = Date.now()): string | null {
  try {
    const s = JSON.parse(localStorage.getItem(FLOOR_AUTH_KEY) ?? 'null') as { access_token?: unknown; expires_at?: unknown } | null;
    if (!s || typeof s.access_token !== 'string' || !s.access_token) return null;
    if (typeof s.expires_at === 'number' && s.expires_at * 1000 <= now) return null;
    return s.access_token;
  } catch {
    return null;
  }
}

export type TalkItem = { text: string; kind: 'change' | 'question' };
export type TidyResult =
  | { ok: true; items: TalkItem[] }
  | { ok: false; reason: 'signed_out' | 'limit' | 'nothing' | 'failed' };

/** The tidy step: the words (and the list so far) to `owner-tidy`. Never throws; anything unexpected is 'failed'. */
export async function tidyTalk(functionsUrl: string, token: string, words: string, current: TalkItem[], doFetch: typeof fetch = fetch): Promise<TidyResult> {
  try {
    const res = await doFetch(`${functionsUrl.replace(/\/+$/, '')}/owner-tidy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ words, current }),
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 401 || res.status === 403) return { ok: false, reason: 'signed_out' };
    if (res.status === 429) return { ok: false, reason: 'limit' };
    if (res.status === 422) return { ok: false, reason: 'nothing' };
    const data = await res.json().catch(() => null) as { items?: unknown } | null;
    if (!res.ok || !Array.isArray(data?.items)) return { ok: false, reason: 'failed' };
    const items = data.items
      .filter((i): i is { text: string; kind?: unknown } => !!i && typeof (i as { text?: unknown }).text === 'string' && !!(i as { text: string }).text.trim())
      .map((i) => ({ text: i.text.trim(), kind: i.kind === 'question' ? 'question' as const : 'change' as const }));
    return items.length ? { ok: true, items } : { ok: false, reason: 'nothing' };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}
