import { useEffect, useRef, useState } from 'react';
import { ownerFetch, type OwnerOrder, type OwnerPhoneCheck } from '../api.ts';
import { failWords } from './parts.tsx';

/** True while something on the build's phone check is not ticked: nothing goes to the client yet. */
export const phoneCheckOpen = (order: Pick<OwnerOrder, 'phoneCheck'>) => {
  const p = order.phoneCheck;
  return !!p && p.ticks.length < p.items.length;
};

/** The faults the checks could not get fixed, as a note for the robot. '' when there are none. */
export const faultNote = (p: OwnerPhoneCheck | null | undefined) =>
  (p?.quality?.faults ?? []).map((f) => `${f.where}: ${f.what}`).join('\n').slice(0, 2000);

/** What the tester did, in one line. */
function testedWords(q: NonNullable<OwnerPhoneCheck['quality']>): string {
  const serious = q.faults.filter((f) => f.severity === 'serious').length;
  const small = q.faults.length - serious;
  if (!q.tested) return 'The tester did not finish on this build.';
  const left = serious || small
    ? `still there: ${[serious && `${serious} serious`, small && `${small} small`].filter(Boolean).join(', ')}`
    : 'nothing left to fix';
  return `The tester tried ${q.tried.length} ${q.tried.length === 1 ? 'thing' : 'things'}${q.rounds > 1 ? ` over ${q.rounds} rounds` : ''}: ${left}.`;
}

/**
 * The owner's phone check of the build that goes to the client next (0049): a short list to go through with the app on a
 * real phone. Each tick is saved as it is made. The server refuses to send anything until every item is ticked.
 */
export function PhoneCheck({ order, onChanged, onFaults }: {
  order: OwnerOrder;
  onChanged: () => void | Promise<void>;
  /** Puts the faults in the note for the next build. */
  onFaults?: (note: string) => void;
}) {
  const p = order.phoneCheck;
  const [ticks, setTicks] = useState<string[]>(p?.ticks ?? []);
  const [error, setError] = useState<string | null>(null);
  // ticks go one after another, always the latest list: two quick taps never undo each other
  const now = useRef(ticks);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const saved = (p?.ticks ?? []).join();
  useEffect(() => {
    now.current = p?.ticks ?? [];
    setTicks(now.current);
  }, [p?.buildId, saved]);
  if (!p) return null;

  const tick = (id: string) => {
    const next = now.current.includes(id) ? now.current.filter((t) => t !== id) : [...now.current, id];
    now.current = next;
    setTicks(next);
    setError(null);
    queue.current = queue.current.then(async () => {
      if (now.current !== next) return; // a later tap carries this one too
      try {
        await ownerFetch('owner-order', { body: JSON.stringify({ orderId: order.order.id, action: 'phone_check', buildId: p.buildId, ticks: next }) });
        await onChanged();
      } catch (e) {
        now.current = p.ticks;
        setTicks(p.ticks);
        setError(failWords(e));
      }
    });
  };
  const left = p.items.length - ticks.length;
  const small = (p.quality?.faults ?? []).filter((f) => f.severity === 'minor');

  return (
    <div className="fl-check" role="group" aria-label="Phone check">
      <p className="nw-sm"><b>Phone check</b> · {left === 0 ? 'done, ready to send' : `${left} of ${p.items.length} left before you can send`}</p>
      {p.quality && <p className="nw-sm">{testedWords(p.quality)}</p>}
      <ul className="fl-check__list">
        {p.items.map((i) => (
          <li key={i.id}>
            <label className={`fl-check__item${i.serious ? ' is-serious' : ''}`}>
              <input type="checkbox" checked={ticks.includes(i.id)} onChange={() => tick(i.id)} />
              <span>{i.text}</span>
            </label>
          </li>
        ))}
      </ul>
      {small.length > 0 && (
        <details>
          <summary className="nw-sm">Small things still there ({small.length})</summary>
          <ul className="fl-path2__items">{small.map((f) => <li key={`${f.where}${f.what}`}>{f.where}: {f.what}</li>)}</ul>
        </details>
      )}
      {!!p.quality?.tried.length && (
        <details>
          <summary className="nw-sm">What the tester tried</summary>
          <ul className="fl-path2__items">{p.quality.tried.map((t) => <li key={t}>{t}</li>)}</ul>
        </details>
      )}
      {onFaults && faultNote(p) !== '' && (
        <button type="button" className="nw-key" onClick={() => onFaults(faultNote(p))}>Put these in a note for the robot</button>
      )}
      {error && <p className="nw-error" role="alert">{error}</p>}
    </div>
  );
}
