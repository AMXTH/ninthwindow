import { useCallback, useEffect, useRef, useState } from 'react';
import { PLAN_NAME, type PlanId } from '@ninthwindow/shared';
import { ownerFetch, OwnerError } from '../api.ts';
import type { Route } from '../router.ts';
import { STAGE_STYLE, STAGE_WORDS } from './stages.ts';

export { STAGE_WORDS };

/** '$15', '$84.50' (amounts always come from the order). */
export const dollars = (cents: number) => `$${cents % 100 === 0 ? cents / 100 : (cents / 100).toFixed(2)}`;

/** The business's time zone: the Floor shows every date and time in Eastern, wherever the phone is. Times say "ET". */
export const TIME_ZONE = 'America/New_York';
const parts = (iso: string, o: Intl.DateTimeFormatOptions) =>
  Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, ...o }).formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
/** 'Thu 10 Dec' (Eastern) */
export const shortDate = (iso: string) => {
  const p = parts(iso, { weekday: 'short', day: 'numeric', month: 'short' });
  return `${p.weekday} ${p.day} ${p.month}`;
};
/** 'Saturday, 6 Dec' (Eastern) */
export const longDay = (iso: string) => {
  const p = parts(iso, { weekday: 'long', day: 'numeric', month: 'short' });
  return `${p.weekday}, ${p.day} ${p.month}`;
};
/** 'Thu 10 Dec, 2:05 pm ET': the same words a client's email uses for a deadline. */
export const stamp = (iso: string) => {
  const p = parts(iso, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
  return `${p.weekday} ${p.day} ${p.month}, ${p.hour}:${p.minute} ${String(p.dayPeriod).toLowerCase()} ET`;
};
/** '4:05 pm ET' when `iso` is still today (Eastern), else 'Fri 11 Dec, 4:05 pm ET': for a time that is soon. */
export const soonStamp = (iso: string, now = Date.now()) => {
  const day = (t: number | string) => parts(new Date(t).toISOString(), { year: 'numeric', month: 'numeric', day: 'numeric' });
  const a = day(iso), b = day(now);
  if (a.year === b.year && a.month === b.month && a.day === b.day) {
    const p = parts(iso, { hour: 'numeric', minute: '2-digit', hour12: true });
    return `${p.hour}:${p.minute} ${String(p.dayPeriod).toLowerCase()} ET`;
  }
  return stamp(iso);
};
/** Whole hours from now to `iso`, rounded up (negative once past). */
export const hoursUntil = (iso: string, now = Date.now()) => Math.ceil((Date.parse(iso) - now) / 3_600_000);

/** A countdown to a promise: 'due in 5 h', 'due within the hour', 'overdue'. */
export const dueWords = (iso: string, now = Date.now()) => {
  const ms = Date.parse(iso) - now;
  if (ms <= 0) return 'overdue';
  return ms < 3_600_000 ? 'due within the hour' : `due in ${hoursUntil(iso, now)} h`;
};
/** A brief is overdue once its due time has passed (the same test as the 'Brief overdue' words and dueWords). */
export const briefOverdue = (d: { kind: string; at: string | null } | null | undefined, now = Date.now()) =>
  d?.kind === 'brief_due' && !!d.at && hoursUntil(d.at, now) <= 0;

/** 'auto-starts in 3 h', 'auto-starts within the hour', 'auto-start is due' (the hourly job starts it next). */
export const autoWords = (iso: string, now = Date.now()) => {
  const ms = Date.parse(iso) - now;
  if (ms <= 0) return 'auto-start is due';
  return ms < 3_600_000 ? 'auto-starts within the hour' : `auto-starts in ${hoursUntil(iso, now)} h`;
};

/** A round's status in the owner's words. */
export const ROUND_WORDS: Record<string, string> = {
  queued: 'in the queue', building: 'building', testing: 'check it', delivered: 'delivered', returned: 'returned',
};
/** 'Round 2 · building' */
export const roundBadge = (number: number, status: string) => `Round ${number} · ${ROUND_WORDS[status] ?? status}`;

/** What an owner call's failure says to the owner. A 401/403 has already signed out, so it says nothing. */
export function failWords(e: unknown): string | null {
  if (e instanceof OwnerError && (e.status === 401 || e.status === 403)) return null;
  if (e instanceof OwnerError && e.plain) return e.message;
  return "Couldn't reach the server. Try again in a moment.";
}

type State<T> = { data: T | null; error: string | null; errorCode: string | null; loading: boolean };
/** `reload()` answers when the new answer (or its failure) has landed, so a caller can hold `busy` until then. */
type Load<T> = State<T> & { reload: () => Promise<void> };

/**
 * Calls an owner function on mount (and when `key` changes) and on `reload()`. The last good answer stays on screen
 * while a reload runs; a failure keeps it and says so.
 */
export function useOwner<T>(path: string, body: unknown, key: string, init: RequestInit = {}): Load<T> {
  const [state, setState] = useState<State<T>>({ data: null, error: null, errorCode: null, loading: true });
  const [tick, setTick] = useState(0);
  const waiters = useRef<(() => void)[]>([]);
  const bodyRef = useRef(body);
  bodyRef.current = body;
  const initRef = useRef(init);
  initRef.current = init;
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    const settle = () => { if (live) waiters.current.splice(0).forEach((w) => w()); };
    ownerFetch<T>(path, { ...initRef.current, ...(initRef.current.method === 'GET' ? {} : { body: JSON.stringify(bodyRef.current) }) })
      .then((data) => live && setState({ data, error: null, errorCode: null, loading: false }))
      .catch((e: unknown) => live && setState((s) => ({
        ...s, error: failWords(e), errorCode: e instanceof OwnerError ? e.code : null, loading: false,
      })))
      .finally(settle);
    return () => { live = false; };
  }, [path, key, tick]);
  const reload = useCallback(() => new Promise<void>((done) => { waiters.current.push(done); setTick((t) => t + 1); }), []);
  return { ...state, reload };
}

