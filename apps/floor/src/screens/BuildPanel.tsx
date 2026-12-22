import { useId, useState } from 'react';
import { Key } from '@nw/ui/Key.tsx';
import { ownerFetch, OwnerError, type OwnerOrder } from '../api.ts';
import { phoneCheckOpen, PhoneCheck } from './PhoneCheck.tsx';
import { BUILD_ERROR, PHONE_CHECK_FIRST, buildEndWords, failWords, stamp } from './parts.tsx';

const MAX_PLAN = 20_000;
const MAX_NOTE = 2_000;

/** When the build starts by itself: approval plus the studio's wait. */
const autoStart = (approvedAt: string, hours: number) => new Date(Date.parse(approvedAt) + hours * 3_600_000).toISOString();

/**
 * The build robot's panel (owner-build): the build plan it follows, Build and Stop, and at testing the preview link and
 * Send back (a note, then Build again). The times come from the order: the Floor never assumes the 48 h or the wait.
 */
export function BuildPanel({ order, onChanged }: { order: OwnerOrder; onChanged: () => void | Promise<void> }) {
  const o = order.order;
  const b = order.build;
  const ids = { plan: useId(), note: useId() };
  const [plan, setPlan] = useState(order.buildPlan ?? '');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sendingBack, setSendingBack] = useState(false);
  const [note, setNote] = useState('');

  const call = async (body: Record<string, unknown>, after?: () => void) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await ownerFetch('owner-build', { body: JSON.stringify({ orderId: o.id, ...body }) });
      after?.();
      await onChanged();
    } catch (e) {
      setError(e instanceof OwnerError && BUILD_ERROR[e.code] ? BUILD_ERROR[e.code]! : failWords(e));
      // the order may have moved on (or a build is running): show what is true now
      if (e instanceof OwnerError && ['busy', 'wrong_stage', 'not_building'].includes(e.code)) await onChanged();
    } finally {
      setBusy(false);
    }
  };

  // the first delivery is running (it takes a minute or two): the keys that would start it again wait
  const delivering = b?.kind === 'deliver' && (b.status === 'starting' || b.status === 'running');
  const hasPlan = (order.buildPlan ?? '').trim() !== '';
  // before approval the brief box is the only build-plan editor
  const planInBrief = o.stage === 'submitted' || o.stage === 'brief';
  const planBox = o.stage !== 'building' && !planInBrief;
  const lastEnded = b && (b.status === 'failed' || b.status === 'stopped') && o.stage !== 'building' ? b : null;
  const endWords = lastEnded && buildEndWords(lastEnded.status, lastEnded.summary);
  // Build and Build again use the saved plan, so unsaved edits must be saved first.
  const unsaved = plan.trim() !== (order.buildPlan ?? '').trim();

  return (
    <section className="nw-card fl-build" aria-labelledby={`${ids.plan}-h`}>
      <h2 id={`${ids.plan}-h`}>Build</h2>

      {planBox && (
        <div className="fl-build__plan">
          <label className="nw-label" htmlFor={ids.plan}>Build plan</label>
          <textarea id={ids.plan} className="nw-field fl-brief__text" value={plan} maxLength={MAX_PLAN}
            onChange={(e) => { setPlan(e.target.value); setSaved(false); }} />
          <div className="nw-row">
            <Key disabled={busy || plan.trim() === ''} onPress={() => void call({ action: 'plan', text: plan }, () => setSaved(true))}>Save plan</Key>
            {saved && <span className="fl-ok" role="status">Saved</span>}
          </div>
        </div>
      )}

      {planInBrief && <p className="nw-sm">The build plan is in The brief.</p>}

      {lastEnded && <p className="nw-sm">Last build {lastEnded.status}: {endWords}</p>}

      {o.stage === 'approved' && (
        <div className="fl-build__state">
          {order.buildDueAt && <p className="nw-body">Build due {stamp(order.buildDueAt)}</p>}
          {!b && order.approvedAt && order.autoBuildHours !== null && (
            <p className="nw-sm">Auto-starts about {stamp(autoStart(order.approvedAt, order.autoBuildHours))}</p>
          )}
          <Key tone="dark" disabled={busy || !hasPlan || unsaved} onPress={() => void call({ action: 'start' })}>Build</Key>
          {!hasPlan && <p className="nw-sm">Add a build plan first</p>}
          {hasPlan && unsaved && <p className="nw-sm">Save the plan first</p>}
        </div>
      )}

      {o.stage === 'building' && (
        <div className="fl-build__state">
          <p className="nw-body">
            Building{b?.startedAt ? ` since ${stamp(b.startedAt)}` : ''} · started by {b?.startedBy === 'auto' ? 'automatically' : 'you'}
          </p>
          <Key disabled={busy} onPress={() => void call({ action: 'stop' })}>Stop</Key>
        </div>
      )}

      {o.stage === 'testing' && (
        <div className="fl-build__state">
          <div className="fl-keys">
            {order.previewUrl && <a className="nw-key nw-key--dark" href={order.previewUrl} target="_blank" rel="noopener noreferrer">Open preview</a>}
            {!delivering && <Key act="click" tone="mint" disabled={busy || phoneCheckOpen(order)} onPress={() => void call({ action: 'deliver' })}>Deliver</Key>}
            {!delivering && <Key disabled={busy} onPress={() => setSendingBack((s) => !s)}>Send back</Key>}
          </div>
          {delivering && <p className="nw-body" role="status">Delivering…</p>}
          {!delivering && phoneCheckOpen(order) && <p className="nw-sm">{PHONE_CHECK_FIRST}</p>}
          {!delivering && <PhoneCheck order={order} onChanged={onChanged} onFaults={(n) => { setNote(n); setSendingBack(true); }} />}
          {sendingBack && !delivering && (
            <div className="fl-build__plan">
              <label className="nw-label" htmlFor={ids.note}>What should change?</label>
              <textarea id={ids.note} className="nw-field fl-build__note" value={note} maxLength={MAX_NOTE} onChange={(e) => setNote(e.target.value)} />
              <p className="nw-sm">{note.length.toLocaleString('en-US')} / {MAX_NOTE.toLocaleString('en-US')} characters</p>
              <Key tone="dark" disabled={busy || unsaved} onPress={() => void call({ action: 'start', ...(note.trim() ? { note } : {}) }, () => { setSendingBack(false); setNote(''); })}>
                Build again
              </Key>
              {unsaved && <p className="nw-sm">Save the plan first</p>}
            </div>
          )}
        </div>
      )}

      {error && <p className="nw-error" role="alert">{error}</p>}
    </section>
  );
}
