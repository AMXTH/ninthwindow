import type { Answers, PlanId, SummaryCard } from '@ninthwindow/shared';
import type { Upload } from './state.ts';

/**
 * Thin wrappers over the Supabase edge functions (supabase/functions/<name>/index.ts). Every call is a POST with
 * the publishable anon key; calls the server guards with Turnstile get a fresh token from `turnstileToken()`.
 * Errors come back as `ApiError` with the HTTP status and the server's `error` code, e.g. 404 not_found,
 * 410 expired, 409 hold_not_active / in_progress, 402 capture_failed, 429 rate_limited / no_rounds,
 * 503 capture_pending. A network failure is status 0, code `network`; no answer in time is `(0, 'timeout')`.
 */

const env = import.meta.env;
/** Where the functions live, from the build's env. Mutable so tests can point it elsewhere. */
export const apiConfig = {
  functionsUrl: env.VITE_FUNCTIONS_URL ?? '',
  anonKey: env.VITE_SUPABASE_ANON_KEY ?? '',
};
const functionsUrl = () => apiConfig.functionsUrl.replace(/\/$/, '');
const anonKey = () => apiConfig.anonKey;

/** How long to wait for a function. Summarize waits on Claude (20 s server-side), so it gets longer. */
const TIMEOUT_MS = 20_000;
const SUMMARIZE_TIMEOUT_MS = 30_000;
/** A photo is at most a few hundred KB after prepareImage, but phones on a weak signal are slow. */
const UPLOAD_TIMEOUT_MS = 60_000;

/** Cloudflare's documented always-pass test site key. Used only in dev when no key is configured. */
export const TURNSTILE_TEST_SITE_KEY = '1x00000000000000000000AA';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(`${status} ${code}`);
    this.name = 'ApiError';
  }
}

// ---------- Turnstile ----------

type TurnstileApi = {
  render(el: HTMLElement, opts: Record<string, unknown>): string;
  execute(id: string): void;
  reset(id: string): void;
};
declare global {
  interface Window { turnstile?: TurnstileApi }
}

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let scriptLoad: Promise<TurnstileApi> | null = null;
let widget: { id: string; api: TurnstileApi } | null = null;
let pending: { resolve(t: string): void; reject(e: Error): void } | null = null;
let queue: Promise<unknown> = Promise.resolve();

function siteKey(): string {
  const k = env.VITE_TURNSTILE_SITE_KEY;
  if (k) return k;
  if (env.DEV) return TURNSTILE_TEST_SITE_KEY;
  throw new ApiError(0, 'turnstile_unconfigured');
}

function loadScript(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  scriptLoad ??= new Promise<TurnstileApi>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SCRIPT;
    s.async = true;
    s.onload = () => {
      if (window.turnstile) return resolve(window.turnstile);
      scriptLoad = null; // loaded but broken (blocked or replaced): try again next time
      s.remove();
      reject(new ApiError(0, 'turnstile_unavailable'));
    };
    s.onerror = () => {
      scriptLoad = null; // offline: try again next time
      s.remove();
      reject(new ApiError(0, 'network'));
    };
    document.head.append(s);
  });
  return scriptLoad;
}

async function ensureWidget(): Promise<{ id: string; api: TurnstileApi }> {
  if (widget) return widget;
  const api = await loadScript();
  const el = document.createElement('div');
  el.className = 'nw-turnstile'; // bottom-centre; only visible if Cloudflare needs the person to interact
  document.body.append(el);
  const id = api.render(el, {
    sitekey: siteKey(),
    execution: 'execute',
    appearance: 'interaction-only',
    callback: (t: string) => { pending?.resolve(t); pending = null; },
    'error-callback': () => { pending?.reject(new ApiError(0, 'turnstile_failed')); pending = null; },
    'expired-callback': () => { pending?.reject(new ApiError(0, 'turnstile_expired')); pending = null; },
    'timeout-callback': () => { pending?.reject(new ApiError(0, 'turnstile_timeout')); pending = null; },
  });
  widget = { id, api };
  return widget;
}

/**
 * The one way to get a Turnstile token: a fresh single-use token per call, from one invisible/managed widget.
 * Calls are queued, because a widget runs one challenge at a time.
 */
export function turnstileToken(): Promise<string> {
  const next = queue.then(async () => {
    const w = await ensureWidget();
    return new Promise<string>((resolve, reject) => {
      const t = window.setTimeout(() => { pending = null; reject(new ApiError(0, 'turnstile_timeout')); }, 60_000);
      pending = {
        resolve: (v) => { window.clearTimeout(t); resolve(v); },
        reject: (e) => { window.clearTimeout(t); reject(e); },
      };
      w.api.reset(w.id);
      w.api.execute(w.id);
    });
  });
  queue = next.catch(() => undefined);
  return next;
}

