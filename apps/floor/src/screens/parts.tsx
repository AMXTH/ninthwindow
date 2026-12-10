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
/** Whole hours from now to `iso`, rounded up (negative once past). */
export const hoursUntil = (iso: string, now = Date.now()) => Math.ceil((Date.parse(iso) - now) / 3_600_000);

/** What an owner call's failure says to the owner. A 401/403 has already signed out, so it says nothing. */
export function failWords(e: unknown): string | null {
  if (e instanceof OwnerError && (e.status === 401 || e.status === 403)) return null;
  if (e instanceof OwnerError && e.plain) return e.message;
  return "Couldn't reach the server. Try again in a moment.";
}

type State<T> = { data: T | null; error: string | null; errorCode: string | null; loading: boolean };
type Load<T> = State<T> & { reload: () => void };

/**
 * Calls an owner function on mount (and when `key` changes) and on `reload()`. The last good answer stays on screen
 * while a reload runs; a failure keeps it and says so.
 */
export function useOwner<T>(path: string, body: unknown, key: string, init: RequestInit = {}): Load<T> {
  const [state, setState] = useState<State<T>>({ data: null, error: null, errorCode: null, loading: true });
  const [tick, setTick] = useState(0);
  const bodyRef = useRef(body);
  bodyRef.current = body;
  const initRef = useRef(init);
  initRef.current = init;
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    ownerFetch<T>(path, { ...initRef.current, ...(initRef.current.method === 'GET' ? {} : { body: JSON.stringify(bodyRef.current) }) })
      .then((data) => live && setState({ data, error: null, errorCode: null, loading: false }))
      .catch((e: unknown) => live && setState((s) => ({
        ...s, error: failWords(e), errorCode: e instanceof OwnerError ? e.code : null, loading: false,
      })));
    return () => { live = false; };
  }, [path, key, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, reload };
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

/** The bottom bar: Floor and Orders only (Settings is the gear on the Floor). An order counts as Orders. */
export function BottomBar({ route }: { route: Route }) {
  const at = route.name === 'order' ? 'orders' : route.name;
  return (
    <nav className="fl-bar" aria-label="Screens">
      <a href="#floor" className="fl-bar__tab" aria-current={at === 'floor' ? 'page' : undefined}><HomeIcon /><span>Floor</span></a>
      <a href="#orders" className="fl-bar__tab" aria-current={at === 'orders' ? 'page' : undefined}><ListIcon /><span>Orders</span></a>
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
export const BUILD_ERROR: Record<string, string> = {
  busy: 'A build is already running.',
  no_plan: 'Add a build plan first.',
  wrong_stage: "This order can't be built now.",
  dispatch_failed: "The build robot didn't start. Check the studio token in Settings → Key dates, then try again.",
  not_building: 'Nothing is building.',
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
  build: "Claude's build didn't finish",
  verify: 'the tests failed',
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
