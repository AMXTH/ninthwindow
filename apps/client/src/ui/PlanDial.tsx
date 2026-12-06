import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import type { PlanId } from '@ninthwindow/shared';
import { Key } from './Key.tsx';

export const PLAN_ORDER: readonly PlanId[] = ['starter', 'two_weeks', 'thirty_days'];
export const PLAN_NAME: Record<PlanId, string> = { starter: 'Starter', two_weeks: '2 weeks', thirty_days: '30 days' };

/** The knob's angle at each detent (0° = indicator straight up, clockwise). */
const STEP = 60;
const angleOf = (i: number) => (i - 1) * STEP;
/** Where each plan's name sits, around the knob (theme.css .nw-dial__label--0/1/2): left, above, right. */
/** A drag this close to the centre has no clear direction, so it does not turn the knob. */
const DEAD = 10;

type Props = { value: PlanId; onChange: (p: PlanId) => void; label?: string };

/**
 * The plan picker: a knurled rubber knob with three detents (Starter, 2 weeks, 30 days) in a recessed collar, its
 * scale lit in mint up to the chosen plan. Turn it by dragging (it snaps to the nearest detent), with the arrow keys,
 * Home and End, or press a plan's name. A slider to assistive tech, valued 0–2 and read out by plan name.
 */
export function PlanDial({ value, onChange, label = 'Plan' }: Props) {
  const i = Math.max(0, PLAN_ORDER.indexOf(value));
  const drag = useRef(false);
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
    const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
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
    // pointing below the knob holds it at the nearer end stop
    const deg = Math.max(-90, Math.min(90, (Math.atan2(dx, -dy) * 180) / Math.PI));
    set(Math.round(deg / STEP) + 1);
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    drag.current = true;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic or already gone */ }
    e.currentTarget.focus({ preventScroll: true });
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => { if (drag.current) turnTo(e); };
  const end = () => { drag.current = false; };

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
      >
        <span className="nw-dial__cap" style={{ transform: `rotate(${angleOf(i)}deg)` }}>
          <span className="nw-dial__knurl" />
          <span className="nw-dial__mark" />
        </span>
      </div>
    </div>
  );
}