/**
 * One owner-build call at a time for an order: `call(body, after?)` posts { orderId, ...body }, says a failure in plain
 * words (BUILD_ERROR, else failWords) and reloads the order afterwards; `busy` is true meanwhile. When the order has
 * moved on under the owner (busy, wrong_stage, ...) the reload shows what is true now. Answers the reply, or null.
 */
export function useBuildCall(orderId: string, onChanged: () => void | Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const call = async <T = unknown,>(body: Record<string, unknown>, after?: (r: T) => void): Promise<T | null> => {
    if (busy) return null;
    setBusy(true);
    setError(null);
    try {
      const r = await ownerFetch<T>('owner-build', { body: JSON.stringify({ orderId, ...body }) });
      after?.(r);
      await onChanged(); // busy holds until the order has reloaded, so a second tap can't hit the old screen
      return r;
    } catch (e) {
      const sent = body.action === 'send_handover' && e instanceof OwnerError && e.code === 'wrong_stage';
      setError(sent ? "This handover was already sent, or isn't ready." : e instanceof OwnerError && BUILD_ERROR[e.code] ? BUILD_ERROR[e.code]! : failWords(e));
      if (e instanceof OwnerError && e.status === 409) await onChanged();
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, call };
}

export function Loading({ error, loading }: { error: string | null; loading: boolean }) {
  if (error) return <p className="nw-error" role="alert">{error}</p>;
  return loading ? <p className="nw-sm" aria-live="polite">Loading…</p> : null;
}

const HomeIcon = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
    <path d="M3.5 11 12 4l8.5 7v8.5a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1Z" />
  </svg>
);
const ListIcon = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <rect x="4" y="4" width="16" height="16" rx="4" /><path d="M8.5 10h7M8.5 14h5" />
  </svg>
);
const PlanIcon = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
    <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9ZM4 7.500l8 4.500 8-4.500M12 12v9" />
  </svg>
);
export const GearIcon = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
  </svg>
);
export const Chevron = () => (
  <svg width="10" height="16" viewBox="0 0 10 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <path d="m2 2 6 6-6 6" />
  </svg>
);