// ---------- transport ----------

type CallOpts = { timeoutMs?: number; keepalive?: boolean };

function baseUrl(): string {
  const u = functionsUrl();
  if (!u) throw new ApiError(0, 'unconfigured');
  return u;
}

async function call<T>(name: string, body: Record<string, unknown>, opts: CallOpts = {}): Promise<T> {
  const url = `${baseUrl()}/${name}`;
  const anon = anonKey();
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), opts.timeoutMs ?? TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: anon, authorization: `Bearer ${anon}` },
      body: JSON.stringify(body),
      signal: abort.signal,
      keepalive: opts.keepalive,
    });
  } catch {
    throw new ApiError(0, abort.signal.aborted ? 'timeout' : 'network');
  } finally {
    clearTimeout(timer);
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: unknown }) | null;
  if (!res.ok) throw new ApiError(res.status, typeof data?.error === 'string' ? data.error : 'http_error');
  return data as T;
}

/** A call the server guards with Turnstile. Checks the configuration first, so no challenge runs for nothing. */
const guarded = async <T>(name: string, body: Record<string, unknown>, opts?: CallOpts) => {
  baseUrl();
  // With no connection, Turnstile would fail (or wait 60 s) before the request is even tried: say so at once.
  if (navigator.onLine === false) throw new ApiError(0, 'network');
  return call<T>(name, { ...body, turnstile: await turnstileToken() }, opts);
};

// ---------- shapes ----------

export type SavedSummary = { cards: SummaryCard[] };
export type DraftInput = {
  resumeToken?: string | null;
  answers: Answers;
  /** Send only to change it; `null` clears it. Uploads are server-owned and never sent. */
  summary?: SavedSummary | null;
  plan?: PlanId | null;
  email?: string;
  source?: string | null;
};
/** A resumed draft. `uploads` is adapted from the server's list of paths to the same shape as `useFlow.uploads`. */
export type Draft = { answers: Answers; uploads: Upload[]; summary: SavedSummary | null; plan: PlanId | null; expiresAt: string };
type RawDraft = Omit<Draft, 'uploads'> & { uploads?: unknown };
/** The visit kinds the client may record (track/index.ts CLIENT_KINDS; 'paid' is the webhook's alone). */
export type TrackKind = 'open' | 'start' | 'save' | 'summary' | 'checkout';
export type SummaryResult = { cards: SummaryCard[]; roundsLeft: number; fallback: boolean };
/** Today's prices from the `prices` function: exactly what checkout will charge (cents; hold = total − fee). */
export type SeenQuote = { tier: Prices['tier']; feeCents: number; totalCents: number };
export type Prices = { tier: 'founding' | 'standard'; feeCents: number; plans: Partial<Record<PlanId, { totalCents: number; holdCents: number }>>;
  /** The owner has order-update texts switched on: Plan then offers the opt-in. */
  smsEnabled?: boolean };
export type Stage = 'submitted' | 'brief' | 'approved' | 'building' | 'testing' | 'delivered' | 'complete' | 'declined' | 'full_build';
/** A Path 2 job's state (path2_jobs): offered with the brief, then queued or awaiting the first half, in progress, the
 * halfway check (awaiting_second), finishing once the second half is paid, then complete; or stopped by the client at any
 * point after the start (in_progress, awaiting_second or finishing). */
export type Path2State = 'offered' | 'queued' | 'awaiting_first' | 'in_progress' | 'awaiting_second' | 'finishing' | 'complete' | 'stopped';
/** The owner's halfway check: a working preview of the partial build, what is built and what is left. */
export type Path2Halfway = { previewUrl: string; done: string[]; left: string[] };
/**
 * The brief's quoted option, frozen when the brief was sent. kind full: the client's whole idea (a trimmed brief);
 * recommended: the brief plus our suggestions (`items`, which may hold **bold**). lines: the price lines ("Label: $x.xx"),
 * the Total line last; diy: the do-it-yourself comparison, one line each; eta: the estimated finish (YYYY-MM-DD, Eastern); payUrl: the
 * Checkout page for the half now due, while it is open. halfway: the halfway check, from awaiting_second on (null before,
 * or on a job from before the check); appUrl: the finished app, once complete; stoppedFrom: where the client stopped the
 * build, once stopped. These may be missing from an older server.
 */
