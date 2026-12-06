import type { Answers, PlanId, SummaryCard } from '@ninthwindow/shared';

/**
 * Thin wrappers over the Supabase edge functions (supabase/functions/<name>/index.ts). Every call is a POST with
 * the publishable anon key; calls the server guards with Turnstile get a fresh token from `turnstileToken()`.
 * Errors come back as `ApiError` with the HTTP status and the server's `error` code, e.g. 404 not_found,
 * 410 expired, 409 hold_not_active / in_progress, 402 capture_failed, 429 rate_limited / no_rounds,
 * 503 capture_pending. A network failure is status 0, code `network`.
 */

const env = import.meta.env;
const FUNCTIONS_URL = (env.VITE_FUNCTIONS_URL ?? '').replace(/\/$/, '');
const ANON_KEY = env.VITE_SUPABASE_ANON_KEY ?? '';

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
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new ApiError(0, 'turnstile_unavailable')));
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

async function call<T>(name: string, body: Record<string, unknown>): Promise<T> {
  if (!FUNCTIONS_URL) throw new ApiError(0, 'unconfigured');
  let res: Response;
  try {
    res = await fetch(`${FUNCTIONS_URL}/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: ANON_KEY, authorization: `Bearer ${ANON_KEY}` },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'network');
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: unknown }) | null;
  if (!res.ok) throw new ApiError(res.status, typeof data?.error === 'string' ? data.error : 'http_error');
  return data as T;
}

const guarded = async <T>(name: string, body: Record<string, unknown>) => call<T>(name, { ...body, turnstile: await turnstileToken() });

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
export type Draft = { answers: Answers; uploads: string[]; summary: SavedSummary | null; plan: PlanId | null; expiresAt: string };
export type SummaryResult = { cards: SummaryCard[]; roundsLeft: number; fallback: boolean };
export type Stage = 'submitted' | 'brief' | 'approved' | 'building' | 'testing' | 'delivered' | 'complete' | 'declined';
export type PaymentState =
  | 'fee_paid' | 'hold_pending' | 'held' | 'hold_failed' | 'capturing' | 'captured' | 'releasing' | 'released' | 'hold_expired';
export type OrderView = {
  number: number;
  firstName: string;
  stage: Stage;
  paymentState: PaymentState | null;
  plan: PlanId;
  feeCents: number;
  holdCents: number;
  holdExpiresAt: string | null;
  summary: SummaryCard[];
  briefUrl?: string;
};
export type OrderAction = { stage: Stage; paymentState: PaymentState | null };

// ---------- the API ----------

export const api = {
  saveDraft(d: DraftInput): Promise<{ resumeToken: string; expiresAt: string }> {
    const { resumeToken, ...rest } = d;
    return guarded('draft-save', resumeToken ? { resumeToken, ...rest } : rest);
  },
  resumeDraft: (resumeToken: string) => call<Draft>('draft-resume', { resumeToken }),
  uploadUrls: (resumeToken: string, count: number) =>
    guarded<{ urls: { path: string; signedUrl: string }[] }>('upload-url', { resumeToken, count }),
  summarize: (resumeToken: string, mode: 'initial' | 'rewrite') => guarded<SummaryResult>('summarize', { resumeToken, mode }),
  checkout: (c: { resumeToken: string; plan: PlanId; email: string; firstName: string }) => guarded<{ url: string }>('checkout', c),
  // The order token is the credential for these: no Turnstile.
  viewOrder: (orderToken: string) => call<OrderView>('order-view', { orderToken }),
  approveOrder: (orderToken: string) => call<OrderAction>('order-approve', { orderToken }),
  declineOrder: (orderToken: string) => call<OrderAction>('order-decline', { orderToken }),
  holdConfirm: (orderToken: string) => call<{ clientSecret: string; paymentMethod: string | null }>('hold-confirm', { orderToken }),
};
