import { accessToken, config, signOut, NOT_OWNER, SIGNED_OUT } from './auth.ts';

/**
 * Calls an owner function (supabase/functions/owner-*) as the signed-in owner: a POST (unless `init.method` says
 * otherwise) with the session's bearer token. JSON bodies given as a string get `content-type: application/json`; a
 * FormData body (a PDF upload) sets its own. Answers the parsed JSON.
 *
 * 401 (signed out, expired) and 403 (not the owner) sign out on this phone, which shows the sign-in screen and keeps
 * the address, so the owner comes back to the same screen (Review Focus 1). Every failure throws `OwnerError` with the
 * HTTP status and the server's `error` code; a network failure is status 0, `network`, and no answer in time (or an
 * aborted signal) `timeout`. A 2xx whose body is not JSON is `bad_response`. Where there are plain words for the owner,
 * they are the error's message.
 *
 * How long to wait: the caller's own `init.signal` if given; else `timeoutMs`; else 20 s, or 2 minutes for a FormData
 * body (the brief PDF upload, up to 8 MB on a phone's signal). The limit covers reading the answer too.
 */
export class OwnerError extends Error {
  /** True when the message is plain words for the owner (not the bare "<status> <code>"). */
  readonly plain: boolean;
  constructor(readonly status: number, readonly code: string, words?: string) {
    super(words ?? `${status} ${code}`);
    this.name = 'OwnerError';
    this.plain = words !== undefined;
  }
}

const TIMEOUT_MS = 20_000;
const UPLOAD_TIMEOUT_MS = 120_000;
const TOO_SLOW = 'The server took too long to answer. Try again.';

export async function ownerFetch<T = unknown>(path: string, { timeoutMs, ...init }: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const token = await accessToken();
  if (!token) {
    await signOut(SIGNED_OUT);
    throw new OwnerError(401, 'signed_out');
  }
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${token}`);
  headers.set('apikey', config.anonKey);
  if (typeof init.body === 'string' && !headers.has('content-type')) headers.set('content-type', 'application/json');

  const signal = init.signal ?? AbortSignal.timeout(timeoutMs ?? (init.body instanceof FormData ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS));
  let res: Response;
  try {
    res = await fetch(`${config.functionsUrl}/${path.replace(/^\/+/, '')}`, { method: 'POST', ...init, headers, signal });
  } catch {
    throw signal.aborted ? new OwnerError(0, 'timeout', TOO_SLOW) : new OwnerError(0, 'network', 'No connection. Check your signal and try again.');
  }
  let data: (T & { error?: unknown }) | null = null;
  try {
    data = (await res.json()) as T & { error?: unknown };
  } catch {
    if (signal.aborted) throw new OwnerError(0, 'timeout', TOO_SLOW);
    // an error status without a JSON body is still that error; a success must have a JSON answer
    if (res.ok) throw new OwnerError(res.status, 'bad_response', "The server's answer didn't make sense. Try again.");
  }
  const code = typeof data?.error === 'string' ? data.error : 'http_error';
  if (res.status === 401 || res.status === 403) {
    await signOut(res.status === 403 ? NOT_OWNER : SIGNED_OUT);
    throw new OwnerError(res.status, code);
  }
  if (!res.ok) throw new OwnerError(res.status, code);
  return data as T;
}

// ---------- what the owner functions answer (supabase/functions/owner-*) ----------

export type Stage = 'submitted' | 'brief' | 'approved' | 'building' | 'testing' | 'delivered' | 'complete' | 'declined';
export type PaymentState =
  | 'fee_paid' | 'held' | 'hold_failed' | 'capturing' | 'captured' | 'releasing' | 'released' | 'hold_expired';

/** owner-floor */
export type FloorView = {
  briefsOwed: number;
  nextDue: { orderId: string; number: number; firstName: string; dueAt: string } | null;
  line: Record<Stage, number>;
  needsYou: { id: number; kind: string; orderId: string | null; number: number | null; title: string; createdAt: string; priority: number }[];
  /** Key dates within 5 days of expiring, or past. They are not alerts: they leave when the date is edited or removed. */
  keys: { key: string; label: string; expires: string; doc: string; daysLeft: number }[];
};

/** owner-order { list: true } */
export type OrderRow = {
  id: string; number: number; firstName: string; plan: string; stage: Stage; paymentState: PaymentState | null;
  nextDeadline: { kind: 'brief_due' | 'hold_ends'; at: string | null } | null;
};

/** owner-order { orderId } */
export type OwnerOrder = {
  order: {
    id: string; number: number; firstName: string; plan: string; stage: Stage; paymentState: PaymentState | null;
    feeCents: number; holdCents: number; holdExpiresAt: string | null; createdAt: string | null; dueAt: string | null;
    briefVersion: number; briefChanges: number;
    /** The end of the client's one second chance to confirm their card (spec §13), or null when none was opened. */
    secondChanceUntil: string | null;
  };
  summary: { key: string; title: string; text: string; flagged: boolean; note: string }[];
  refLinks: { url: string; note: string }[];
  photos: { url: string }[];
  briefs: { version: number; markdown: string | null; pdfUrl: string | null; counted: boolean; createdAt: string }[];
  timeline: { kind: string; at: string; text: string }[];
  /** The latest build of this order (owner-build starts and stops them), or null when none has run. */
  build: {
    id: number; status: string; kind: string; startedBy: string | null; previewUrl: string | null;
    startedAt: string | null; finishedAt: string | null; summary: string | null;
  } | null;
  buildPlan: string | null;
  /** The last good preview of the app, kept when a later build fails or is stopped. */
  previewUrl: string | null;
  appSlug: string | null;
  buildDueAt: string | null;
  approvedAt: string | null;
  /** Hours after approval when the build starts by itself, or null when that is off. */
  autoBuildHours: number | null;
  /** Only when asked with reveal: true. */
  contact?: { email: string | null; phone: string | null };
};

/** owner-brief */
export type BriefAnswer = { outcome: 'sent' | 'updated'; version: number; changes: number; emailed: boolean; texted: boolean };

export type KeyDate = { key: string; label: string; expires: string; doc: string };
/** owner-settings */
export type OwnerSettings = {
  smsEnabled: boolean; keyDates: KeyDate[]; alertSounds: Partial<Record<string, string>>; briefHours: number; idleMinutes?: number;
  /** Plan 3a-2: hours before a checked handover sends by itself (1-47), and the handover email's optional block. */
  handoverAutoHours?: number; handoverExtra?: string;
};
