import { FullPictures } from './BriefPictures.tsx';
import { useId, useState, type ReactNode } from 'react';
import type { OrderView, Path2View } from '../api.ts';
import { Card } from '../ui/Card.tsx';
import { HoldButton } from '../ui/HoldButton.tsx';
import { Key } from '../ui/Key.tsx';
import { Pill } from '../ui/Pill.tsx';
import { Sheet } from '../ui/Sheet.tsx';
import { dollars } from './Plan.tsx';

/** A stored Eastern date (YYYY-MM-DD) as 'Fri Dec 19', read as that same day wherever the device is. */
export function etaDay(eta: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
    .formatToParts(new Date(`${eta}T12:00:00Z`)).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.month} ${p.day}`;
}

/** Whole dollars, as the buttons say them ($269). */
const whole = (cents: number) => `$${Math.round(cents / 100)}`;
const WORDS = ['no', 'one', 'two', 'three', 'four', 'five'];
const TITLE = { full: 'The full version', recommended: 'The recommended version' } as const;

/** **bold** in a quote item (the owner's suggestions use it), the rest as plain text. */
function Rich({ text }: { text: string }) {
  const parts = text.split(/\*\*(.+?)\*\*/g);
  return <>{parts.map((p, i) => (i % 2 ? <b key={i}>{p}</b> : p))}</>;
}

/** A quote line "Label: $x.xx" as its label and amount (split at the last ": "). */
function splitLine(line: string): [string, string] {
  const at = line.lastIndexOf(': ');
  return at < 0 ? [line, ''] : [line.slice(0, at), line.slice(at + 2)];
}

/** The price breakdown behind "See where the money goes", the total and the do-it-yourself comparison. */
function MoneyFold({ p, open }: { p: Path2View; open: boolean }) {
  const rows = p.lines.filter((l) => !l.startsWith('Total:'));
  return (
    <details className="nw-paths__fold" open={open || undefined}>
      <summary className="nw-paths__summary">See where the money goes</summary>
      <dl className="nw-paths__lines">
        {rows.map((l) => {
          const [label, amount] = splitLine(l);
          return <div key={l}><dt>{label}</dt><dd>{amount}</dd></div>;
        })}
        <div className="nw-paths__total"><dt>Total</dt><dd>{whole(p.totalCents)}</dd></div>
      </dl>
      <div className="nw-paths__diy">
        <p className="nw-paths__diyhead">Doing it yourself</p>
        <ul>{p.diy.map((l) => <li key={l}>{l}</li>)}</ul>
      </div>
    </details>
  );
}

type Props = {
  view: OrderView;
  /** The $39 version can be approved now (the hold is in place). */
  canApprove: boolean;
  /** The quoted version can be chosen now. */
  canChoose: boolean;
  canDecline: boolean;
  busy: boolean;
  onApprove: () => void;
  onChoose: () => void;
  onDecline: () => void;
  /** Shown under the cards (an error after a tap). */
  children?: ReactNode;
};

/**
 * The brief stage of a $39 order (Plan 4a, mockup three-options-mockup-v2 screens 1 and 2): "Pick how you'd like it
 * built". A full-version quote (a trimmed idea): the full card on top, then the $39 card. A recommended quote (the idea
 * fits): the $39 card first, then the recommended card with "Our pick". No quote: the $39 card alone. Then "No thanks,
 * I'll keep my brief" (the decline sheet). Both builds are hold to confirm.
 */
export function BriefPaths({ view, canApprove, canChoose, canDecline, busy, onApprove, onChoose, onDecline, children }: Props) {
  const [hint, setHint] = useState<'basic' | 'path2' | null>(null);
  const headId = useId();
  const p = view.path2 && view.path2.state === 'offered' ? view.path2 : null;
  const hold = dollars(view.holdCents);
  const held = view.paymentState === 'held';
  const shortPress = (which: 'basic' | 'path2') => {
    setHint(which);
    window.setTimeout(() => setHint((h) => (h === which ? null : h)), 2000);
  };

  const basic = (
    <Card className="nw-paths__card" data-testid="path-basic">
      <span className="nw-chip nw-chip--grey">Ready in days</span>
      <h3 className="nw-paths__title">The $39 version</h3>
      <p className="nw-paths__lede">
        {p?.kind === 'recommended' ? 'Everything in your brief, working on your phone.' : 'The main job, working on your phone. You keep improving it with your own AI.'}
      </p>
      <ul className="nw-paths__items">
        <li>Phone only, one person</li>
        <li>Notes you can speak, ready to send to your AI</li>
        <li>We fix it once if something's broken</li>
      </ul>
      <p className="nw-paths__price"><b>{hold}</b><span>{held ? 'more, already held on your card' : 'more, held on your card'}</span></p>
      {canApprove && (
        <>
          <HoldButton label="Build the $39 version" tone="light" className="nw-pill--wide nw-hold--wrap" disabled={busy}
            onHold={onApprove} onShortPress={() => shortPress('basic')} />
          {hint === 'basic' && <p className="nw-sm nw-paths__fine" aria-live="polite">Press and hold to build the $39 version.</p>}
        </>
      )}
    </Card>
  );

  const quoted = p && (
    <Card className={`nw-paths__card${p.kind === 'recommended' ? ' nw-paths__card--pick' : ''}`} tone={p.kind === 'recommended' ? 'mint' : 'white'}
      data-testid="path-quoted">
      {p.kind === 'recommended' && <span className="nw-paths__badge">Our pick</span>}
      <span className="nw-chip">{p.kind === 'recommended' ? 'Your app, plus our ideas' : 'Everything you asked for'}</span>
      <h3 className="nw-paths__title">{TITLE[p.kind]}</h3>
      <p className="nw-paths__lede">
        {p.kind === 'recommended'
          ? `Your brief, plus ${WORDS[p.items.length] ?? p.items.length} ${p.items.length === 1 ? 'thing' : 'things'} we think would make it great:`
          : 'Your whole idea, finished by us.'}
      </p>
      {p.items.length > 0 && (
        <ul className="nw-paths__items">{p.items.map((i) => <li key={i}><Rich text={i} /></li>)}</ul>
      )}
      <FullPictures mockups={view.brief?.fullMockups} kind={p.kind} />
      <p className="nw-paths__price"><b>{whole(p.totalCents)}</b><span>after your {hold} credit</span></p>
      <p className="nw-sm nw-paths__when">
        Half to start, half at the halfway check{p.eta && <> · Estimated finish <b className="nw-paths__eta">{etaDay(p.eta)}</b></>}
      </p>
      <MoneyFold p={p} open={p.kind === 'full'} />
      {canChoose && (
        <>
          <HoldButton label={`Build the ${p.kind} version (${whole(p.totalCents)})`} className="nw-pill--wide nw-hold--wrap" disabled={busy}
            onHold={onChoose} onShortPress={() => shortPress('path2')} />
          <p className="nw-sm nw-paths__fine" aria-live="polite">
            {hint === 'path2' ? `Press and hold to build the ${p.kind} version.`
              : `Hold to confirm.${held ? ` Your ${hold} hold is released.` : ''}${p.kind === 'full' ? ' Nothing is charged until your build starts.' : ''}`}
          </p>
        </>
      )}
    </Card>
  );

  return (
    <section className="nw-paths" aria-labelledby={p ? headId : undefined}>
      {p && <h2 id={headId} className="nw-paths__head">Pick how you'd like it built</h2>}
      {p?.kind === 'full' ? <>{quoted}{basic}</> : <>{basic}{quoted}</>}
      {children}
      {canDecline && (
        <div className="nw-paths__no">
          <Key className="nw-paths__link" act="click" onPress={onDecline}>No thanks, I'll keep my brief</Key>
          <p className="nw-sm">{held ? `Your ${hold} hold is released. ` : ''}The brief is yours either way.</p>
        </div>
      )}
    </section>
  );
}

/** The halfway check (0038): try the preview, what is built and what is left. */
function HalfwayCheck({ check }: { check: NonNullable<Path2View['halfway']> }) {
  return (
    <div className="nw-full__halfway" data-testid="halfway">
      <a className="nw-key nw-pill nw-pill--wide nw-full__pay nw-full__preview" href={check.previewUrl} target="_blank" rel="noopener noreferrer">Try the halfway build</a>
      <h3 className="nw-full__head">Built so far</h3>
      <ul className="nw-paths__items">{check.done.map((l, i) => <li key={i}>{l}</li>)}</ul>
      <h3 className="nw-full__head">Still to build</h3>
      <ul className="nw-paths__items">{check.left.map((l, i) => <li key={i}>{l}</li>)}</ul>
    </div>
  );
}

/** The states the client can stop the build from (0038): any point after the start. Before it, the owner cancels. */
const STOPPABLE: readonly Path2View['state'][] = ['in_progress', 'awaiting_second', 'finishing'];

/** Why a stop did not go through: the words to show, and changed when the order moved on since the page showed it (the
 * sheet then closes, so the client looks at the fresh page before deciding again). */
export type StopProblem = { text: string; changed: boolean };

/**
 * Stage full_build (mockup screen 3), and a chosen full build once it is complete or stopped. Queued: their spot is
 * saved, with the estimated finish and nothing to pay yet. Awaiting the first half: Pay the first half, a link to the
 * Checkout page (or, when the page has none yet, a button that asks order-full for one). In progress: building to the
 * halfway check. At the halfway check (awaiting_second): the preview, what is built and what is left, "Pay the second
 * half ($X) and finish" (a link, or the same button when the emailed page expired). Finishing: paid in full. Complete:
 * the finished app's link. From the start on (in progress, at the halfway check, finishing) the client can end it: a
 * quiet secondary key ("Stop and take what's built"; at the halfway check "Stop here and keep the halfway build") asks
 * first in a sheet that says plainly they get what's built and what they paid isn't refunded. Not at a halfway check with
 * no check stored (a job from the old flow, before 0038). The stop is sent with the state the page shows; if the order
 * moved on meanwhile (the second half just paid) the sheet closes and the card says so. Stopped: what's built is on its
 * way. The money row's last line: "Due at halfway", "Paid at halfway" once the second half is paid (finishing, complete,
 * or stopped while finishing), "Second half: not charged" when stopped before it.
 */
export function FullBuild({ view, onPayFirst, paying, error, onStop }: {
  view: OrderView; onPayFirst: () => void; paying: boolean; error: string | null;
  /** Stop the build from the state the page shows: resolves null once stopped, else why not. */
  onStop: (from: Path2View['state']) => Promise<StopProblem | null>;
}) {
  const [stopOpen, setStopOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const [stopNote, setStopNote] = useState<string | null>(null);
  const p = view.path2;
  if (!p) {
    return (
      <Card className="nw-order__note">
        <p className="nw-body">You chose the full version. We'll email you as it moves along.</p>
      </Card>
    );
  }
  const second = p.totalCents - p.halfCents;
  const firstPaid = ['in_progress', 'awaiting_second', 'finishing', 'complete', 'stopped'].includes(p.state);
  const secondPaid = p.state === 'finishing' || p.state === 'complete' || (p.state === 'stopped' && p.stoppedFrom === 'finishing');
  const paidSoFar = view.feeCents + (firstPaid ? p.halfCents : 0) + (secondPaid ? second : 0);
  const waiting = p.state === 'queued' || p.state === 'awaiting_first';
  const ended = p.state === 'complete' || p.state === 'stopped';
  const title: Record<string, string> = {
    queued: 'Your spot is saved', awaiting_first: 'Ready to start', in_progress: "We're building it",
    awaiting_second: 'Your halfway check', finishing: "We're finishing it", complete: 'All paid', stopped: 'You stopped the build',
  };
  const body: Record<string, string> = {
    queued: `You're in the queue. We'll email you the day your build starts, with the link to pay the first half (${dollars(p.halfCents)}).`,
    awaiting_first: `Your build can start now. Pay the first half (${dollars(p.halfCents)}) and we begin.`,
    in_progress: "First half paid. We'll email you at the halfway check, with a working preview to try.",
    awaiting_second: "Try what's built so far. To finish, pay the second half. Or stop here and keep the halfway build.",
    finishing: "Both halves are paid. We'll email you the link to your finished app.",
    complete: 'Thanks! Both halves are paid.',
    stopped: "Nothing more is charged, and what you paid isn't refunded.",
  };
  // a job at the halfway check with no check stored is from the old flow (before 0038): no stop there
  const canStop = STOPPABLE.includes(p.state) && !(p.state === 'awaiting_second' && !p.halfway);
  const atHalfway = p.state === 'awaiting_second';
  const stopLabel = atHalfway ? 'Stop here and keep the halfway build' : "Stop and take what's built";
  const payLabel = p.state === 'awaiting_second' ? `Pay the second half (${dollars(second)}) and finish` : `Pay the first half (${dollars(p.halfCents)})`;
  const stop = async () => {
    setStopping(true);
    setStopError(null);
    setStopNote(null);
    const problem = await onStop(p.state);
    setStopping(false);
    if (problem?.changed) {
      setStopOpen(false);
      setStopNote(problem.text);
    } else if (problem) setStopError(problem.text);
    else setStopOpen(false);
  };
  return (
    <>
      <Card className="nw-full" data-testid="full-build">
        <span className="nw-chip">{TITLE[p.kind]} · {whole(p.totalCents)}</span>
        <h2 className="nw-paths__title">{title[p.state] ?? 'Your full build'}</h2>
        <p className="nw-paths__lede">{body[p.state] ?? ''}</p>
        {p.halfway && ['awaiting_second', 'finishing', 'stopped'].includes(p.state) && <HalfwayCheck check={p.halfway} />}
        {p.state === 'complete' && p.appUrl && (
          <a className="nw-key nw-key--dark nw-pill nw-pill--wide nw-full__pay" href={p.appUrl} target="_blank" rel="noopener noreferrer">Open your app</a>
        )}
        {p.eta && !ended && (
          <div>
            <p className="nw-full__date">{etaDay(p.eta)}</p>
            <p className="nw-sm">Estimated finish</p>
          </div>
        )}
        <div className="nw-full__money">
          <div><span className="nw-sm">Paid so far</span><b>{dollars(paidSoFar)}</b></div>
          <div><span className="nw-sm">Due at start</span><b>{dollars(p.halfCents)}</b></div>
          {secondPaid ? <div><span className="nw-sm">Paid at halfway</span><b>{dollars(second)}</b></div>
            : p.state === 'stopped' ? <div><span className="nw-sm">Second half</span><b className="nw-full__words">not charged</b></div>
              : <div><span className="nw-sm">Due at halfway</span><b>{dollars(second)}</b></div>}
        </div>
        {p.payUrl && (p.state === 'awaiting_first' || p.state === 'awaiting_second') ? (
          <a className="nw-key nw-key--dark nw-pill nw-pill--wide nw-full__pay" href={p.payUrl}>{payLabel}</a>
        ) : (p.state === 'awaiting_first' || p.state === 'awaiting_second') && (
          <Pill tone="dark" wide className="nw-full__pay" disabled={paying} onPress={onPayFirst}>{paying ? 'Opening…' : payLabel}</Pill>
        )}
        {error && <p className="nw-error" role="alert">{error}</p>}
        {stopNote && <p className="nw-error" role="alert">{stopNote}</p>}
        {canStop && (
          <div className="nw-paths__no">
            <Key className="nw-paths__link" act="click" onPress={() => { setStopError(null); setStopNote(null); setStopOpen(true); }}>
              {stopLabel}
            </Key>
            <p className="nw-sm">{atHalfway ? "You keep what's built so far and pay nothing more."
              : "We send you what's built so far. What you've paid isn't refunded."}</p>
          </div>
        )}
      </Card>
      {waiting && (
        <Card className="nw-full">
          <h2 className="nw-paths__title">Changed your mind?</h2>
          <p className="nw-paths__lede">Nothing's charged until your build starts. Reply to any email from us to cancel.</p>
        </Card>
      )}
      {stopOpen && canStop && (
        <Sheet title={atHalfway ? 'Stop at the halfway check?' : 'Stop the build?'}
          description={"We'll stop work and send you everything built so far. What you've paid covers the work started, so it"
            + ` isn't refunded.${atHalfway ? ' The second half is never charged.' : ''} This can't be undone.`}
          onClose={() => { if (!stopping) setStopOpen(false); }}>
          {stopError && <p className="nw-error" role="alert">{stopError}</p>}
          <div className="nw-row nw-sheet__keys">
            <Key className="nw-pill nw-grow" act="click" data-autofocus onPress={() => setStopOpen(false)}>Keep going</Key>
            <Pill tone="dark" className="nw-grow" disabled={stopping} onPress={() => void stop()}>
              {stopping ? 'Stopping…' : atHalfway ? 'Stop here' : 'Stop the build'}
            </Pill>
          </div>
        </Sheet>
      )}
    </>
  );
}
