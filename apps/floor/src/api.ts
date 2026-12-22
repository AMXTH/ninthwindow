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

export type Stage = 'submitted' | 'brief' | 'approved' | 'full_build' | 'building' | 'testing' | 'delivered' | 'complete' | 'declined';
export type PaymentState =
  | 'fee_paid' | 'held' | 'hold_failed' | 'capturing' | 'captured' | 'releasing' | 'released' | 'hold_expired' | 'refunding' | 'refunded';

export type RoundStatus = 'queued' | 'building' | 'testing' | 'delivered' | 'returned';
/** One line of a round (owner-order). `ruling` is the owner's call on a flagged line; `reason` is why it was flagged. */
export type RoundNote = {
  id: number; text: string; kind: 'change' | 'question'; tag: string | null; flagged: boolean; reason: string | null;
  ruling: 'struck' | 'let_through' | null; rulingReason: string | null; photoUrl: string | null;
};
export type Round = {
  id: number; number: number; status: RoundStatus; sentAt: string; dueAt: string | null; deliveredAt: string | null;
  rawWords: string | null; notes: RoundNote[];
};
/** The Builds and Changes queues on the Floor (owner-floor). autoStartsAt is null when auto-start is off or does not apply. */
export type BuildQueueRow = { orderId: string; number: number; firstName: string; dueAt: string | null; autoStartsAt: string | null };
export type ChangeQueueRow = {
  orderId: string; number: number; firstName: string; round: number; status: RoundStatus; dueAt: string | null; autoStartsAt: string | null;
};

/** owner-floor */
export type FloorView = {
  briefsOwed: number;
  nextDue: { orderId: string; number: number; firstName: string; dueAt: string } | null;
  line: Record<Stage, number>;
  needsYou: { id: number; kind: string; orderId: string | null; number: number | null; title: string; createdAt: string; priority: number }[];
  /** Key dates within 5 days of expiring, or past. They are not alerts: they leave when the date is edited or removed. */
  keys: { key: string; label: string; expires: string; doc: string; daysLeft: number }[];
  queues?: { builds: BuildQueueRow[]; changes: ChangeQueueRow[] };
};

/** owner-order { list: true } */
export type OrderRow = {
  id: string; number: number; firstName: string; plan: string; stage: Stage; paymentState: PaymentState | null;
  nextDeadline: { kind: 'brief_due' | 'hold_ends'; at: string | null } | null;
  /** A delivered order's open round, for the row's badge. */
  round?: { number: number; status: RoundStatus };
  /** The job is closed (the handover is waiting or running). */
  closing?: boolean;
};

/** owner-client { search }: a person, their orders and any answers they saved but never paid for. */
export type ClientFound = {
  firstName: string; email: string | null; phone: string | null;
  orders: { id: string; number: number; stage: Stage; createdAt: string; erased: boolean; canErase: boolean }[];
  drafts: { id: string; createdAt: string }[];
};
type ClientAsked = {
  email: string | null; phone: string | null; createdAt: string | null; source: string | null; answers: unknown;
  summary: { title: string; text: string; note: string }[]; links: { url: string; note: string }[];
  /** Signed links, good for minutes. `missing`: files the server could not link. */
  photos: string[]; missing: number;
};
export type ClientExportDraft = ClientAsked;
export type ClientExportOrder = ClientAsked & {
  number: number; firstName: string | null; textsAgreedAt: string | null; plan: string | null; stage: Stage; paymentState: string | null;
  feeCents: number | null; holdCents: number | null; totalCents: number | null;
  approvedAt: string | null; deliveredAt: string | null; hostedUntil: string | null; appUrl: string | null;
  briefs: { version: number; createdAt: string; markdown: string | null; pdfUrl: string | null }[];
  drafts: { n: number; createdAt: string; brief: string }[]; buildPlan: string | null;
  quote: { items: string[]; totalCents: number; state: string } | null;
  rounds: { number: number; sentAt: string; rawWords: string | null; notes: { text: string; photoUrl: string | null }[] }[];
  builds: { at: string; summary: string }[];
};
/** owner-client { export } */
export type ClientExport = { orders: ClientExportOrder[]; drafts: ClientExportDraft[] };

