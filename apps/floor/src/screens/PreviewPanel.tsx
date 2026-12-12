import { useId, useState } from 'react';
import { Key } from '@nw/ui/Key.tsx';
import { ownerFetch, OwnerError, type OwnerOrder, type SketchAnswer } from '../api.ts';
import { BUILD_ERROR, failWords, soonStamp } from './parts.tsx';

/** At most 3 sketches per order. */
export const MAX_SKETCHES = 3;
/** owner-build's limit on a Make again note. */
const MAX_NOTE = 2_000;

/** owner-build's answers to Make preview, in plain words. */
const SKETCH_WORDS: Record<string, string> = {
  busy: 'A sketch is being made already. Wait for it to finish.',
  limit: `All ${MAX_SKETCHES} sketches are used.`,
  no_plan: 'Add a build plan first.',
  no_preview: "This order didn't add the Clickable preview.",
  wrong_stage: "This order isn't waiting on a brief, so no sketch can be made.",
  not_found: 'This order no longer exists.',
};

const live = (st: string) => st === 'starting' || st === 'running';

/**
 * The Clickable preview (plan 3a-3 §5), shown only for an order with the add-on: Make preview starts a sketch run of the
 * robot (owner-build 'sketch') with the brief box's build plan, which the server saves first (R5); without a plan the
 * key waits and says why. Then the latest sketch's state (making, ready, failed), its link, and Make again… with a short
 * note, until the 3 sketches are used. `plan` is the brief box's current build plan (the phone's copy, else the saved one).
 */
export function PreviewPanel({ order, plan, onChanged }: { order: OwnerOrder; plan: string; onChanged: () => void | Promise<void> }) {
  const sketches = order.sketches ?? [];
  const latest = sketches[0] ?? null;
  const n = sketches.length;
  const left = Math.max(0, MAX_SKETCHES - n);
  const making = !!latest && live(latest.status);
  const hasPlan = plan.trim() !== '';
  const noteId = useId();
  const [again, setAgain] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const make = async (withNote: boolean) => {
    if (busy || !hasPlan) return;
    setBusy(true);
    setError(null);
    try {
      const text = note.trim();
      await ownerFetch<SketchAnswer>('owner-build', {
        body: JSON.stringify({ orderId: order.order.id, action: 'sketch', plan, ...(withNote && text ? { note: text } : {}) }),
      });
      setAgain(false);
      setNote('');
      await onChanged();
    } catch (e) {
      const code = e instanceof OwnerError ? e.code : '';
      setError(SKETCH_WORDS[code] ?? BUILD_ERROR[code] ?? failWords(e));
      // a sketch may be running already, or the order moved on: show what is true now
      if (e instanceof OwnerError && e.status === 409) await onChanged();
    } finally {
      setBusy(false);
    }
  };

  const state = !latest ? null
    : making ? `Making sketch ${n}…`
    : latest.status === 'ok' ? `Sketch ${n} ready`
    : `Sketch ${n} ${latest.status === 'stopped' ? 'stopped' : 'failed'}`;

  return (
    <div className="fl-sketchpanel">
      <div className="fl-sketchpanel__top">
        <p className="nw-sm nw-grow">A tappable sketch of the main screens, sent with the brief.</p>
        <span className="fl-paid">+$20 paid</span>
      </div>

      {latest && (
        <div className="fl-sketch" data-state={making ? 'making' : latest.status} role="status">
          <span className="fl-sketch__thumb" aria-hidden="true"><i>Sketch</i></span>
          <span className="fl-sketch__text">
            <b>{state}</b>
            <span>sample data</span>
            {latest.createdAt && <span className="fl-sketch__when">{making ? 'started' : 'made'} {soonStamp(latest.createdAt)}</span>}
          </span>
        </div>
      )}

      {order.sketchUrl && (
        <a className="fl-link fl-sketch__link" href={order.sketchUrl} target="_blank" rel="noopener noreferrer">
          {order.sketchUrl.replace(/^https?:\/\//, '').replace(/\/$/, '')}
        </a>
      )}

      {!latest && (
        <>
          <Key tone="dark" disabled={busy || !hasPlan} onPress={() => void make(false)}>Make preview</Key>
          {!hasPlan && <p className="nw-sm">Add a build plan first</p>}
          {hasPlan && <p className="nw-sm">It uses the build plan in The brief, and goes out with Send brief. {MAX_SKETCHES} sketches allowed.</p>}
        </>
      )}

      {latest && !making && left > 0 && !again && (
        <Key className="fl-sketchpanel__again" disabled={busy || !hasPlan} onPress={() => { setError(null); setAgain(true); }}>Make again…</Key>
      )}
      {latest && !making && left > 0 && again && (
        <div className="fl-build__plan">
          <label className="nw-label" htmlFor={noteId}>What should change?</label>
          <textarea id={noteId} className="nw-field fl-build__note" value={note} maxLength={MAX_NOTE} placeholder="bigger buttons, a darker look"
            onChange={(e) => setNote(e.target.value)} />
          <div className="nw-row">
            <Key tone="dark" className="nw-grow" disabled={busy || !hasPlan} onPress={() => void make(true)}>Make again</Key>
            <Key disabled={busy} onPress={() => { setAgain(false); setNote(''); }}>Cancel</Key>
          </div>
        </div>
      )}
      {latest && !hasPlan && <p className="nw-sm">Add a build plan first</p>}
      {latest && (
        <p className="nw-sm">
          {order.sketchUrl ? 'It goes out with Send brief. ' : ''}
          {left > 0 ? `${left} more ${left === 1 ? 'sketch' : 'sketches'} allowed.` : SKETCH_WORDS.limit}
        </p>
      )}

      {error && <p className="nw-error" role="alert">{error}</p>}
    </div>
  );
}
