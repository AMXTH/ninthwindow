import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { PLAN_NAME, type PlanId } from '@ninthwindow/shared';
import { Key } from './Key.tsx';

export const PLAN_ORDER: readonly PlanId[] = ['starter', 'two_weeks', 'thirty_days'];
/** The plan names live in @ninthwindow/shared (the Floor uses them too). */
export { PLAN_NAME };
/** What each plan gives, in one line (the owner's revision model, docs/spec/business-plan.html). */
export const PLAN_LINE: Record<PlanId, string> = {
  basic: 'One round of fixes if something is broken.',
  starter: '3 rounds of changes within 72 hours.',
  two_weeks: 'Up to 14 rounds of changes over 2 weeks.',
  thirty_days: 'Changes any day for 30 days, up to 3 rounds a day.',
};
/** What a round is, under all three plans. */
export const ROUND_LINE = 'A round is one list of fixes and tweaks you send from your app. Changes refine the app in your brief, not a new idea.';

/** The knob's angle at each detent (0° = indicator straight up, clockwise). */
const STEP = 60;
const angleOf = (i: number) => (i - 1) * STEP;
/** A drag this close to the centre has no clear direction, so it does not turn the knob. */
const DEAD = 10;
/** The end stops are at ±60°; pointing up to ±120° holds the nearer end, and further round (below the knob) is
 * ambiguous, so it keeps the plan it is on rather than jumping across the range. */
const REACH = 120;

/** The detent nearest `deg`; a tie (exactly halfway, ±30°) keeps the current one, the same on both sides. */
function nearest(deg: number, current: number): number {
  const dist = [0, 1, 2].map((k) => Math.abs(deg - angleOf(k)));
  const best = Math.min(...dist);
  return dist[current] === best ? current : dist.indexOf(best);
}

type Props = { value: PlanId; onChange: (p: PlanId) => void; label?: string };

/**
 * The plan picker: a knurled rubber knob with three detents (Starter, 2 weeks, 30 days) in a recessed collar, its
 * scale lit in mint up to the chosen plan. Turn it by dragging (it snaps to the nearest detent), with the arrow keys,
 * Home and End, or press a plan's name. A slider to assistive tech, valued 0–2 and read out by plan name.
 */
export function PlanDial({ value, onChange, label = 'Plan' }: Props) {
  const i = Math.max(0, PLAN_ORDER.indexOf(value));
  /** The pointer turning the knob; any other finger is ignored until it lets go. */
  const drag = useRef<number | null>(null);
  const cur = useRef(i);
  cur.current = i;

  const set = (n: number) => {
    const next = Math.min(2, Math.max(0, n));
    if (next === cur.current) return;
    cur.current = next;
    navigator.vibrate?.(8); // a detent's click, where the phone can
    onChange(PLAN_ORDER[next]!);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowUp: 1, PageUp: 1, ArrowLeft: -1, ArrowDown: -1, PageDown: -1 }[e.key];
    if (step !== undefined) set(cur.current + step);
    else if (e.key === 'Home') set(0);
    else if (e.key === 'End') set(2);
    else return;
    e.preventDefault();
  };

  const turnTo = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height / 2);
    if (Math.hypot(dx, dy) < DEAD) return;
    // -180..180, 0 = straight up; to a tenth of a degree, so exactly halfway is a tie on both sides
    const deg = Math.round((Math.atan2(dx, -dy) * 1800) / Math.PI) / 10;
    if (Math.abs(deg) > REACH) return;
    set(nearest(deg, cur.current));
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || drag.current !== null) return;
    // a mouse press would also start the browser's text selection or drag-and-drop, which cancels this pointer
    // mid-turn (pointercancel): the dial is ours to drag. Touch already has touch-action: none.
    if (e.pointerType === 'mouse') e.preventDefault();
    drag.current = e.pointerId;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic or already gone */ }
    e.currentTarget.focus({ preventScroll: true });
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => { if (drag.current === e.pointerId) turnTo(e); };
  const end = (e: PointerEvent<HTMLDivElement>) => { if (drag.current === e.pointerId) drag.current = null; };

  return (
    <div className="nw-dial" data-step={i}>
      <svg className="nw-dial__scale" viewBox="-100 -100 200 200" aria-hidden="true">
        {Array.from({ length: 11 }, (_, k) => {
          const deg = -75 + k * 15;
          const major = deg % STEP === 0;
          const lit = deg <= angleOf(i) && deg >= -STEP;
          const a = (deg * Math.PI) / 180;
          const r1 = major ? 63 : 66;
          const r2 = 72;
          return (
            <line key={deg} className={`nw-dial__tick${major ? ' nw-dial__tick--major' : ''}${lit ? ' nw-dial__tick--lit' : ''}`}
              x1={r1 * Math.sin(a)} y1={-r1 * Math.cos(a)} x2={r2 * Math.sin(a)} y2={-r2 * Math.cos(a)} />
          );
        })}
      </svg>
      {PLAN_ORDER.map((p, k) => {
        return (
          // the knob is the one keyboard stop; these are extra pointer targets (the slider already names each plan)
          <Key key={p} tabIndex={-1} aria-hidden="true" className={`nw-dial__label nw-dial__label--${k}`} data-on={k === i || undefined}
            act="click" onPress={() => set(k)}>
            <span className={`nw-led${k === i ? ' nw-led--on' : ''}`} aria-hidden="true" />
            <span>{PLAN_NAME[p]}</span>
          </Key>
        );
      })}
      <div className="nw-dial__collar" aria-hidden="true" />
      <div
        className="nw-dial__knob"
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={2}
        aria-valuenow={i}
        aria-valuetext={PLAN_NAME[PLAN_ORDER[i]!]}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
        onDragStart={(e) => e.preventDefault()}
      >
        <span className="nw-dial__cap" style={{ transform: `rotate(${angleOf(i)}deg)` }}>
          <span className="nw-dial__knurl" />
          <span className="nw-dial__mark" />
        </span>
      </div>
    </div>
  );
}
