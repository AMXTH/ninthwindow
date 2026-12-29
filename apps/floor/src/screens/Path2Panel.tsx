import { useEffect, useId, useState } from 'react';
import { Key } from '@nw/ui/Key.tsx';
import { ownerFetch, OwnerError, type OwnerOrder, type OwnerPath2, type Path2HeadStart } from '../api.ts';
import { phoneCheckOpen, PhoneCheck } from './PhoneCheck.tsx';
import { BUILD_ERROR, PHONE_CHECK_FIRST, failWords, shortDate, stamp } from './parts.tsx';

/** Each job state in a few words (the fold's summary and the panel's state line). */
const STATE_WORDS: Record<OwnerPath2['state'], string> = {
  offered: 'Offered with the brief',
  queued: 'Queued',
  awaiting_first: 'Waiting on the first half',
  in_progress: 'In progress',
  awaiting_second: 'Halfway check sent: waiting on the second half',
  finishing: 'Second half paid: finish the build',
  complete: 'Finished app delivered',
  stopped: "Client stopped the build — send them what's built so far",
  cancelled: 'Cancelled',
};

/** The stages where an offer the client has not answered still means something. */
const OFFER_STAGES: readonly OwnerOrder['order']['stage'][] = ['brief', 'full_build', 'complete'];

/**
 * Whether the order shows its Full build fold: it has a job, and either the order is at brief, full_build or complete,
 * or the job moved past 'offered' (chosen or cancelled: history). An offer left 'offered' after the client built the
 * $39 version or said no thanks is stale and stays hidden.
 */
export const path2Shown = (o: OwnerOrder) =>
  !!o.path2 && (OFFER_STAGES.includes(o.order.stage) || o.path2.state !== 'offered');

/** The fold's summary is one short line (it does not wrap): the longer states in fewer words. */
const SHORT_WORDS: Partial<Record<OwnerPath2['state'], string>> = {
  awaiting_second: 'Halfway check sent',
  finishing: 'Second half paid: finish it',
  complete: 'Delivered',
  stopped: 'Client stopped',
};

/** Where the client stopped the build (0038), as the server's timeline says it (_shared/timeline.ts path2StoppedAt). */
const STOPPED_AT: Record<NonNullable<OwnerPath2['stoppedFrom']>, string> = {
  in_progress: 'mid-build', awaiting_second: 'at the halfway check', finishing: 'while finishing',
};

/** The panel's state line: the state's words; a stopped job says where the client stopped. */
const stateWords = (p: OwnerPath2) => (p.state === 'stopped' && p.stoppedFrom
  ? `Client stopped the build ${STOPPED_AT[p.stoppedFrom]} — send them what's built so far` : STATE_WORDS[p.state]);

/** The Full build fold's summary: the job's state (in progress: and the robot's head start), or '' when there is none. */
export const path2Summary = (p: OwnerPath2 | null | undefined) => {
  if (!p) return '';
  const h = p.headStart;
  if (p.state === 'in_progress' && h) {
    if (h.status === 'starting' || h.status === 'running') return 'In progress: the robot is building';
    if (h.status === 'ok') return 'In progress: head start ready';
  }
  return SHORT_WORDS[p.state] ?? STATE_WORDS[p.state];
};

type Action = 'path2_start' | 'path2_halfway' | 'path2_deliver' | 'path2_cancel';

const ACTION_DONE: Record<Action, (emailed: boolean) => string> = {
  path2_start: (e) => (e ? 'Started. The client was emailed the link to pay the first half.'
    : "Started. The email didn't go: tell the client to pay the first half from their order page."),
  path2_halfway: (e) => (e ? 'Halfway check sent. The client was emailed the preview and the link to pay the second half.'
    : "Halfway check sent. The email didn't go: tell the client to look at their order page."),
  path2_deliver: (e) => (e ? 'Delivered. The client was emailed the link to their finished app.'
    : "Delivered. The email didn't go: send the client the link yourself."),
  path2_cancel: () => 'Cancelled.',
};

const STOPPED_MEANWHILE = "The client stopped the build before the halfway email went, so it wasn't sent. Send them what's built so far.";

/** The states where the job no longer moves (no slots line, no finish date). */
const ENDED: readonly OwnerPath2['state'][] = ['complete', 'stopped', 'cancelled'];

