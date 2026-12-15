import { useState } from 'react';
import { Key } from '@nw/ui/Key.tsx';
import { ownerFetch, OwnerError, type OwnerOrder, type OwnerPath2 } from '../api.ts';
import { failWords, shortDate, stamp } from './parts.tsx';

/** Each job state in a few words (the fold's summary and the panel's state line). */
const STATE_WORDS: Record<OwnerPath2['state'], string> = {
  offered: 'Offered with the brief',
  queued: 'Queued',
  awaiting_first: 'Waiting on the first half',
  in_progress: 'In progress',
  awaiting_second: 'Waiting on the second half',
  complete: 'Both halves paid',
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

/** The Full build fold's summary: the job's state, or '' when there is none. */
export const path2Summary = (p: OwnerPath2 | null | undefined) => (p ? STATE_WORDS[p.state] : '');

type Action = 'path2_start' | 'path2_ready' | 'path2_cancel';

const ACTION_DONE: Record<Action, (emailed: boolean) => string> = {
  path2_start: (e) => (e ? 'Started. The client was emailed the link to pay the first half.'
    : "Started. The email didn't go: tell the client to pay the first half from their order page."),
  path2_ready: (e) => (e ? 'Asked for the second half. The client was emailed the link.'
    : "Asked for the second half. The email didn't go: tell the client yourself."),
  path2_cancel: () => 'Cancelled.',
};

/** A dollar amount as the quote shows it ($135.00). */
const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/**
 * The order's full (Path 2) build: what was quoted (title, items, the quote lines), where the job is, the estimated
 * finish (ET) and the halves paid, with the owner's keys as the state allows: Start the build (queued; 409 full when
 * every slot is taken), Ready: ask for the second half (in progress), and Cancel the full build (queued or waiting on the
 * first half; Withdraw the offer while it is only offered), which asks first.
 */
export function Path2Panel({ order, onChanged }: { order: OwnerOrder; onChanged: () => void | Promise<void> }) {
  const p = order.path2;
  const s = order.path2Settings;
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  if (!p || !path2Shown(order)) return null;

  const slotsLine = s ? `${s.busy} of ${s.slots} jobs in progress` : null;
  const errorWords: Record<string, string> = {
    full: `Every slot is taken (${s ? `${s.busy} of ${s.slots}` : 'all'} jobs in progress). Finish or cancel one first, or allow more jobs at once in Settings.`,
    wrong_state: 'This job has moved on. Look again.',
    no_job: 'This order has no full build.',
  };

  const run = async (action: Action) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await ownerFetch<{ state: string; emailed?: boolean }>('owner-order', { body: JSON.stringify({ orderId: order.order.id, action }) });
      setAsking(false);
      setDone(ACTION_DONE[action](r.emailed === true));
      await onChanged();
    } catch (e) {
      setError(e instanceof OwnerError && errorWords[e.code] ? errorWords[e.code]! : failWords(e));
      if (e instanceof OwnerError && e.status === 409) await onChanged();
    } finally {
      setBusy(false);
    }
  };

  const canCancel = p.state === 'offered' || p.state === 'queued' || p.state === 'awaiting_first';
  const cancelLabel = p.state === 'offered' ? 'Withdraw the offer' : 'Cancel the full build';
  const cancelQuestion = p.state === 'offered'
    ? 'Withdraw the offer? The client can still build the $39 version.'
    : `Cancel the full build? The order is declined${p.state === 'awaiting_first' ? ' and its payment page closed' : ''}. Tell the client yourself.`;

  return (
    <section className="nw-card fl-path2" aria-label="Full build">
      <h2>{p.kind === 'recommended' ? 'The recommended version' : 'The full version'}</h2>
      <p className="nw-sm"><b>{STATE_WORDS[p.state]}</b>{slotsLine && p.state !== 'complete' && p.state !== 'cancelled' ? ` · ${slotsLine}` : ''}</p>
      {p.items.length > 0 && <ul className="fl-path2__items">{p.items.map((i) => <li key={i}>{i}</li>)}</ul>}
      <ul className="fl-plain fl-quote__lines" aria-label="The quote">
        {p.lines.map((l) => <li key={l} className={l.startsWith('Total:') ? 'fl-quote__total' : undefined}>{l}</li>)}
      </ul>
      {p.eta && p.state !== 'complete' && p.state !== 'cancelled' && <p className="nw-sm">Estimated finish: {shortDate(`${p.eta}T12:00:00Z`)}</p>}
      <p className="nw-sm">First half {usd(p.halfCents)}{p.firstPaidAt ? ` · First half paid ${stamp(p.firstPaidAt)}` : ''}</p>
      <p className="nw-sm">Second half {usd(p.totalCents - p.halfCents)}{p.secondPaidAt ? ` · Second half paid ${stamp(p.secondPaidAt)}` : ''}</p>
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
          {p.state === 'in_progress' && (
            <Key act="click" tone="dark" disabled={busy} onPress={() => void run('path2_ready')}>Ready: ask for the second half</Key>
          )}
          {canCancel && <Key act="click" disabled={busy} onPress={() => { setError(null); setAsking(true); }}>{cancelLabel}</Key>}
        </div>
      )}
    </section>
  );
}