export type DraftStatus = 'queued' | 'running' | 'ready' | 'failed';
/** One of Claude's drafts of an order's brief (owner-order, plan 3a-3). */
export type BriefDraft = {
  id: number; n: number; status: DraftStatus; fit: 'fits' | 'trimmed' | null; fitNote: string | null; title: string | null;
  brief: string | null; buildPlan: string | null; ownerNote: string | null; createdAt: string;
  /** Plan 4a: the hours estimate for the quoted job and the suggestions (null on drafts made before). */
  estimateHours?: number | null; suggestions?: string[] | null;
  /** Brief mockups: the draft's mockup (null until one was started; absent from an older server). Once ready, 10-minute
   * signed URLs for the phone shots and the robot's designed PDF (pages 1-5); screens names each shot (its alt text). */
  mockup?: DraftMockup | null;
};
export type DraftMockup = {
  status: 'running' | 'ready' | 'failed'; shots: string[]; pdfUrl: string | null; screens: string[];
  /** The quoted bigger version's 2 preview pictures and their screen names (owner 2026-12-17); absent from an older server. */
  fullShots?: string[]; fullScreens?: string[];
};

export type Path2State = 'offered' | 'queued' | 'awaiting_first' | 'in_progress' | 'awaiting_second' | 'finishing' | 'complete'
  | 'stopped' | 'cancelled';
/**
 * Plan 4a: the order's full (Path 2) build: the quote frozen at Send brief, its queue state and the two half payments.
 * halfway: the halfway check the owner sent (null before it); appUrl and deliveredAt: the finished app; stoppedAt and
 * stoppedFrom: when the client stopped the build, and the state they stopped at (in_progress, awaiting_second or finishing).
 */
export type OwnerPath2 = {
  state: Path2State; kind: 'full' | 'recommended'; items: string[]; hours: number; claudeCents: number; hostingCents: number;
  totalCents: number; halfCents: number; lines: string[]; eta: string | null; firstPaidAt: string | null; secondPaidAt: string | null;
  halfway?: { previewUrl: string; done: string[]; left: string[]; at: string | null } | null;
  appUrl?: string | null; deliveredAt?: string | null; stoppedAt?: string | null;
  stoppedFrom?: 'in_progress' | 'awaiting_second' | 'finishing' | null;
  /** 0043: what the full version adds to the brief's first version (the robot's "Full version: also build"). */
  alsoBuild?: string[];
  /** 0043: the robot's latest head start on the full version, or null when none ran. Absent from an older server. */
  headStart?: Path2HeadStart | null;
};
/**
 * The robot's head start (0043): a robot build of the full version once the first half is paid (or the owner's Robot
 * head start). count: head starts in all (at most 3). prefill: the halfway check filled from it once it is ok.
 */
export type Path2HeadStart = {
  id: number; status: string; startedBy: string | null; previewUrl: string | null; summary: string | null;
  startedAt: string | null; finishedAt: string | null; count: number;
  /** 0044: the robot's full-version report (what it built, what it left and why, its halfway note); null or absent from
   * an older robot or server. */
  report?: { built: string[]; left: string[]; note: string | null } | null;
  prefill: { previewUrl: string; done: string[]; left: string[] } | null;
};
/**
 * What a new quote is priced with (owner settings: the rate past the base, the margin, and each version's base price and
 * the hours it covers), and the jobs in progress against the slots.
 */
export type Path2Settings = {
  rateCents: number; marginPct: number; baseCents: number; baseHours: number; recBaseCents: number; recBaseHours: number;
  paused: boolean; slots: number; busy: number;
};

/**
 * The owner's phone check of a robot build (0049): what to go through on a real phone, what is ticked, and what the studio's
 * tester and glitch checks found (null on a build from before them).
 */
export type OwnerPhoneCheck = {
  buildId: number; ticks: string[]; items: { id: string; text: string; serious: boolean }[];
  quality: { tested: boolean; rounds: number; tried: string[]; faults: { severity: 'serious' | 'minor'; where: string; what: string }[] } | null;
};

