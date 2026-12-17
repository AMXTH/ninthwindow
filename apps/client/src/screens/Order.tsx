import { useCallback, useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { parseMarkdown } from '@ninthwindow/shared';
import { api, ApiError, type OrderView, type Path2State } from '../api.ts';
import { confirmHold, StripeUnavailable } from '../lib/stripe.ts';
import { AppCards } from './AppCards.tsx';
import { BriefPictures } from './BriefPictures.tsx';
import { Belt } from '../ui/Belt.tsx';
import { Card } from '../ui/Card.tsx';
import { HoldButton } from '../ui/HoldButton.tsx';
import { Key } from '../ui/Key.tsx';
import { Markdown } from '../ui/Markdown.tsx';
import { Pill } from '../ui/Pill.tsx';
import { Sheet } from '../ui/Sheet.tsx';
import { dollars } from './Plan.tsx';
import { PLAN_LINE, PLAN_NAME } from '../ui/PlanDial.tsx';
import { BriefPaths, etaDay, FullBuild, type StopProblem } from './OrderPaths.tsx';

export { etaDay };

/** Where a client reaches a person (ImprovMX forwards it to the owner). */
const TEAM_EMAIL = 'team@ninthwindow.app';

/** A link as the page names it: the client's note, else the address without https:// and a trailing slash. */
const linkName = (l: { url: string; note: string }) => l.note.trim() || l.url.replace(/^https:\/\//, '').replace(/\/$/, '');

/** How often the page asks order-view while it is visible, and while a payment is being confirmed (for 2 minutes). */
const POLL_MS = 60_000;
const FAST_MS = 5_000;
const FAST_FOR_MS = 120_000;
/** briefUrl is signed for 10 minutes: older than this, fetch a fresh one before opening it. */
const BRIEF_FRESH_MS = 8 * 60_000;
/** The brief promise. */
const BRIEF_HOURS = 24;

type Load = 'loading' | 'ok' | 'invalid' | 'limited' | 'offline' | 'error';

const asApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError(0, 'network'));
const isBuilding = (stage: string) => stage === 'approved' || stage === 'building' || stage === 'testing';
/** A chosen full build (Plan 4a): its quote moved past offered. Its stage is full_build, then complete once the finished
 * app is delivered, or once the client stops the build at any point after the start (the job's state says which). */
const isPath2 = (v: OrderView) => !!v.path2 && v.path2.state !== 'offered';
const inFullBuild = (v: OrderView) => v.stage === 'full_build' || (v.stage === 'complete' && isPath2(v));
/** Past Approved: the brief is a one-line preview, and the order may have an app. */
const isPast = (stage: string) => isBuilding(stage) || stage === 'delivered' || stage === 'complete';
/** Opened from the delivery email's How it works link (`/?how=1#order-<token>`). */
const wantsHow = () => new URLSearchParams(window.location.search).get('how') === '1';

export function dueBy(createdAt: string | null, timeZone?: string): string {
  const t = createdAt ? Date.parse(createdAt) : NaN;
  // the promise is the latest time, not the usual one (owner: under-promise, over-deliver)
  if (Number.isNaN(t)) return 'in up to 24 hours';
  return `at the latest by ${new Date(t + BRIEF_HOURS * 3_600_000).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric', timeZone })}`;
}
const weekday = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { weekday: 'short' }) : '—');
/** 'Thu 10 Dec', in the device's time zone (or `timeZone`), from Intl's parts. */
export const shortDate = (iso: string, timeZone?: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { weekday: 'short', day: 'numeric', month: 'short', timeZone })
    .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month}`;
};
/** The page's brief link: the new `brief`, or the older `briefUrl` a cached page's server still sends. */
const pdfUrlOf = (v: OrderView | null | undefined) => v?.brief?.pdfUrl ?? v?.briefUrl;
const fullDate = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

export function headline(v: OrderView): string {
  if (v.stage === 'submitted') return 'Your brief is on its way';
  if (v.stage === 'brief') return 'Your brief is ready';
  if (v.stage === 'declined') return v.closedBriefOnly ? 'Your order is closed' : 'Brief declined';
  if (v.stage === 'delivered') return 'Your app is ready';
  if (v.stage === 'complete' && !inFullBuild(v)) return 'Your app is finished';
  if (inFullBuild(v)) {
    const st = v.path2?.state;
    if (st === 'queued') return "You're in line";
    if (st === 'awaiting_first') return 'Your build is ready to start';
    if (st === 'awaiting_second') return 'Your halfway check is ready';
    if (st === 'finishing') return "Paid in full. We're finishing your app.";
    if (st === 'stopped') return "You stopped the build. We'll send you everything built so far.";
    if (st === 'complete') return 'Your app is finished';
  }
  return 'Your app is in the works';
}

/** One sentence for screen readers when the order moves on while the page is open (approve, decline, a poll). */
function news(v: OrderView): string {
  const hold = dollars(v.holdCents);
  if (v.stage === 'declined') return v.closedBriefOnly ? 'This order is closed. Your brief is yours to keep.' : 'Brief declined. You keep your brief.';
  if (v.stage === 'delivered') return 'Your app is ready.';
  if (v.stage === 'complete' && !inFullBuild(v)) return 'Your app is finished. You can download it.';
  if (inFullBuild(v)) {
    if (v.path2?.state === 'queued') return `You're in the queue.${v.path2.eta ? ` Estimated finish: ${etaDay(v.path2.eta)}.` : ''}`;
    if (v.path2?.state === 'awaiting_first') return 'Your build is ready to start. Pay the first half to begin.';
    return headline(v);
  }
  if (isBuilding(v.stage)) return "Approved. We're building your app.";
  if (v.paymentState === 'capturing') return "We're confirming your payment.";
  if (v.paymentState === 'hold_failed') return v.confirmable === false ? "We couldn't place the hold on your card." : 'Your card needs one more check.';
  if (v.paymentState === 'hold_expired') {
    return v.secondChanceUntil ? 'Your card hold ran out. Confirm your card to keep your order.' : 'Your card hold ran out.';
  }
  if (v.stage === 'brief' && v.paymentState === 'held') return `Your brief is ready. ${hold} is held on your card.`;
  return headline(v);
}