/** The bottom bar: Floor, Orders and Plan (Settings is the gear on the Floor). An order, and Client data, count as Orders. */
export function BottomBar({ route }: { route: Route }) {
  const at = route.name === 'order' || route.name === 'clients' ? 'orders' : route.name;
  return (
    <nav className="fl-bar" aria-label="Screens">
      <a href="#floor" className="fl-bar__tab" aria-current={at === 'floor' ? 'page' : undefined}><HomeIcon /><span>Floor</span></a>
      <a href="#orders" className="fl-bar__tab" aria-current={at === 'orders' ? 'page' : undefined}><ListIcon /><span>Orders</span></a>
      <a href="#plan" className="fl-bar__tab" aria-current={at === 'plan' ? 'page' : undefined}><PlanIcon /><span>Plan</span></a>
    </nav>
  );
}

/** An alert title with its plan id as the plan's name ("New order #12 · two_weeks" -> "New order #12 · 2 weeks"). */
export const titleWords = (title: string) => title.replace(/\b(starter|two_weeks|thirty_days)\b/, (p) => PLAN_NAME[p as PlanId]);

/** Payment state in plain words. */
export const PAYMENT_WORDS: Record<string, string> = {
  fee_paid: 'fee paid', held: 'held', hold_failed: 'hold failed', capturing: 'capturing',
  captured: 'captured', releasing: 'releasing', released: 'released', hold_expired: 'hold expired',
};

/** What each owner-build error code says to the owner. */
/** Shown where a send waits for the phone check (0049). */
export const PHONE_CHECK_FIRST = 'Finish the phone check first: tick every item with the app on your phone.';
export const BUILD_ERROR: Record<string, string> = {
  phone_check: PHONE_CHECK_FIRST,
  busy: 'A build is already running.',
  no_plan: 'Add a build plan first.',
  wrong_stage: "This order can't be built now.",
  dispatch_failed: "The build robot didn't start. Check the studio token in Settings → Key dates, then try again.",
  not_building: 'Nothing is building.',
  use_send_handover: 'The handover is ready: use Send to client.',
  unruled: 'Strike or let through the flagged lines first.',
  round_closed: 'That round has been delivered, so its lines can no longer be ruled on.',
  rounds_open: 'A round is still open: deliver it first.',
  no_rounds: 'There are no rounds to build.',
  nothing_to_deliver: 'There is nothing to deliver yet.',
};
/** Why a build ended without a result, after "Last build failed:" / "stopped:". */
export const BUILD_WORDS: Record<string, string> = {
  dispatch_failed: "the robot didn't start",
  no_report: 'the robot stopped answering',
  stopped: 'you stopped it',
};
/** The robot's own failure summaries ("failed in job: verify") in plain words. */
const JOB_WORDS: Record<string, string> = {
  fetch: "the robot couldn't get the order",
  tools: "the robot couldn't get its tools ready",
  deps: "the app's packages didn't install",
  build: "Claude's build didn't finish",
  verify: 'the tests failed',
  panel: "the notes panel didn't build",
  ship: 'publishing failed',
};
/** Why the last build ended, in plain words, from its status and summary. Unknown summaries show as they are. */
export function buildEndWords(status: string, summary: string | null): string {
  const s = summary ?? '';
  if (BUILD_WORDS[s]) return BUILD_WORDS[s]!;
  const job = /^failed in job: (\w+)$/.exec(s.trim());
  if (job && JOB_WORDS[job[1]!]) return JOB_WORDS[job[1]!]!;
  return summary ?? (status === 'stopped' ? BUILD_WORDS.stopped! : 'no reason was given');
}

/** A stage as a coloured pill: dot and word, always together. */
export function StagePill({ stage }: { stage: string }) {
  const st = (STAGE_STYLE as Record<string, { dot: string; pill: string; ink: string } | undefined>)[stage];
  return (
    <span className="fl-stage" style={st ? { background: st.pill, color: st.ink } : undefined}>
      <span className="fl-stage__dot" style={st ? { background: st.dot } : undefined} aria-hidden="true" />
      {STAGE_WORDS[stage] ?? stage}
    </span>
  );
}
