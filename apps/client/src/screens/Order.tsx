import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { api, ApiError, type OrderView } from '../api.ts';
import { confirmHold, StripeUnavailable } from '../lib/stripe.ts';
import { Belt } from '../ui/Belt.tsx';
import { Card } from '../ui/Card.tsx';
import { HoldButton } from '../ui/HoldButton.tsx';
import { Key } from '../ui/Key.tsx';
import { Pill } from '../ui/Pill.tsx';
import { Sheet } from '../ui/Sheet.tsx';
import { dollars } from './Plan.tsx';

/** How often the page asks order-view while it is visible, and while a payment is being confirmed (for 2 minutes). */
const POLL_MS = 60_000;
const FAST_MS = 5_000;
const FAST_FOR_MS = 120_000;
/** briefUrl is signed for 10 minutes: older than this, fetch a fresh one before opening it. */
const BRIEF_FRESH_MS = 8 * 60_000;
/** The brief promise. */
const BRIEF_HOURS = 72;

type Load = 'loading' | 'ok' | 'invalid' | 'limited' | 'offline' | 'error';

const asApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError(0, 'network'));
const isBuilding = (stage: string) => stage !== 'submitted' && stage !== 'brief' && stage !== 'declined';

function dueBy(createdAt: string | null): string {
  const t = createdAt ? Date.parse(createdAt) : NaN;
  if (Number.isNaN(t)) return 'within 72 hours';
  return `by ${new Date(t + BRIEF_HOURS * 3_600_000).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}`;
}
const weekday = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { weekday: 'short' }) : '—');
const fullDate = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

function headline(v: OrderView): string {
  if (v.stage === 'submitted') return 'Your brief is on its way';
  if (v.stage === 'brief') return 'Your brief is ready';
  if (v.stage === 'declined') return 'Brief declined';
  return 'Your app is in the works';
}

/** Opens a link in a new tab with no opener and no referrer (the signed brief URL must not leak this page's address). */
function openTab(url: string) {
  const a = document.createElement('a');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.click();
}

/**
 * The client's order page (`#order-<token>`): order number and first name, the Belt, then a card for the stage.
 * At `brief` the client reads the brief, then declines it (the hold is released) or holds to approve (the hold is
 * captured). A hold that failed is finished here with Stripe.js (Confirm your card).
 *
 * The page asks order-view every 60 s while it is visible, at once when it becomes visible again, and every 5 s for up
 * to 2 minutes while a payment is being confirmed. Offline, the last view stays with a note. The token is used only for
 * these calls: it is never stored, logged or shown, and neither is the client's email (order-view never returns it).
 */