export type Path2View = {
  kind: 'full' | 'recommended'; state: Path2State; totalCents: number; halfCents: number; items: string[]; lines: string[];
  diy: string[]; eta: string | null; payUrl: string | null; halfway?: Path2Halfway | null; appUrl?: string | null;
  stoppedFrom?: Path2State | null;
};
/** order-full: awaiting_first comes with the first half's Checkout page, awaiting_second with the second half's (null when it cannot be made just now); queued with the eta. */
export type FullChoice = { state: Path2State; payUrl?: string | null; eta?: string | null };
export type PaymentState =
  | 'fee_paid' | 'held' | 'hold_failed' | 'capturing' | 'captured' | 'releasing' | 'released' | 'hold_expired';
export type OrderView = {
  number: number;
  firstName: string;
  stage: Stage;
  paymentState: PaymentState | null;
  plan: PlanId;
  feeCents: number;
  holdCents: number;
  holdExpiresAt: string | null;
  /** When the order was made (ISO): the brief is due 24 hours later. */
  createdAt: string | null;
  summary: SummaryCard[];
  /** False when a failed hold has no intent to confirm (no saved card): the owner follows up. Missing means true. */
  confirmable?: boolean;
  /** The current brief: its text (null for an uploaded PDF) and a 10-minute signed link to the PDF. */
  brief?: {
    markdown: string | null; pdfUrl: string; mockups?: { url: string; alt: string }[]; headline?: string | null;
    /** The quoted bigger version's 2 preview pictures (owner 2026-12-17): both or none. */
    fullMockups?: { url: string; alt: string }[];
  };
  /** The first paragraph of the owner's brief (at most 200 characters); null for a PDF-only brief or an older server. */
  briefGist?: string | null;
  /** The Clickable preview, once the owner has sent a brief carrying it (https only); null or missing: none. */
  sketchUrl?: string | null;
  /** The Clickable preview add-on as paid, in cents; null or missing: not bought (or an older server). */
  previewCents?: number | null;
  /** owed: the preview's charge is being refunded (no sketch was sent); refunded: it was. */
  previewRefund?: 'owed' | 'refunded' | null;
  /** Kept for one release (the older answer); `brief.pdfUrl` replaces it. */
  briefUrl?: string;
  /** Brief changes used, of briefChangesMax. Missing on an older server. */
  briefChanges?: number;
  briefChangesMax?: number;
  /** The links the client added (https only). Missing on an older server: treated as none. */
  refLinks?: { url: string; note: string }[];
  /** How many photos the client added. */
  photos?: number;
  /** The hold ran out and the one second chance is open until then (ISO): Confirm your card places a new hold. */
  secondChanceUntil?: string | null;
  /** The order closed as brief-only (the hold ran out and was not confirmed again): the client keeps the brief. */
  closedBriefOnly?: boolean;
  /** Past Approved (order path): the delivered app's address, null until there is one. */
  appUrl?: string | null;
  /** Delivered only: rounds left now, the most (per day for a 30-day plan), and whether the max counts per day. */
  roundsLeft?: number | null;
  roundsMax?: number | null;
  perDay?: boolean | null;
  /** When the plan ends (ISO), and whether its clock waits while rounds are with us. */
  planEndsAt?: string | null;
  paused?: boolean;
  /** The job is closing: no more rounds, no Connect my app. */
  closing?: boolean;
  rounds?: OrderRound[];
  /** The handover is hosted by us until then (ISO). */
  hostedUntil?: string | null;
  /** Complete: a 10-minute signed link to the app's zip, while it is hosted. */
  downloadUrl?: string | null;
  /** The brief's quoted full or recommended version; null or missing: none (the $39 version and No thanks only). */
  path2?: Path2View | null;
};
export type RoundStatus = 'queued' | 'building' | 'testing' | 'delivered' | 'returned';
export type OrderRound = { number: number; status: RoundStatus; dueAt: string | null };
/** order-app connect: a 6-character pairing code for the notes panel, valid 10 minutes (409 wrong_stage, 429 rate_limited, 503 try_again). */
export type PairCode = { code: string; expiresAt: string };
export type OrderAction = { stage: Stage; paymentState: PaymentState | null };

// ---------- the API ----------