/** Head starts in all an order may have (SQL start_build, 0043); failed ones are not counted (0050). */
const HEAD_START_MAX = 3;
/** From the halfway check on the robot can keep fixing and finishing (0048): this many builds in all. */
const BUILD_MAX = 6;
const HEAD_START_ERROR: Record<string, string> = {
  ...BUILD_ERROR,
  wrong_stage: "The robot builds only once the first half is paid and until the app is delivered. Look again.",
  limit: 'The robot has run as often as it can for this order: build the rest by hand.',
  // the plan comes with the brief and can't be changed at this stage
  no_plan: "This order has no build plan (it comes with the brief), so the robot can't start. Build it by hand.",
};
const headRunning = (h: Path2HeadStart | null | undefined) => !!h && (h.status === 'starting' || h.status === 'running');

/** The head start's state in a few words: running, ready (with the robot's summary), failed or stopped. */
function headWords(h: Path2HeadStart): string {
  const by = h.startedBy === 'auto' ? 'started automatically' : 'started by you';
  if (headRunning(h)) return `Robot head start: building${h.startedAt ? ` since ${stamp(h.startedAt)}` : ''} · ${by}`;
  if (h.status === 'ok') return `Robot head start ready${h.finishedAt ? ` ${stamp(h.finishedAt)}` : ''}: review it, then send the halfway check`;
  if (h.status === 'stopped') return 'Robot head start stopped';
  return `Robot head start failed${h.summary ? `: ${h.summary}` : ''}`;
}

/**
 * The halfway check's fields as the head start filled them (0043): only fields still empty are filled, so the owner's
 * own words are never overwritten; one item a line.
 */
export function prefilled(
  now: { preview: string; built: string; left: string }, h: Path2HeadStart | null | undefined,
): { preview: string; built: string; left: string } {
  const f = h?.status === 'ok' ? h.prefill : null;
  if (!f) return now;
  return {
    preview: now.preview.trim() ? now.preview : f.previewUrl,
    built: now.built.trim() ? now.built : f.done.join('\n'),
    left: now.left.trim() ? now.left : f.left.join('\n'),
  };
}

/** A dollar amount as the quote shows it ($135.00). */
const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/**
 * The order's full (Path 2) build: what was quoted (title, items, the quote lines), where the job is, the estimated
 * finish (ET) and the halves paid, with the owner's keys as the state allows: Start the build (queued; 409 full when
 * every slot is taken), the halfway check (in progress: a preview link, what is built and what is left, one item a line;
 * then Send the halfway check), Deliver the finished app (finishing: the app link), and Cancel the full build (queued or
 * waiting on the first half; Withdraw the offer while it is only offered), which asks first. The halfway check once sent
 * stays in view; a job the client stopped (at any point after the start) says where, and to send them what's built so far.
 */
