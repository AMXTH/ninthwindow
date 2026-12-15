import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { swallowGhostClick } from './press.ts';

type Props = {
  label: string;
  /** How long the press must last. */
  ms?: number;
  /** Fires once per press, when the ring closes. Callers should then disable the button while the action runs. */
  onHold: () => void;
  /** A press let go before the ring closed (a tap): the place to say "hold to …". */
  onShortPress?: () => void;
  /** Turning this on cancels a hold in progress. */
  disabled?: boolean;
  className?: string;
  /** dark (default): the main action; light: a second choice beside a dark one. */
  tone?: 'dark' | 'light';
};

const R = 10;
const C = 2 * Math.PI * R;
/** How far a press may wander before it counts as a drag (px), and how far outside the button it may stray. */
const MAX_TRAVEL = 10;
const SLOP = 4;

/**
 * For things that cannot be undone (approve and pay, delete): a ring fills while the key is held down and the action
 * fires once when it closes. Letting go early, sliding off the button (or moving more than ~10 px), a cancelled
 * touch (a scroll starting), becoming disabled or losing focus resets it. Works with a finger, a mouse, and with
 * Space or Enter held down.
 */
export function HoldButton({ label, ms = 900, onHold, onShortPress, disabled, className = '', tone = 'dark' }: Props) {
  const [phase, setPhase] = useState<'idle' | 'holding' | 'done'>('idle');
  const active = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const viaPointer = useRef(false);
  const fired = useRef(false);
  const origin = useRef<{ x: number; y: number } | null>(null);
  /** Where the finger is now (the release point when it lifts): the ghost click lands there. */
  const lastPoint = useRef<{ x: number; y: number } | null>(null);
  const hintId = useId();
  const cb = useRef(onHold);
  cb.current = onHold;
  const shortCb = useRef(onShortPress);
  shortCb.current = onShortPress;

  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => { if (disabled) stop(); }, [disabled]);

  const start = (pointer: boolean) => {
    if (disabled || active.current) return;
    active.current = true;
    fired.current = false;
    viaPointer.current = pointer;
    setPhase('holding');
    timer.current = window.setTimeout(() => {
      fired.current = true;
      setPhase('done');
      navigator.vibrate?.(12);
      if (viaPointer.current) swallowGhostClick(600, lastPoint.current ?? undefined);
      cb.current();
    }, ms);
  };
  const stop = (e?: unknown) => {
    if (!active.current) return;
    const p = e as { type?: string; clientX?: unknown; clientY?: unknown } | undefined;
    if (p?.type === 'pointerup' && typeof p.clientX === 'number' && typeof p.clientY === 'number') {
      lastPoint.current = { x: p.clientX, y: p.clientY };
    }
    active.current = false;
    origin.current = null;
    window.clearTimeout(timer.current);
    // the click that follows the finger lifting can come long after the ring closed: swallow it too
    if (fired.current && viaPointer.current) swallowGhostClick(600, lastPoint.current ?? undefined);
    if (!fired.current && (p?.type === 'pointerup' || p?.type === 'keyup')) shortCb.current?.();
    fired.current = false;
    setPhase('idle');
  };

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic or already gone */ }
    origin.current = { x: e.clientX, y: e.clientY };
    lastPoint.current = origin.current;
    start(true);
  };
  // With pointer capture the button keeps getting events after the finger leaves it, so check where it is.
  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const o = origin.current;
    if (active.current) lastPoint.current = { x: e.clientX, y: e.clientY };
    if (!active.current || !o || fired.current) return;
    const r = e.currentTarget.getBoundingClientRect();
    const off = e.clientX < r.left - SLOP || e.clientX > r.right + SLOP || e.clientY < r.top - SLOP || e.clientY > r.bottom + SLOP;
    if (off || Math.hypot(e.clientX - o.x, e.clientY - o.y) > MAX_TRAVEL) stop();
  };
  const isHoldKey = (e: KeyboardEvent) => e.key === ' ' || e.key === 'Enter';
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!isHoldKey(e)) return;
    e.preventDefault(); // no page scroll, no native click
    if (!e.repeat) start(false);
  };
  const onKeyUp = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!isHoldKey(e)) return;
    e.preventDefault();
    stop(e);
  };

  return (
    <button
      type="button"
      className={`nw-key ${tone === 'dark' ? 'nw-key--dark' : 'nw-hold--light'} nw-pill nw-hold ${className}`}
      style={{ '--hold-ms': `${ms}ms` } as CSSProperties}
      aria-label={label}
      aria-describedby={hintId}
      aria-disabled={disabled || undefined}
      data-holding={phase === 'holding'}
      data-done={phase === 'done'}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={stop}
      onClick={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <svg className="nw-hold__ring" width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">
        <circle className="nw-hold__track" cx="13" cy="13" r={R} />
        <circle className="nw-hold__fill" cx="13" cy="13" r={R} strokeDasharray={C} transform="rotate(-90 13 13)" />
      </svg>
      <span>{label}</span>
      <span id={hintId} className="nw-sr">Press and hold to confirm</span>
    </button>
  );
}