/**
 * The client's order page (`#order-<token>`): order number and first name, the Belt, then a card for the stage.
 * At `brief` the client reads the brief, then declines it (the hold is released) or holds to approve (the hold is
 * captured). A hold that failed is finished here with Stripe.js (Confirm your card). A hold that ran out gets one
 * second chance (spec §13): while it is open, Confirm your card places a new hold with the client present; after it,
 * the order closes brief-only and the client keeps the brief.
 *
 * The page asks order-view every 60 s while it is visible, at once when it becomes visible again, and every 5 s for up
 * to 2 minutes while a payment is being confirmed. Offline, the last view stays with a note. The token is used only for
 * these calls: it is never stored, logged or shown, and neither is the client's email (order-view never returns it).
 *
 * When the order moves on after the first load, focus goes to the heading and a polite status line says what changed.
 */
export function Order({ token }: { token: string }) {
  const [view, setView] = useState<OrderView | null>(null);
  const [load, setLoad] = useState<Load>('loading');
  const [offline, setOffline] = useState(false);
  /** Poll fast until this time (ms), after an approve whose outcome is not known yet or a confirmed card. */
  const [fastUntil, setFastUntil] = useState<number | null>(null);
  /** An approve's outcome is not known yet (503, in_progress, a lost connection): until the next view says. */
  const [pending, setPending] = useState(false);
  const [approving, setApproving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [hint, setHint] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [declineError, setDeclineError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [cardError, setCardError] = useState<string | null>(null);
  const [briefError, setBriefError] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  /** order-full is running: the hold to build the quoted version, or Pay the first half asking for its page. */
  const [choosing, setChoosing] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);

  const live = useRef(true);
  /** Each view request and each action's answer takes a number; an answer older than the last applied one is dropped. */
  const seq = useRef(0);
  const applied = useRef(0);
  const fetchedAt = useRef(0);
  const fastSpent = useRef(false);
  const confirmBusy = useRef(false);
  /** Views applied so far, and the last one a message may outlive (it is cleared by the view after). */
  const views = useRef(0);
  const messageUntil = useRef<number | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const shownState = useRef<string | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;

  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  const say = useCallback((text: string, opts: { forViews?: number } = {}) => {
    setMessage(text);
    messageUntil.current = opts.forViews === undefined ? null : views.current + opts.forViews;
  }, []);

  const apply = useCallback((v: OrderView) => {
    applied.current = ++seq.current;
    setView(v);
  }, []);

  const refresh = useCallback(async (): Promise<OrderView | null> => {
    const mine = ++seq.current;
    try {
      const v = await api.viewOrder(token);
      if (!live.current || mine < applied.current) return v;
      applied.current = mine;
      fetchedAt.current = Date.now();
      views.current++;
      if (messageUntil.current !== null && views.current > messageUntil.current) {
        messageUntil.current = null;
        setMessage(null);
      }
      setView(v);
      if (v.paymentState !== 'capturing') setPending(false); // the capture settled (either way)
      setOffline(false);
      setLoad('ok');
      return v;
    } catch (e) {
      if (!live.current) return null;
      const err = asApiError(e);
      const have = !!viewRef.current;
      if (err.status === 404) { setView(null); setLoad('invalid'); }
      else if (err.status === 0) { setOffline(true); if (!have) setLoad('offline'); }
      else if (!have) setLoad(err.status === 429 ? 'limited' : 'error');
      return null;
    }
  }, [token]);

  const goFast = useCallback(() => setFastUntil(Date.now() + FAST_FOR_MS), []);

  // first look
  useEffect(() => { void refresh(); }, [refresh]);

  // a capture in flight (seen on the server, not only after our own approve) polls fast too, once
  useEffect(() => {
    if (view?.paymentState === 'capturing' && !fastSpent.current && fastUntil === null) goFast();
  }, [view, fastUntil, goFast]);

  // the order moved on after the first load: focus the heading and say what changed
  const state = view ? `${view.stage}/${view.paymentState}/${view.path2?.state ?? ''}` : null;
  useEffect(() => {
    if (!view || state === null) return;
    const before = shownState.current;
    shownState.current = state;
    if (before === null || before === state) return;
    setAnnounce(news(view));
    heading.current?.focus({ preventScroll: false });
  }, [state, view]);

  // the decline sheet belongs to the brief stage only
  useEffect(() => {
    if (view && view.stage !== 'brief') setDeclineOpen(false);
  }, [view]);

  // polling while visible
  useEffect(() => {
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      if (document.visibilityState !== 'visible') return;
      const fast = fastUntil !== null && Date.now() < fastUntil;
      if (fastUntil !== null && !fast) fastSpent.current = true;
      timer = window.setTimeout(async () => {
        await refresh();
        if (live.current) schedule();
      }, fast ? FAST_MS : POLL_MS);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refresh();
        schedule();
      } else window.clearTimeout(timer);
    };
    schedule();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refresh, fastUntil]);

  // ---------- actions ----------

  /** The answer is not known yet: a view asked for before now must not clear the wait. */
  const waitForOutcome = () => {
    applied.current = ++seq.current;
    setPending(true);
    goFast();
  };

  const approve = async () => {
    setApproving(true);
    setMessage(null);
    try {
      const r = await api.approveOrder(token);
      const v = viewRef.current;
      if (v) apply({ ...v, stage: r.stage, paymentState: r.paymentState });
      void refresh();
    } catch (e) {
      const err = asApiError(e);
      if (err.status === 402) say("Your card couldn't be charged — try Hold to approve again in a minute.");
      else if (err.status === 503 || err.code === 'in_progress') waitForOutcome();
      else if (err.status === 409) void refresh(); // wrong_stage or hold_not_active: the fresh view shows why
      else if (err.status === 429) say('Lots of tries just now. Wait a minute, then try again.');
      else if (err.status === 0) {
        // the capture may or may not have happened: wait for the next view to say
        waitForOutcome();
        void refresh();
      } else say('Something went wrong on our side. Nothing was charged; try again in a minute.');
    } finally {
      if (live.current) setApproving(false);
    }
  };

  const decline = async () => {
    setDeclining(true);
    setDeclineError(null);
    setMessage(null);
    try {
      const r = await api.declineOrder(token);
      const v = viewRef.current;
      if (v) apply({ ...v, stage: r.stage, paymentState: r.paymentState });
      setDeclineOpen(false);
      void refresh();
    } catch (e) {
      const err = asApiError(e);
      if (err.status === 409) {
        setDeclineOpen(false);
        // stays through the view this asks for, and goes with the one after (or the next action)
        say("This order can't be declined any more.", { forViews: 1 });
        void refresh();
      } else if (err.status === 0) setDeclineError("We couldn't reach NinthWindow. Check your connection and try again.");
      else if (err.status === 429) setDeclineError('Lots of tries just now. Wait a minute, then try again.');
      else setDeclineError('Something went wrong on our side. Try again in a minute.');
    } finally {
      if (live.current) setDeclining(false);
    }
  };

  /** Build the full (or recommended) version. The page then shows the queue or Pay the first half. */
  const chooseFull = async () => {
    setChoosing(true);
    setMessage(null);
    try {
      const r = await api.chooseFull(token);
      const v = viewRef.current;
      if (v?.path2) {
        apply({ ...v, stage: 'full_build', path2: { ...v.path2, state: r.state, payUrl: r.payUrl ?? null, eta: r.eta ?? v.path2.eta } });
      }
      void refresh();
    } catch (e) {
      const err = asApiError(e);
      if (err.status === 409 && err.code === 'busy') {
        // the $39 approval is being charged (another tab, or an approve still settling): the fresh view shows it
        say('Your $39 version is going through just now. This page updates by itself.', { forViews: 1 });
        void refresh();
      } else if (err.status === 409) {
        say("This option isn't open any more.", { forViews: 1 });
        void refresh();
      } else if (err.status === 429) say('Lots of tries just now. Wait a minute, then try again.');
      else if (err.status === 0) {
        say("We couldn't reach NinthWindow. Check your connection; this page updates by itself.");
        void refresh();
      } else {
        say('Something went wrong on our side. Nothing was charged; try again in a minute.');
        void refresh(); // the choice may have gone through before the error
      }
    } finally {
      if (live.current) setChoosing(false);
    }
  };

  /** Pay the first half when the page has no Checkout link yet: order-full makes (or finds) it, then the tab goes there. */
  const payFirst = async () => {
    setChoosing(true);
    setPayError(null);
    try {
      const r = await api.chooseFull(token);
      if (r.payUrl && r.payUrl.startsWith('https://')) window.location.assign(r.payUrl);
      else {
        setPayError("The payment page isn't ready just now. Try again in a minute.");
        void refresh();
      }
    } catch (e) {
      const err = asApiError(e);
      setPayError(err.status === 0 ? "We couldn't reach NinthWindow. Check your connection and try again."
        : err.status === 429 ? 'Lots of tries just now. Wait a minute, then try again.'
          : "The payment page isn't ready just now. Try again in a minute.");
      void refresh();
    } finally {
      if (live.current) setChoosing(false);
    }
  };

  /** Stop the build at any point after the start (after FullBuild's sheet), from the state the page shows. Null once
   * stopped (the fresh view shows it), else the words to show; changed when the order moved on since the page showed it
   * (409 changed: the second half just paid, say), so the sheet closes and the client looks at the fresh page first. */
  const stopFull = async (from: Path2State): Promise<StopProblem | null> => {
    try {
      await api.stopFull(token, from);
      await refresh();
      return null;
    } catch (e) {
      const err = asApiError(e);
      if (err.status === 409 && err.code === 'changed') {
        await refresh();
        return { text: 'Your order changed just now. Take a look before stopping.', changed: true };
      }
      if (err.status === 409) {
        void refresh();
        return { text: "This can't be stopped any more. This page updates by itself.", changed: false };
      }
      return { text: err.status === 0 ? "We couldn't reach NinthWindow. Check your connection and try again."
        : err.status === 429 ? 'Lots of tries just now. Wait a minute, then try again.'
          : 'Something went wrong on our side. Try again in a minute.', changed: false };
    }
  };

  const confirmCard = async () => {
    if (confirmBusy.current) return; // a double tap runs it once
    confirmBusy.current = true;
    setConfirming(true);
    setCardError(null);
    setMessage(null);
    try {
      const { clientSecret, paymentMethod } = await api.holdConfirm(token);
      const problem = await confirmHold(clientSecret, paymentMethod);
      if (problem) { setCardError(problem); return; }
      // the webhook moves the order to held: look now, then every 5 s for a while
      goFast();
      await refresh();
    } catch (e) {
      if (e instanceof StripeUnavailable) {
        setCardError(e.reason === 'unconfigured'
          ? "Card checks aren't available just now. We'll be in touch."
          : "We couldn't reach Stripe. Check your connection and try again.");
      } else {
        const err = asApiError(e);
        if (err.status === 409) void refresh(); // nothing to confirm any more
        else if (err.status === 0) setCardError("You're offline. Connect and try again.");
        else if (err.status === 429) setCardError('Lots of tries just now. Wait a minute, then try again.');
        else setCardError('Something went wrong on our side. Try again in a minute.');
      }
    } finally {
      confirmBusy.current = false;
      if (live.current) setConfirming(false);
    }
  };

  /**
   * Read the brief: a fresh link on the page opens itself (a real link). An old one (or none) is replaced first: a
   * blank tab opens now, inside the tap (so no popup blocker stops it), with no way back to this page, and is sent to
   * the fresh signed URL once it arrives; if none arrives, the tab closes and the page says so.
   */
  const readBrief = (e?: MouseEvent<HTMLAnchorElement>) => {
    setBriefError(null);
    if (e && pdfUrlOf(view) && Date.now() - fetchedAt.current < BRIEF_FRESH_MS) return;
    e?.preventDefault();
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    void refresh().then((v) => {
      const url = pdfUrlOf(v);
      if (url && tab) tab.location.replace(url);
      else {
        tab?.close();
        if (live.current) setBriefError("We couldn't get the brief just now. Try again in a moment.");
      }
    });
  };

  // ---------- the page ----------

  const errorText: Record<Exclude<Load, 'ok'>, string> = {
    loading: 'Opening your order…',
    invalid: "This link isn't valid.",
    limited: 'Lots of checks on this order just now. Wait a minute, then try again.',
    offline: "You're offline. Connect and try again.",
    error: "We couldn't open your order just now. Try again in a minute.",
  };
  const waitState = load === 'ok' ? 'loading' : load;

  // The head is the same elements before and after the order loads, so the heading the app focuses on arrival keeps
  // its focus when the order appears.
  const head = (
    <div className="nw-question__head">
      <p className="nw-sm" aria-hidden={!view || undefined}>
        {view ? <>Order #{view.number}{view.firstName ? ` · ${view.firstName}` : ''}</> : ' '}
      </p>
      <h1 ref={heading} tabIndex={-1}>{view ? headline(view) : waitState === 'invalid' ? 'Order link' : 'Your order'}</h1>
    </div>
  );

  if (!view) {
    return (
      <section className="nw-screen nw-order">
        {head}
        <Card className="nw-order__note">
          <p className="nw-row nw-body" role="status">
            {waitState === 'loading' ? <span className="nw-spin" aria-hidden="true" /> : <span className={`nw-led${waitState === 'invalid' ? '' : ' nw-led--amber'}`} aria-hidden="true" />}
            {errorText[waitState]}
          </p>
          {waitState === 'invalid' && <p className="nw-sm">Open the newest email from NinthWindow and use its link.</p>}
          {(waitState === 'limited' || waitState === 'offline' || waitState === 'error') && (
            <Key className="nw-pill nw-order__retry" act="click" onPress={() => { setLoad('loading'); void refresh(); }}>Try again</Key>
          )}
        </Card>
      </section>
    );
  }

  const ps = view.paymentState;
  const confirmingPayment = pending || ps === 'capturing';
  const hold = dollars(view.holdCents);
  const previewPaid = view.previewCents ?? 0;
  // a refunded (or being refunded) preview is not part of what the client paid in all
  const previewKept = view.previewRefund ? 0 : previewPaid;
  const canDecline = view.stage === 'brief' && !confirmingPayment && !approving && !choosing;
  const canApprove = view.stage === 'brief' && ps === 'held' && !pending;
  /** A $39 order's brief (Plan 4a): pick the quoted version, the $39 version or no thanks (BriefPaths). Older plans keep
   * Decline and Hold to approve. */
  const paths = view.stage === 'brief' && view.plan === 'basic';
  const canChoose = paths && view.path2?.state === 'offered' && !confirmingPayment && !approving;
  const holdFailed = ps === 'hold_failed' && (view.stage === 'submitted' || view.stage === 'brief');
  /** spec §13: the hold ran out and the one second chance is open (order-view sends its end only while it is). */
  const secondChance = ps === 'hold_expired' && view.stage === 'brief' && !!view.secondChanceUntil;
  const needsCard = (holdFailed && view.confirmable !== false) || secondChance;
  const holdNote = view.stage === 'submitted' || view.stage === 'brief';
  const showHold = ps === 'held' || ps === 'capturing';

  const newTab = <span className="nw-sr"> (opens in a new tab)</span>;
  const pdfUrl = pdfUrlOf(view);
  const briefLink = (label: string, dark = false) => pdfUrl ? (
    <a className={`nw-key nw-pill nw-pill--wide nw-order__read${dark ? ' nw-key--dark' : ''}`} href={pdfUrl} target="_blank" rel="noopener noreferrer"
      onClick={readBrief}>{label}{newTab}</a>
  ) : (
    <Key className="nw-pill nw-pill--wide nw-order__read" tone={dark ? 'dark' : undefined} act="click" onPress={() => readBrief()}>{label}{newTab}</Key>
  );
  const briefMd = view.brief?.markdown ?? null;
  const changesLeft = Math.max(0, (view.briefChangesMax ?? 3) - (view.briefChanges ?? 0));
  const approveBy = ps === 'held' && view.holdExpiresAt && Date.parse(view.holdExpiresAt) > Date.now() ? shortDate(view.holdExpiresAt) : '';

  return (
    <section className="nw-screen nw-order">
      {head}
      <p className="nw-sr" role="status" data-testid="order-news">{announce}</p>

      {offline && (
        <p className="nw-banner" role="status">
          <span className="nw-led nw-led--amber" aria-hidden="true" />
          You're offline — showing your order as we last saw it.
        </p>
      )}

      {!inFullBuild(view) && <Belt stage={view.stage} />}

      {isHttps(view.sketchUrl) && (
        <Card className="nw-order__preview" tone="mint">
          <p className="nw-sm">A sketch of your main screens, not the final look.</p>
          <a className="nw-key nw-pill nw-pill--wide nw-order__read" href={view.sketchUrl} target="_blank" rel="noopener noreferrer">
            Tap through your preview{newTab}
          </a>
        </Card>
      )}

      {view.stage === 'submitted' && (
        <Card className="nw-order__note">
          <p className="nw-row nw-body"><span className="nw-led nw-led--on nw-order__pulse" aria-hidden="true" />Your brief is being written — {dueBy(view.createdAt)}</p>
          <p className="nw-sm">We'll email you when it's ready to read.</p>
        </Card>
      )}

      {view.stage === 'brief' && (
        <>
          <Card className="nw-order__brief">
            <div className="nw-row">
              <h2 className="nw-grow">Your brief</h2>
              <span className="nw-chip"><span aria-hidden="true">●</span> New</span>
            </div>
            <BriefPictures mockups={view.brief?.mockups ?? []} headline={view.brief?.headline} />
            {/* the PDF first, dark, so the words below are not taken for the whole brief (owner, 2026-12-17) */}
            {briefLink(briefMd !== null ? 'Download your brief (PDF)' : 'Read your brief', true)}
            {briefMd !== null ? <Markdown blocks={parseMarkdown(briefMd)} /> : (
              view.summary[0]?.text && <p className="nw-order__gist">{view.summary[0].text}</p>
            )}
            {(changesLeft > 0 ? (
              <>
                <p className="nw-sm">{changesLeft} of {view.briefChangesMax ?? 3} brief changes left{approveBy && ` · Approve by ${approveBy}`}</p>
                <p className="nw-sm">Want something changed? Reply to the brief email.</p>
              </>
            ) : (
              <>
                <p className="nw-sm">This is your final brief. Approve it, and small tweaks can still happen in your build rounds. Or decline, and you keep the brief.</p>
                {approveBy && <p className="nw-sm">Approve by {approveBy}</p>}
              </>
            ))}
            {briefError && <p className="nw-error" role="alert">{briefError}</p>}
          </Card>
          {!paths && <Card className={`nw-order__money${showHold ? '' : ' nw-order__money--one'}`} data-testid="money">
            <div><span className="nw-sm">Paid today</span><b>{dollars(view.feeCents + previewPaid)}</b></div>
            {showHold && (
              <>
                <div><span className="nw-sm">Held on card</span><b>{hold}</b></div>
                <div>
                  <span className="nw-sm">Hold ends</span>
                  <b><span aria-hidden="true">{weekday(view.holdExpiresAt)}</span><span className="nw-sr">{fullDate(view.holdExpiresAt)}</span></b>
                </div>
              </>
            )}
          </Card>}
        </>
      )}

      {paths && (
        <BriefPaths view={view} canApprove={canApprove} canChoose={canChoose} canDecline={canDecline} busy={approving || choosing}
          onApprove={() => void approve()} onChoose={() => void chooseFull()}
          onDecline={() => { setDeclineError(null); setDeclineOpen(true); }} />
      )}

      {inFullBuild(view) && <FullBuild view={view} onPayFirst={() => void payFirst()} paying={choosing} error={payError} onStop={stopFull} />}

      {(view.stage === 'delivered' || view.stage === 'complete') && !inFullBuild(view) && (
        <AppCards view={view} token={token} howOpen={wantsHow()} onChanged={() => { void refresh(); }} />
      )}

      {isBuilding(view.stage) && (
        <Card className="nw-order__note">
          <p className="nw-row nw-body"><span className="nw-led nw-led--on nw-order__pulse" aria-hidden="true" />We're building your app.</p>
          <p className="nw-sm">
            {ps === 'captured' ? `Paid in all: ${dollars(view.feeCents + view.holdCents + previewKept)}. ` : ''}We'll email you as it moves along the belt.
          </p>
        </Card>
      )}

      {view.stage === 'declined' && (
        <Card className="nw-order__brief">
          <p className="nw-body">{view.closedBriefOnly ? 'This order is closed. Your brief is yours to keep.' : 'You keep your brief. Thanks for trying NinthWindow.'}</p>
          {ps === 'released' && <p className="nw-sm">The {hold} hold on your card is released.</p>}
          {ps === 'releasing' && <p className="nw-sm">We're releasing the {hold} hold on your card.</p>}
          {pdfUrl && briefLink('Read your brief')}
          {briefError && <p className="nw-error" role="alert">{briefError}</p>}
        </Card>
      )}

      {holdNote && confirmingPayment && (
        <Card className="nw-order__note" tone="mint">
          <p className="nw-row nw-body" role="status"><span className="nw-spin" aria-hidden="true" />We're confirming your payment — check back in a minute</p>
        </Card>
      )}
      {holdNote && needsCard && !secondChance && (
        <Card className="nw-order__note" tone="flag">
          <p className="nw-row nw-body"><span className="nw-led nw-led--amber" aria-hidden="true" />Your card needs one more check before we can hold {hold} for the build.</p>
          {cardError && <p className="nw-error" role="alert">{cardError}</p>}
        </Card>
      )}
      {holdFailed && !needsCard && (
        <Card className="nw-order__note" tone="flag">
          <p className="nw-row nw-body"><span className="nw-led nw-led--amber" aria-hidden="true" />We couldn't place the hold on your card. We'll be in touch to sort it out.</p>
        </Card>
      )}
      {secondChance && (
        <Card className="nw-order__note" tone="flag">
          <p className="nw-row nw-body">
            <span className="nw-led nw-led--amber" aria-hidden="true" />
            Your card hold ran out — confirm your card to keep your order. Do this by {shortDate(view.secondChanceUntil!)}.
          </p>
          {cardError && <p className="nw-error" role="alert">{cardError}</p>}
        </Card>
      )}
      {holdNote && ps === 'hold_expired' && !secondChance && (
        <Card className="nw-order__note">
          <p className="nw-row nw-body">
            <span className="nw-led" aria-hidden="true" />
            {view.stage === 'submitted'
              ? 'Your card hold ran out. When your brief is ready, you can confirm your card to keep your order.'
              : 'Your card hold ran out. This order will close, and you keep your brief.'}
          </p>
        </Card>
      )}
      {holdNote && ps === 'fee_paid' && (
        <Card className="nw-order__note">
          <p className="nw-row nw-body"><span className="nw-spin" aria-hidden="true" />We're placing the {hold} hold on your card. This page updates by itself.</p>
        </Card>
      )}

      {isPast(view.stage) && (view.briefGist || pdfUrl) && (
        <Card className="nw-order__brief">
          <h2 className="nw-order__h2">Your brief</h2>
          {view.briefGist && <p className="nw-order__gist nw-order__gist--one" data-testid="brief-gist">{view.briefGist}</p>}
          {pdfUrl && briefLink('Read your brief')}
          {briefError && <p className="nw-error" role="alert">{briefError}</p>}
        </Card>
      )}

      <OrderDetails view={view} />

      {message && <p className="nw-error nw-order__message" role="alert">{message}</p>}

      <div className="nw-foot">
        {((!paths && (canDecline || canApprove)) || needsCard) && (
          <div className="nw-row nw-order__keys">
            {canDecline && !paths && <Pill className="nw-grow" onPress={() => { setDeclineError(null); setDeclineOpen(true); }}>Decline</Pill>}
            {needsCard ? (
              <Pill tone="dark" className="nw-order__main" disabled={confirming} onPress={() => void confirmCard()}>
                {confirming ? 'Checking…' : 'Confirm your card'}
              </Pill>
            ) : canApprove && !paths && (
              <HoldButton label="Hold to approve" className="nw-hold--wide" disabled={approving}
                onHold={() => void approve()} onShortPress={() => { setHint(true); window.setTimeout(() => live.current && setHint(false), 2000); }} />
            )}
          </div>
        )}
        {canApprove && !paths && (
          <p className="nw-sm nw-order__fine" aria-live="polite">
            {hint ? 'Press and hold to approve.' : `Approving charges the ${hold} hold and starts the build.`}
          </p>
        )}
      </div>

      {declineOpen && (
        <Sheet title="Decline this brief?" description="Your card hold is released and you keep the brief."
          onClose={() => { if (!declining) setDeclineOpen(false); }}>
          {declineError && <p className="nw-error" role="alert">{declineError}</p>}
          <div className="nw-row nw-sheet__keys">
            <Key className="nw-pill nw-grow" act="click" data-autofocus onPress={() => setDeclineOpen(false)}>Keep it</Key>
            <Pill tone="dark" className="nw-grow" disabled={declining} onPress={() => void decline()}>
              {declining ? 'Declining…' : 'Decline'}
            </Pill>
          </div>
        </Sheet>
      )}
    </section>
  );
}

/** A titled part of the order page (a region named by its heading). */
/** One part of the receipt. A `folded` part starts closed behind its title (a native disclosure: tap the title to open). */
function Part({ title, folded = false, children }: { title: string; folded?: boolean; children: ReactNode }) {
  const id = useId();
  if (folded) {
    return (
      <section className="nw-order__part" aria-labelledby={id}>
        <details className="nw-order__fold">
          <summary className="nw-order__summary"><h2 id={id} className="nw-order__h2">{title}</h2></summary>
          <div className="nw-order__fold-body">{children}</div>
        </details>
      </section>
    );
  }
  return (
    <section className="nw-order__part" aria-labelledby={id}>
      <h2 id={id} className="nw-order__h2">{title}</h2>
      {children}
    </section>
  );
}

/** Only a real https address is ever linked from the page. */
const isHttps = (u: string | null | undefined): u is string => {
  if (typeof u !== 'string') return false;
  try { return new URL(u).protocol === 'https:'; } catch { return false; }
};

/**
 * The receipt under the stage cards: what happens next (until the client approves or declines), what they asked
 * for (the summary cards, their photo count and links), their plan and payment, and who to ask.
 */
function OrderDetails({ view }: { view: OrderView }) {
  const hold = dollars(view.holdCents);
  const previewPaid = view.previewCents ?? 0;
  const links = view.refLinks ?? [];
  const photos = view.photos ?? 0;
  const cards = view.summary.filter((c) => c.text.trim());
  const ps = view.paymentState;
  return (
    <>
      {(view.stage === 'submitted' || view.stage === 'brief') && (
        <Part title="What happens next">
          <ol className="nw-order__steps">
            <li>{view.stage === 'submitted' ? `We write your brief: a plan of your app, ${dueBy(view.createdAt)}.` : 'We write your brief: a plan of your app. Done.'}</li>
            {view.plan === 'basic' ? (
              <>
                <li>You read it here. Pick "Build the $39 version" (we charge the {hold} we're holding), the bigger version if we quote one, or "No thanks, I'll keep my brief" (the hold is released).</li>
                <li>We build it, you check it works, and if something's broken, tell us once and we'll fix it. Then you get your app and its code.</li>
              </>
            ) : (
              <>
                <li>You read it here. Approve, and we charge the {hold} we're holding; decline, and the hold is released and you keep the brief.</li>
                <li>We build it, you test it with your plan's rounds of changes, and you get your app and its code.</li>
              </>
            )}
          </ol>
        </Part>
      )}
      {(cards.length > 0 || links.length > 0 || photos > 0) && (
        <Part title="What you asked for" folded>
          {cards.map((c) => (
            <Card key={c.key} className="nw-order__ask">
              <p className="nw-sm nw-order__ask-title">{c.title}</p>
              <p className="nw-body">{c.text}</p>
            </Card>
          ))}
          {photos > 0 && <p className="nw-sm">{photos === 1 ? '1 photo' : `${photos} photos`}</p>}
          {links.length > 0 && (
            <ul className="nw-order__links">
              {links.map((l) => (
                <li key={l.url}><a href={l.url} target="_blank" rel="noopener noreferrer">{linkName(l)}<span className="nw-sr"> (opens in a new tab)</span></a></li>
              ))}
            </ul>
          )}
        </Part>
      )}
      {!inFullBuild(view) && <Part title="Your plan and payment">
        <p className="nw-body"><b>{PLAN_NAME[view.plan] ?? view.plan}</b> — {PLAN_LINE[view.plan] ?? ''}</p>
        <p className="nw-sm">{dollars(view.feeCents)} brief fee paid, credited to your total.</p>
        {previewPaid > 0 && (
          <p className="nw-sm" data-testid="preview-paid">
            {view.previewRefund === 'refunded'
              ? `${dollars(previewPaid)} Clickable preview: refunded, as we didn't send it.`
              : view.previewRefund === 'owed'
                ? `${dollars(previewPaid)} Clickable preview: being refunded, as we didn't send it.`
                : `${dollars(previewPaid)} paid for the Clickable preview, not part of the plan price.`}
          </p>
        )}
        {view.stage === 'submitted' && (ps === 'held' || ps === 'capturing') && (
          <p className="nw-sm">{hold} held on your card, not charged until you approve.</p>
        )}
      </Part>}
      <Part title="Questions?">
        <p className="nw-body">Email <a href={`mailto:${TEAM_EMAIL}`}>{TEAM_EMAIL}</a>, or reply to any email from us.</p>
      </Part>
    </>
  );
}