export function Path2Panel({ order, onChanged }: { order: OwnerOrder; onChanged: () => void | Promise<void> }) {
  const p = order.path2;
  const s = order.path2Settings;
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [preview, setPreview] = useState('');
  const [built, setBuilt] = useState('');
  const [left, setLeft] = useState('');
  const [appUrl, setAppUrl] = useState('');
  const [note, setNote] = useState('');
  const ids = { preview: useId(), built: useId(), left: useId(), app: useId(), note: useId() };
  const head = p?.headStart ?? null;
  // a finished head start fills the halfway check once (fields the owner already typed are kept)
  const fillKey = head?.status === 'ok' && head.prefill ? head.id : null;
  useEffect(() => {
    if (fillKey === null) return;
    const next = prefilled({ preview, built, left }, head);
    setPreview(next.preview);
    setBuilt(next.built);
    setLeft(next.left);
    // only when a new head start becomes ready, not on every keystroke
  }, [fillKey]);
  if (!p || !path2Shown(order)) return null;

  const slotsLine = s ? `${s.busy} of ${s.slots} jobs in progress` : null;
  const errorWords: Record<string, string> = {
    full: `Every slot is taken (${s ? `${s.busy} of ${s.slots}` : 'all'} jobs in progress). Finish or cancel one first, or allow more jobs at once in Settings.`,
    wrong_state: 'This job has moved on. Look again.',
    no_job: 'This order has no full build.',
    preview_url: 'The preview link must start with https:// (500 characters at most).',
    done: 'Built so far: 1 to 10 lines, each 160 characters at most.',
    left: 'Still to build: 1 to 10 lines, each 160 characters at most.',
    phone_check: PHONE_CHECK_FIRST,
    app_url: 'The app link must start with https:// (500 characters at most).',
  };

  const run = async (action: Action, extra: Record<string, string> = {}) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await ownerFetch<{ state: string; emailed?: boolean }>('owner-order', { body: JSON.stringify({ orderId: order.order.id, action, ...extra }) });
      setAsking(false);
      // the client stopped while the halfway check was being sent: owner-order emails nothing (0038)
      setDone(action === 'path2_halfway' && r.state === 'stopped' ? STOPPED_MEANWHILE : ACTION_DONE[action](r.emailed === true));
      await onChanged();
    } catch (e) {
      setError(e instanceof OwnerError && errorWords[e.code] ? errorWords[e.code]! : failWords(e));
      if (e instanceof OwnerError && e.status === 409) await onChanged();
    } finally {
      setBusy(false);
    }
  };

  /** Robot head start (owner-build head_start, 0043): a robot build of the full version; the order reloads after. */
  const startHead = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await ownerFetch('owner-build', { body: JSON.stringify({ orderId: order.order.id, action: 'head_start', ...(note.trim() ? { note: note.trim() } : {}) }) });
      setNote('');
      setDone(later ? "The robot is building. You'll get an alert when it's ready to review." : "Head start started. You'll get an alert when it's ready to review.");
      await onChanged();
    } catch (e) {
      setError(e instanceof OwnerError && HEAD_START_ERROR[e.code] ? HEAD_START_ERROR[e.code]! : failWords(e));
      if (e instanceof OwnerError && e.status === 409) await onChanged();
    } finally {
      setBusy(false);
    }
  };
  const later = p.state === 'awaiting_second' || p.state === 'finishing';
  const canHead = (p.state === 'in_progress' || (later && !!head)) && !headRunning(head) && (head?.count ?? 0) < (later ? BUILD_MAX : HEAD_START_MAX);

  const locked = phoneCheckOpen(order);
  const canCancel = p.state === 'offered' || p.state === 'queued' || p.state === 'awaiting_first';
  const cancelLabel = p.state === 'offered' ? 'Withdraw the offer' : 'Cancel the full build';
  const cancelQuestion = p.state === 'offered'
    ? 'Withdraw the offer? The client can still build the $39 version.'
    : `Cancel the full build? The order is declined${p.state === 'awaiting_first' ? ' and its payment page closed' : ''}. Tell the client yourself.`;

  return (
    <section className="nw-card fl-path2" aria-label="Full build">
      <h2>{p.kind === 'recommended' ? 'The recommended version' : 'The full version'}</h2>
      <p className="nw-sm"><b>{stateWords(p)}</b>{slotsLine && !ENDED.includes(p.state) ? ` · ${slotsLine}` : ''}</p>
      {p.items.length > 0 && <ul className="fl-path2__items">{p.items.map((i) => <li key={i}>{i}</li>)}</ul>}
      <ul className="fl-plain fl-quote__lines" aria-label="The quote">
        {p.lines.map((l) => <li key={l} className={l.startsWith('Total:') ? 'fl-quote__total' : undefined}>{l}</li>)}
      </ul>
      {p.eta && !ENDED.includes(p.state) && <p className="nw-sm">Estimated finish: {shortDate(`${p.eta}T12:00:00Z`)}</p>}
      <p className="nw-sm">First half {usd(p.halfCents)}{p.firstPaidAt ? ` · First half paid ${stamp(p.firstPaidAt)}` : ''}</p>
      <p className="nw-sm">Second half {usd(p.totalCents - p.halfCents)}{p.secondPaidAt ? ` · Second half paid ${stamp(p.secondPaidAt)}` : ''}</p>
      {p.halfway && (
        <div className="fl-path2__halfway" aria-label="The halfway check">
          <p className="nw-sm"><b>Halfway check</b>{p.halfway.at ? ` · sent ${stamp(p.halfway.at)}` : ''} · {' '}
            <a href={p.halfway.previewUrl} target="_blank" rel="noopener noreferrer">Open the halfway preview</a></p>
          <p className="nw-sm">Built so far</p>
          <ul className="fl-path2__items">{p.halfway.done.map((l, i) => <li key={i}>{l}</li>)}</ul>
          <p className="nw-sm">Still to build</p>
          <ul className="fl-path2__items">{p.halfway.left.map((l, i) => <li key={i}>{l}</li>)}</ul>
        </div>
      )}
      {head && (
        <div className="fl-path2__head" aria-label="Robot head start">
          <p className="nw-sm"><b>{headWords(head)}</b></p>
          {/* a key, not a text link (2026-12-19: the owner sent a halfway check without finding the preview) */}
          {head.status === 'ok' && head.previewUrl && (
            <a className="nw-key fl-path2__preview" href={head.previewUrl} target="_blank" rel="noopener noreferrer">Preview the head start</a>
          )}
          {head.status === 'ok' && head.summary && <p className="nw-sm">{head.summary}</p>}
          {head.status === 'ok' && head.report && (
            <div className="fl-path2__report" aria-label="What the robot built">
              {head.report.note && <p className="nw-sm"><b>Robot's halfway note:</b> {head.report.note}</p>}
              <p className="nw-sm">Built ({head.report.built.length})</p>
              {head.report.built.length > 0 && <ul className="fl-path2__items">{head.report.built.map((l, i) => <li key={i}>{l}</li>)}</ul>}
              <p className="nw-sm">Not built ({head.report.left.length})</p>
              {head.report.left.length > 0 && <ul className="fl-path2__items">{head.report.left.map((l, i) => <li key={i}>{l}</li>)}</ul>}
            </div>
          )}
          {head.status === 'ok' && p.state === 'in_progress' && (
            <p className="nw-sm">Nothing goes to the client by itself. Check it, then send the halfway check below (it's filled in from
              the head start; change anything you like).</p>
          )}
        </div>
      )}
      {(p.state === 'in_progress' || p.state === 'awaiting_second' || p.state === 'finishing') && !headRunning(head) && (
        <PhoneCheck order={order} onChanged={onChanged} onFaults={canHead && head ? setNote : undefined} />
      )}
      {p.appUrl && <p className="nw-sm">Finished app: <a href={p.appUrl} target="_blank" rel="noopener noreferrer">{p.appUrl}</a></p>}
      {done && <p className="fl-ok" role="status">{done}</p>}
      {error && <p className="nw-error" role="alert">{error}</p>}
      {asking ? (
        <div className="fl-confirm" role="group" aria-label="Confirm">
          <p>{cancelQuestion}</p>
          <div className="nw-row">
            <Key act="click" tone="flag" disabled={busy} onPress={() => void run('path2_cancel')}>Yes, cancel</Key>
            <Key act="click" disabled={busy} onPress={() => setAsking(false)}>Keep it</Key>
          </div>
        </div>
      ) : (
        <div className="fl-keys">
          {p.state === 'queued' && <Key act="click" tone="dark" disabled={busy} onPress={() => void run('path2_start')}>Start the build</Key>}
          {canHead && head && (
            <div className="fl-path2__form" role="group" aria-label="Build again">
              <label className="nw-label" htmlFor={ids.note}>What to fix or finish (optional)</label>
              <textarea id={ids.note} className="nw-field fl-build__note" maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
              {later && <p className="nw-sm">It makes a new preview for you. The client keeps the one you sent.</p>}
            </div>
          )}
          {canHead && (
            <Key act="click" disabled={busy} onPress={() => void startHead()}>{!head ? 'Robot head start' : later ? 'Build again' : 'Run the head start again'}</Key>
          )}
          {p.state === 'in_progress' && (
            <div className="fl-path2__form" role="group" aria-label="The halfway check">
              <p className="nw-sm">At the halfway point, send the client a working preview and the plan for the rest. They pay the
                second half to finish, or stop and keep the halfway build.</p>
              <label className="nw-label" htmlFor={ids.preview}>Preview link (https)</label>
              <input id={ids.preview} className="nw-field" type="url" inputMode="url" maxLength={500} value={preview}
                onChange={(e) => setPreview(e.target.value)} />
              <label className="nw-label" htmlFor={ids.built}>Built so far (one item a line, up to 10)</label>
              <textarea id={ids.built} className="nw-field fl-build__note" value={built} onChange={(e) => setBuilt(e.target.value)} />
              <label className="nw-label" htmlFor={ids.left}>Still to build (one item a line, up to 10)</label>
              <textarea id={ids.left} className="nw-field fl-build__note" value={left} onChange={(e) => setLeft(e.target.value)} />
              {/^https:\/\//.test(preview.trim()) && (
                <a className="nw-key" href={preview.trim()} target="_blank" rel="noopener noreferrer">Preview what the client gets</a>
              )}
              {locked && <p className="nw-sm">{PHONE_CHECK_FIRST}</p>}
              <Key act="click" tone="dark" disabled={busy || locked}
                onPress={() => void run('path2_halfway', { previewUrl: preview.trim(), done: built, left })}>Send the halfway check</Key>
            </div>
          )}
          {p.state === 'finishing' && (
            <div className="fl-path2__form" role="group" aria-label="Deliver the finished app">
              <label className="nw-label" htmlFor={ids.app}>App link (https)</label>
              <input id={ids.app} className="nw-field" type="url" inputMode="url" maxLength={500} value={appUrl}
                onChange={(e) => setAppUrl(e.target.value)} />
              {locked && <p className="nw-sm">{PHONE_CHECK_FIRST}</p>}
              <Key act="click" tone="dark" disabled={busy || locked}
                onPress={() => void run('path2_deliver', { appUrl: appUrl.trim() })}>Deliver the finished app</Key>
            </div>
          )}
          {canCancel && <Key act="click" disabled={busy} onPress={() => { setError(null); setAsking(true); }}>{cancelLabel}</Key>}
        </div>
      )}
    </section>
  );
}
