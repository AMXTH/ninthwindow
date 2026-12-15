import { useEffect, useRef, useState } from 'react';
import { api, ApiError, type OrderRound, type OrderView, type PairCode } from '../api.ts';
import { Card } from '../ui/Card.tsx';
import { Key } from '../ui/Key.tsx';
import { Sheet } from '../ui/Sheet.tsx';
import { shortDate } from './Order.tsx';

/** 'Thu 10 Dec, 4:00 pm' in the phone's own time zone (or `timeZone`, for tests): the client's page uses local time. */
export const localTime = (iso: string, timeZone?: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone })
    .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${shortDate(iso, timeZone)}, ${p.hour}:${p.minute} ${String(p.dayPeriod).toLowerCase()}`;
};

const ROUND_WORDS: Record<OrderRound['status'], string> = {
  queued: 'in the queue', building: 'being worked on', testing: 'being checked', delivered: 'back with you', returned: 'sent back',
};
const OPEN = new Set<OrderRound['status']>(['queued', 'building', 'testing']);

const ROUNDS_OPEN_LINE = 'Your latest changes are on their way. You can finish once they\'re in your app.';

/** Plan 4a, the $39 plan: one check, one fix, then the handover. */
const BROKEN_HINT = "Tell us what doesn't work or doesn't match your brief. For new ideas, use your notes and your own AI.";

const isAndroid = () => /android/i.test(navigator.userAgent);

/** What a failed connect or finish says. */
function problem(e: unknown): string {
  const err = e instanceof ApiError ? e : new ApiError(0, 'network');
  if (err.status === 429) return 'Lots of tries just now. Wait a minute, then try again.';
  if (err.status === 0) return "We couldn't reach NinthWindow. Check your connection and try again.";
  if (err.status === 409) return "That isn't available any more. This page will update.";
  return 'Something went wrong on our side. Try again in a minute.';
}

/**
 * The order page past Approved. Delivered: Install (connect, then open the app with its pairing code), the install
 * steps, Connect my app (the code, large), the rounds left and the plan's end, each round, How it works (the three
 * tutorial cards; open when the page was opened from the "How it works" link), and I'm happy: finish my app (a confirm
 * sheet first; the call is made only from its confirm key). Closing: no rounds, no Connect. Complete: the download
 * and how long we host it. Times are in the phone's own time zone. Keys here sit in a scrolling page, so they act on click.
 */
export function AppCards({ view, token, howOpen, onChanged }: {
  view: OrderView; token: string; howOpen?: boolean; onChanged: () => void;
}) {
  const [pair, setPair] = useState<PairCode | null>(null);
  const [busy, setBusy] = useState<'connect' | 'install' | 'finish' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [finishOpen, setFinishOpen] = useState(false);
  const [brokenOpen, setBrokenOpen] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  const [roundsOpenHit, setRoundsOpenHit] = useState(false); // the server said rounds_open before this page knew
  const how = useRef<HTMLDetailsElement>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  // opened from the "How it works" link: show the cards
  useEffect(() => {
    if (!howOpen || !how.current) return;
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    how.current.scrollIntoView?.({ block: 'start', behavior: calm ? 'auto' : 'smooth' });
  }, [howOpen]);

  /** The talk-through line's link: open How it works and scroll to it. */
  const showHow = () => {
    if (!how.current) return;
    how.current.open = true;
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    how.current.scrollIntoView?.({ block: 'start', behavior: calm ? 'auto' : 'smooth' });
  };

  const delivered = view.stage === 'delivered';
  const complete = view.stage === 'complete';
  const closing = !!view.closing;
  const rounds = view.rounds ?? [];
  // A round still queued, being built or in the owner's check holds changes the client has not seen: no finishing yet.
  const roundOpen = rounds.some((r) => OPEN.has(r.status)) || roundsOpenHit;
  // The flag only bridges the gap until the refreshed view shows the round: once the view's rounds change and none is
  // open, the view is the truth again.
  useEffect(() => {
    if (!(view.rounds ?? []).some((r) => OPEN.has(r.status))) setRoundsOpenHit(false);
  }, [view.rounds]);

  const connect = async () => {
    setBusy('connect');
    setError(null);
    try {
      const p = await api.connectApp(token);
      if (live.current) setPair(p);
    } catch (e) {
      if (live.current) setError(problem(e));
      if (e instanceof ApiError && e.status === 409) onChanged();
    } finally {
      if (live.current) setBusy(null);
    }
  };

  /** A blank tab opens inside the tap (so no popup blocker stops it), then goes to the app with the code. */
  const install = async () => {
    if (!view.appUrl) return;
    setBusy('install');
    setError(null);
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    try {
      const p = await api.connectApp(token);
      // The cross-origin replace works only because the tab is still about:blank. If the client closed it meanwhile,
      // replace throws: show the code to type in instead, as when no tab opened.
      let opened = false;
      if (tab) { try { tab.location.replace(`${view.appUrl}#pair=${p.code}`); opened = true; } catch { /* closed tab */ } }
      if (!opened && live.current) setPair(p);
    } catch (e) {
      tab?.close();
      if (live.current) setError(problem(e));
      if (e instanceof ApiError && e.status === 409) onChanged();
    } finally {
      if (live.current) setBusy(null);
    }
  };

  const finish = async () => {
    setBusy('finish');
    setFinishError(null);
    try {
      await api.finishApp(token);
      if (!live.current) return;
      setFinishOpen(false);
      onChanged();
    } catch (e) {
      if (!live.current) return;
      if (e instanceof ApiError && e.status === 409) {
        setFinishOpen(false);
        if (e.code === 'rounds_open') setRoundsOpenHit(true);
        onChanged();
      }
      else setFinishError(problem(e));
    } finally {
      if (live.current) setBusy(null);
    }
  };

  const basic = view.plan === 'basic';
  // the one fix is used once a round exists (or the server counts none left)
  const fixUsed = rounds.length > 0 || view.roundsLeft === 0;
  const left = view.roundsLeft;
  const roundsLine = left == null ? null
    : `${left} of ${view.roundsMax ?? left} rounds left${view.perDay ? ' for the day' : ''}`;

  const roundList = rounds.length > 0 && (
    <Card className="nw-ac">
      <h2 className="nw-order__h2">Your rounds</h2>
      <ul className="nw-ac__rounds">
        {rounds.map((r) => (
          <li key={r.number}>
            Round {r.number}: {ROUND_WORDS[r.status] ?? r.status}
            {OPEN.has(r.status) && r.dueAt ? ` · back by ${localTime(r.dueAt)}` : ''}
          </li>
        ))}
      </ul>
    </Card>
  );

  if (complete) {
    const hostedOver = !view.hostedUntil || Date.parse(view.hostedUntil) <= Date.now();
    return (
      <>
        <Card className="nw-ac" tone="mint">
          <h2 className="nw-order__h2">Your app is finished</h2>
          <p className="nw-body">It's yours to keep. Download it, and the files to host it anywhere.</p>
          {view.downloadUrl ? (
            <a className="nw-key nw-key--dark nw-pill nw-pill--wide nw-ac__key" href={view.downloadUrl} download rel="noopener noreferrer">
              Download your app
            </a>
          ) : (
            <p className="nw-sm">{hostedOver ? 'The download link is not available any more. Reply to any email from us and we will help.' : 'The download link is not available just now. Try again in a minute.'}</p>
          )}
          {view.hostedUntil && <p className="nw-sm">Hosted by us until {shortDate(view.hostedUntil)}</p>}
        </Card>
        {roundList}
      </>
    );
  }
  if (!delivered) return null;

  return (
    <>
      {closing ? (
        <Card className="nw-ac" tone="mint">
          <p className="nw-row nw-body"><span className="nw-led nw-led--on nw-order__pulse" aria-hidden="true" />We're finishing your app.</p>
          <p className="nw-sm">There are no more rounds. We're packing it up, and we'll email you when your download is ready.</p>
        </Card>
      ) : (
        <>
          <Card className="nw-ac">
            <h2 className="nw-order__h2">Your app is ready</h2>
            <Key tone="dark" className="nw-pill nw-pill--wide nw-ac__key" act="click" disabled={busy !== null || !view.appUrl} onPress={() => void install()}>
              {busy === 'install' ? 'Opening…' : 'Install'}
            </Key>
            <p className="nw-body nw-ac__new">New: you can just talk your changes through. Tap the mic in your app.{' '}
              <Key className="nw-ac__link" act="click" onPress={showHow}>How it works</Key></p>
            <ol className="nw-order__steps nw-ac__steps">
              <li><b>Android:</b> open the app in Chrome. Tap the menu (three dots), then Install app.</li>
              <li><b>iPhone:</b> open the app in Safari. Tap Share, then Add to Home Screen.</li>
            </ol>
          </Card>
          <Card className="nw-ac">
            <h2 className="nw-order__h2">Connect my app</h2>
            <p className="nw-body">Connect the app on your phone so you can send us changes from inside it.</p>
            {pair ? (
              <div className="nw-ac__codebox">
                <b className="nw-ac__code" data-testid="pair-code" aria-label={`Your code: ${pair.code.split('').join(' ')}`}>{pair.code}</b>
                <p className="nw-sm">Valid for 10 minutes. Type it into the notes panel in your app.</p>
              </div>
            ) : (
              <Key className="nw-pill nw-pill--wide nw-ac__key" act="click" disabled={busy !== null} onPress={() => void connect()}>
                {busy === 'connect' ? 'Getting your code…' : 'Connect my app'}
              </Key>
            )}
            {error && <p className="nw-error" role="alert">{error}</p>}
          </Card>
          {basic ? (
            <Card className="nw-ac">
              <h2 className="nw-order__h2">Check your app</h2>
              <p className="nw-body">Check it works. If something's broken, tell us once and we'll fix it.</p>
            </Card>
          ) : (
          <Card className="nw-ac">
            <h2 className="nw-order__h2">Rounds</h2>
            {roundsLine && <p className="nw-body">{roundsLine}</p>}
            {view.paused
              ? <p className="nw-sm">Paused while we work on your changes</p>
              : view.planEndsAt && <p className="nw-sm">Your plan ends {localTime(view.planEndsAt)}</p>}
          </Card>
          )}
        </>
      )}
      {roundList}
      {!closing && (
        <details className="nw-ac nw-card nw-ac__how" ref={how} open={howOpen || undefined}>
          <summary>How it works</summary>
          <div className="nw-ac__cards">
            <div className="nw-order__ask"><p className="nw-order__ask-title"><span className="nw-ac__num" aria-hidden="true">1</span>Talk it through</p>
              <p className="nw-body">Tap the mic and say everything you'd like changed, in your own words. Take your time.</p>
              {isAndroid() && <p className="nw-sm">Your phone's browser turns speech into words using Google's speech service. No recording is kept.</p>}
            </div>
            <div className="nw-order__ask"><p className="nw-order__ask-title"><span className="nw-ac__num" aria-hidden="true">2</span>Check the list</p>
              <p className="nw-body">This is exactly what we'll read. Fix any line, remove it, or add one.</p>
            </div>
            <div className="nw-order__ask"><p className="nw-order__ask-title"><span className="nw-ac__num" aria-hidden="true">3</span>Send when ready</p>
              <p className="nw-body">Each send is one round. Collect everything first, then send once.</p>
            </div>
          </div>
        </details>
      )}
      {!closing && (roundOpen ? (
        <p className="nw-body nw-ac__wait" role="status">{ROUNDS_OPEN_LINE}</p>
      ) : basic ? (
        <>
          <Key tone="dark" className="nw-pill nw-pill--wide nw-ac__key" act="click" onPress={() => { setFinishError(null); setFinishOpen(true); }}>
            Works for me
          </Key>
          {!fixUsed && (
            <Key className="nw-pill nw-pill--wide nw-ac__key" act="click" onPress={() => setBrokenOpen(true)}>
              Something's broken
            </Key>
          )}
        </>
      ) : (
        <Key className="nw-pill nw-pill--wide nw-ac__key" act="click" onPress={() => { setFinishError(null); setFinishOpen(true); }}>
          I'm happy: finish my app
        </Key>
      ))}
      {brokenOpen && (
        <Sheet title="Something's broken" description={BROKEN_HINT} onClose={() => setBrokenOpen(false)}>
          <p className="nw-body">Open your app, tap the notes panel and send your list once. If it isn't connected yet, tap Connect my app above.</p>
          <div className="nw-row nw-sheet__keys">
            <Key className="nw-pill nw-grow" act="click" data-autofocus onPress={() => setBrokenOpen(false)}>Got it</Key>
          </div>
        </Sheet>
      )}
      {finishOpen && (
        <Sheet title="Finish your app?" description="We'll pack it up for you to download. There are no more rounds after this."
          onClose={() => { if (busy !== 'finish') setFinishOpen(false); }}>
          {finishError && <p className="nw-error" role="alert">{finishError}</p>}
          <div className="nw-row nw-sheet__keys">
            <Key className="nw-pill nw-grow" act="click" data-autofocus onPress={() => setFinishOpen(false)}>Not yet</Key>
            <Key tone="dark" className="nw-pill nw-grow" act="click" disabled={busy === 'finish'} onPress={() => void finish()}>
              {busy === 'finish' ? 'Finishing…' : 'Yes, finish my app'}
            </Key>
          </div>
        </Sheet>
      )}
    </>
  );
}