export const api = {
  saveDraft(d: DraftInput): Promise<{ resumeToken: string; expiresAt: string }> {
    const { resumeToken, ...rest } = d;
    return guarded('draft-save', resumeToken ? { resumeToken, ...rest } : rest);
  },
  async resumeDraft(resumeToken: string): Promise<Draft> {
    const d = await call<RawDraft>('draft-resume', { resumeToken });
    // draft-resume sends the stored list, [{ path }] (claim_upload_slots); a bare path string is accepted too.
    const paths = Array.isArray(d.uploads)
      ? d.uploads.map((u) => (typeof u === 'string' ? u : (u as { path?: unknown } | null)?.path))
        .filter((p): p is string => typeof p === 'string')
      : [];
    return { ...d, uploads: paths.map((path) => ({ path })) };
  },
  uploadUrls: (resumeToken: string, count: number) =>
    guarded<{ urls: { path: string; signedUrl: string }[] }>('upload-url', { resumeToken, count }),
  /** Takes a reference photo off the draft and deletes it from storage. The resume token is the credential: no Turnstile. */
  removeUpload: (resumeToken: string, path: string) => call<{ removed: boolean }>('upload-remove', { resumeToken, path }),
  /**
   * Sends a prepared JPEG to a signed upload URL from `uploadUrls`: a PUT of the raw bytes with content-type image/jpeg,
   * which Supabase Storage accepts the same as supabase-js `uploadToSignedUrl` (no overwrite: x-upsert false).
   */
  async putUpload(signedUrl: string, blob: Blob): Promise<void> {
    const anon = anonKey();
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), UPLOAD_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(signedUrl, {
        method: 'PUT',
        headers: { 'content-type': 'image/jpeg', 'x-upsert': 'false', apikey: anon, authorization: `Bearer ${anon}` },
        body: blob,
        signal: abort.signal,
      });
    } catch {
      throw new ApiError(0, abort.signal.aborted ? 'timeout' : 'network');
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) throw new ApiError(res.status, 'upload_failed');
  },
  /** `key` (rewrite only): update just that card; the server leaves every other card as stored. */
  summarize: (resumeToken: string, mode: 'initial' | 'rewrite', key?: string) =>
    guarded<SummaryResult>('summarize', { resumeToken, mode, ...(key === undefined ? {} : { key }) }, { timeoutMs: SUMMARIZE_TIMEOUT_MS }),
  /** `quote` is what the client was shown for this plan (from `prices`): checkout answers 409 price_changed, and
   * makes no payment page, when today's price differs. */
  checkout: (c: { resumeToken: string; plan: PlanId; email: string; firstName: string; quote: SeenQuote; phone?: string; smsConsent?: boolean }) => guarded<{ url: string }>('checkout', c),
  /** Public and rate-limited: no Turnstile. */
  prices: () => call<Prices>('prices', {}),
  /** The order page token for a paid Checkout Session (Stripe's return link), once the webhook has made the order:
   * 404 not_yet before that, 410 expired 2 hours after the order was made. The session id is the credential: no Turnstile. */
  orderLink: (sessionId: string) => call<{ orderToken: string }>('order-link', { sessionId }),
  // The order token is the credential for these: no Turnstile.
  viewOrder: (orderToken: string) => call<OrderView>('order-view', { orderToken }),
  approveOrder: (orderToken: string) => call<OrderAction>('order-approve', { orderToken }),
  declineOrder: (orderToken: string) => call<OrderAction>('order-decline', { orderToken }),
  /** Build the full (or recommended) version: 409 wrong_stage / no_offer, or busy while the $39 approval is being
   * charged. Also asks again for the first half's page. */
  chooseFull: (orderToken: string) => call<FullChoice>('order-full', { orderToken }),
  /** Stop the full build at any point after the start (in_progress, awaiting_second or finishing) and take what's built.
   * `from` is the state the page showed: 409 changed when the job has moved on since (the second half just paid, say),
   * so the page refreshes before the client decides again; 409 wrong_state before the start or once it has ended. */
  stopFull: (orderToken: string, from: Path2State) => call<{ state: 'stopped' }>('order-full', { orderToken, action: 'stop', from }),
  holdConfirm: (orderToken: string) => call<{ clientSecret: string; paymentMethod: string | null }>('hold-confirm', { orderToken }),
  /** Connect my app, and Install: a fresh pairing code. */
  connectApp: (orderToken: string) => call<PairCode>('order-app', { orderToken, action: 'connect' }),
  /** I'm happy: finish my app. Closes the job (409 wrong_stage unless delivered). */
  finishApp: (orderToken: string) => call<{ closing: true }>('order-app', { orderToken, action: 'finish' }),
  /** Funnel counter for the owner. Fire-and-forget: returns at once, never throws, never needs awaiting. */
  track(kind: TrackKind, source?: string | null): void {
    try {
      call('track', source ? { kind, source } : { kind }, { keepalive: true }).catch(() => {});
    } catch { /* never let a counter break the page */ }
  },
};