export function Order({ token }: { token: string }) {
  const [view, setView] = useState<OrderView | null>(null);
  const [load, setLoad] = useState<Load>('loading');
  const [offline, setOffline] = useState(false);
  /** Poll fast until this time (ms), after an approve whose outcome is not known yet or a confirmed card. */
  const [fastUntil, setFastUntil] = useState<number | null>(null);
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

  const live = useRef(true);
  /** Each view request and each action's answer takes a number; an answer older than the last applied one is dropped. */
  const seq = useRef(0);
  const applied = useRef(0);
  const fetchedAt = useRef(0);
  const fastSpent = useRef(false);
  const viewRef = useRef(view);
  viewRef.current = view;

  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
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
      if (err.status === 402) setMessage("Your card couldn't be charged — confirm your card");
      else if (err.status === 503 || err.code === 'in_progress') {
        applied.current = ++seq.current; // a view asked for before this answer must not clear it
        setPending(true);
        goFast();
      }
      else if (err.status === 409) void refresh(); // wrong_stage or hold_not_active: the fresh view shows why
      else if (err.status === 429) setMessage('Lots of tries just now. Wait a minute, then try again.');
      else if (err.status === 0) {
        // the capture may or may not have happened: find out
        setMessage("We lost the connection. This page checks where your approval got to by itself.");
        goFast();
        void refresh();
      } else setMessage('Something went wrong on our side. Nothing was charged; try again in a minute.');
    } finally {
      if (live.current) setApproving(false);
    }
  };

  const decline = async () => {
    setDeclining(true);
    setDeclineError(null);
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
        setMessage("This order can't be declined any more.");
        void refresh();
      } else if (err.status === 0) setDeclineError("We couldn't reach NinthWindow. Check your connection and try again.");
      else if (err.status === 429) setDeclineError('Lots of tries just now. Wait a minute, then try again.');
      else setDeclineError('Something went wrong on our side. Try again in a minute.');
    } finally {
      if (live.current) setDeclining(false);
    }
  };

  const confirmCard = async () => {
    if (confirming) return;
    setConfirming(true);
    setCardError(null);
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
      if (live.current) setConfirming(false);
    }
  };

  /** Read the brief: the link on the page is used while it is fresh; an old one is replaced first. */
  const readBrief = async (e?: MouseEvent<HTMLAnchorElement>) => {
    setBriefError(null);
    if (e && view?.briefUrl && Date.now() - fetchedAt.current < BRIEF_FRESH_MS) return; // the link opens itself
    e?.preventDefault();
    const v = await refresh();
    if (v?.briefUrl) openTab(v.briefUrl);
    else setBriefError("We couldn't get the brief just now. Try again in a moment.");
  };

  // ---------- screens ----------

  if (!view) {
    const text: Record<Exclude<Load, 'ok'>, string> = {
      loading: 'Opening your order…',
      invalid: "This link isn't valid.",
      limited: 'Lots of checks on this order just now. Wait a minute, then try again.',
      offline: "You're offline. Connect and try again.",
      error: "We couldn't open your order just now. Try again in a minute.",
    };
    const state = load === 'ok' ? 'loading' : load;
    return (
      <section className="nw-screen nw-order">
        <div className="nw-question__head">
          <h1 tabIndex={-1}>{state === 'invalid' ? 'Order link' : 'Your order'}</h1>
        </div>
        <Card className="nw-order__note">
          <p className="nw-row nw-body" role="status">
            {state === 'loading' ? <span className="nw-spin" aria-hidden="true" /> : <span className={`nw-led${state === 'invalid' ? '' : ' nw-led--amber'}`} aria-hidden="true" />}
            {text[state]}
          </p>
          {state === 'invalid' && <p className="nw-sm">Open the newest email from NinthWindow and use its link.</p>}
          {(state === 'limited' || state === 'offline' || state === 'error') && (
            <Key className="nw-pill nw-order__retry" act="click" onPress={() => { setLoad('loading'); void refresh(); }}>Try again</Key>
          )}
        </Card>
      </section>
    );
  }

  const ps = view.paymentState;
  const confirmingPayment = pending || ps === 'capturing';
  const hold = dollars(view.holdCents);
  const canDecline = view.stage === 'brief' && !confirmingPayment;
  const canApprove = view.stage === 'brief' && ps === 'held' && !pending;
  const needsCard = ps === 'hold_failed' && (view.stage === 'submitted' || view.stage === 'brief');
  const holdNote = view.stage === 'submitted' || view.stage === 'brief';

  const briefLink = view.briefUrl ? (
    <a className="nw-key nw-pill nw-pill--wide nw-order__read" href={view.briefUrl} target="_blank" rel="noopener noreferrer"
      onClick={(e) => void readBrief(e)}>Read the brief</a>
  ) : (
    <Key className="nw-pill nw-pill--wide nw-order__read" act="click" onPress={() => void readBrief()}>Read the brief</Key>
  );

  return (
    <section className="nw-screen nw-order">
      <div className="nw-question__head">
        <p className="nw-sm">Order #{view.number}{view.firstName ? ` · ${view.firstName}` : ''}</p>
        <h1 tabIndex={-1}>{headline(view)}</h1>
      </div>

      {offline && (
        <p className="nw-banner" role="status">
          <span className="nw-led nw-led--amber" aria-hidden="true" />
          You're offline — showing your order as we last saw it.
        </p>
      )}

      <Belt stage={view.stage} />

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
            {view.summary[0]?.text && <p className="nw-order__gist">{view.summary[0].text}</p>}
            {briefLink}
            {briefError && <p className="nw-error" role="alert">{briefError}</p>}
          </Card>
          <Card className="nw-order__money" data-testid="money">
            <div><span className="nw-sm">Paid today</span><b>{dollars(view.feeCents)}</b></div>
            {(ps === 'held' || ps === 'capturing') && (
              <>
                <div><span className="nw-sm">Held on card</span><b>{hold}</b></div>
                <div><span className="nw-sm">Hold ends</span><b title={fullDate(view.holdExpiresAt)}>{weekday(view.holdExpiresAt)}</b></div>
              </>
            )}
          </Card>
        </>
      )}

      {isBuilding(view.stage) && (
        <Card className="nw-order__note">
          <p className="nw-row nw-body"><span className="nw-led nw-led--on nw-order__pulse" aria-hidden="true" />We're building your app.</p>
          <p className="nw-sm">
            {ps === 'captured' ? `Paid in all: ${dollars(view.feeCents + view.holdCents)}. ` : ''}We'll email you as it moves along the belt.
          </p>
        </Card>
      )}

      {view.stage === 'declined' && (
        <Card className="nw-order__brief">
          <p className="nw-body">You keep your brief. Thanks for trying NinthWindow.</p>
          {ps === 'released' && <p className="nw-sm">The {hold} hold on your card is released.</p>}
          {ps === 'releasing' && <p className="nw-sm">We're releasing the {hold} hold on your card.</p>}
          {view.briefUrl && briefLink}
          {briefError && <p className="nw-error" role="alert">{briefError}</p>}
        </Card>
      )}

      {holdNote && confirmingPayment && (
        <Card className="nw-order__note" tone="mint">
          <p className="nw-row nw-body" role="status"><span className="nw-spin" aria-hidden="true" />We're confirming your payment — check back in a minute</p>
        </Card>
      )}
      {holdNote && needsCard && (
        <Card className="nw-order__note" tone="flag">
          <p className="nw-row nw-body"><span className="nw-led nw-led--amber" aria-hidden="true" />Your card needs one more check before we can hold {hold} for the build.</p>
          {cardError && <p className="nw-error" role="alert">{cardError}</p>}
        </Card>
      )}
      {holdNote && ps === 'hold_expired' && (
        <Card className="nw-order__note">
          <p className="nw-row nw-body"><span className="nw-led" aria-hidden="true" />Your card hold expired — we'll be in touch to set it up again.</p>
        </Card>
      )}
      {holdNote && (ps === 'fee_paid' || ps === 'hold_pending') && (
        <Card className="nw-order__note">
          <p className="nw-row nw-body"><span className="nw-spin" aria-hidden="true" />We're placing the {hold} hold on your card. This page updates by itself.</p>
        </Card>
      )}

      {message && <p className="nw-error nw-order__message" role="alert">{message}</p>}

      <div className="nw-foot">
        {(canDecline || needsCard) && (
          <div className="nw-row nw-order__keys">
            {canDecline && <Pill className="nw-grow" onPress={() => { setDeclineError(null); setDeclineOpen(true); }}>Decline</Pill>}
            {needsCard ? (
              <Pill tone="dark" className="nw-order__main" disabled={confirming} onPress={() => void confirmCard()}>
                {confirming ? 'Checking…' : 'Confirm your card'}
              </Pill>
            ) : canApprove && (
              <HoldButton label="Hold to approve" className="nw-hold--wide" disabled={approving}
                onHold={() => void approve()} onShortPress={() => { setHint(true); window.setTimeout(() => live.current && setHint(false), 2000); }} />
            )}
          </div>
        )}
        {canApprove && (
          <p className="nw-sm nw-order__fine" aria-live="polite">
            {hint ? 'Press and hold to approve.' : `Approving charges the ${hold} hold and starts the build.`}
          </p>
        )}
      </div>

      {declineOpen && (
        <Sheet title="Decline this brief?" onClose={() => { if (!declining) setDeclineOpen(false); }}>
          <p className="nw-body">Your card hold is released and you keep the brief.</p>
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