/** owner-order { orderId } */
export type OwnerOrder = {
  order: {
    id: string; number: number; firstName: string; plan: string; stage: Stage; paymentState: PaymentState | null;
    feeCents: number; holdCents: number; holdExpiresAt: string | null; createdAt: string | null; dueAt: string | null;
    briefVersion: number; briefChanges: number;
    /** The end of the client's one second chance to confirm their card (spec §13), or null when none was opened. */
    secondChanceUntil: string | null;
    /** The brief fee has its own payment, so "Refund the brief fee too" can be offered. */
    hasFeeIntent?: boolean;
  };
  summary: { key: string; title: string; text: string; flagged: boolean; note: string }[];
  refLinks: { url: string; note: string }[];
  photos: { url: string }[];
  /** Plan 3a-3: the draft a version was sent from, and whether it is an example brief for Claude. */
  briefs: {
    version: number; markdown: string | null; pdfUrl: string | null; counted: boolean; createdAt: string;
    draftId?: number | null; example?: boolean;
  }[];
  timeline: { kind: string; at: string; text: string }[];
  /** The latest build of this order, sketches aside (owner-build starts and stops them), or null when none has run. */
  build: {
    id: number; status: string; kind: string; startedBy: string | null; previewUrl: string | null;
    startedAt: string | null; finishedAt: string | null; summary: string | null;
  } | null;
  /** Sketch builds, newest first. */
  sketches?: { id: number; status: string; createdAt: string | null }[];
  buildPlan: string | null;
  /** 0049: the phone check of the build that goes to the client next; null when the robot built none, absent from an older server. */
  phoneCheck?: OwnerPhoneCheck | null;
  /** The last good preview of the app, kept when a later build fails or is stopped. */
  previewUrl: string | null;
  appSlug: string | null;
  buildDueAt: string | null;
  approvedAt: string | null;
  /** Hours after approval when the build starts by itself, or null when that is off. */
  autoBuildHours: number | null;
  /** The order path (Plan 3a-2). Absent from an older server's answer. */
  rounds?: Round[];
  roundsLeft?: { left: number; perDay: boolean; open: boolean; reason: string | null };
  planEndsAt?: string | null;
  pausedAt?: string | null;
  closingAt?: string | null;
  /** How many of the client's phones are paired to the notes panel. */
  keysActive?: number;
  test?: boolean;
  /** Null until the handover is ready (Close job, then the robot's build and check). */
  handover?: { readyAt: string; autoSendAt: string | null; sentAt: string | null; zipPath: string | null; finalUrl: string | null;
    /** What the zip holds, oldest first: the first build and each delivered round's version. */
    versions?: { tag: string; kind: 'first' | 'round'; round: number | null; deliveredAt: string | null }[];
  } | null;
  /** Plan 3a-3: Claude's drafts of the brief and build plan, newest first (at most 5). Absent from an older server. */
  drafts?: BriefDraft[];
  /** The client bought the Clickable preview. */
  addPreview?: boolean;
  /** The latest ok sketch's link. */
  sketchUrl?: string | null;
  /** The $20 preview: owed back to the client (a decline after paying for it), refunded, or null. */
  previewRefund?: 'owed' | 'refunded' | null;
  /** Only when asked with reveal: true. */
  contact?: { email: string | null; phone: string | null };
  /** Plan 4a: the full build's job (null when none) and the Path 2 settings. Absent from an older server. */
  path2?: OwnerPath2 | null;
  path2Settings?: Path2Settings;
};

/** owner-brief */
export type BriefAnswer = {
  outcome: 'sent' | 'updated'; version: number; changes: number; emailed: boolean; texted: boolean;
  /** Plan 3a-3: present when a buildPlan was sent; false when the brief went out but the plan wasn't saved. */
  planSaved?: boolean;
};
/** owner-brief { preview: true } (Preview PDF): the PDF a send would make now, and why it would go plain. */
export type BriefPreviewAnswer = {
  pdfBase64: string; designed: boolean;
  plainWhy?: 'old_plan' | 'hold' | 'no_draft' | 'no_mockup' | 'mockup_running' | 'mockup_failed' | 'edited' | 'failed';
};
/** owner-order { action: 'redraft' } */
export type RedraftAnswer = { draftId: number };
/** owner-order { action: 'mockup' } (Try the mockup again) */
export type MockupAnswer = { buildId: number; draftId: number };

export type KeyDate = { key: string; label: string; expires: string; doc: string };
/** owner-settings */
export type OwnerSettings = {
  smsEnabled: boolean; keyDates: KeyDate[]; alertSounds: Partial<Record<string, string>>; briefHours: number; idleMinutes?: number;
  /** Plan 3a-2: hours before a checked handover sends by itself (1-47), and the handover email's optional block. */
  handoverAutoHours?: number; handoverExtra?: string;
  /** Plan 4a: hours after a draft is ready before its brief goes out by itself (1-23, default 3). */
  briefAutoHours?: number;
  /** AI spend warnings: the Console's monthly spend limit in whole dollars (1-10000), null = warnings off; and this UTC
   * month's spend so far, our own estimate (read only; null when it could not be read). */
  aiMonthlyLimitUsd?: number | null;
  aiSpendMonthUsd?: number | null;
  /**
   * Plan 4a: the full version's rate (cents an hour past the base), margin %, the full and recommended versions' base
   * (cents, 0-100000) and the hours each covers (0-20), jobs at once (1-5), the owner's hours a week (1-60), pause.
   */
  path2?: {
    rateCents: number; marginPct: number; baseCents: number; baseHours: number; recBaseCents: number; recBaseHours: number;
    slots: number; weeklyHours: number; paused: boolean;
  };
};
/** owner-build { action: 'sketch' } (Make preview, plan 3a-3 §5) */
export type SketchAnswer = { buildId: number };
/** owner-order { action: 'example' } (Use as example, plan 3a-3 §4) */
export type ExampleAnswer = { briefVersion: number; example: boolean };
