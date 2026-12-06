import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { swallowGhostClick } from './press.ts';

type Props = {
  label: string;
  /** How long the press must last. */
  ms?: number;
  /** Fires once per press, when the ring closes. */
  onHold: () => void;
  disabled?: boolean;
  className?: string;
};

const R = 10;
const C = 2 * Math.PI * R;

/**
 * For things that cannot be undone (approve and pay, delete): a ring fills while the key is held down and the action
 * fires once when it closes. Letting go early, a cancelled touch or losing focus resets it. Works with a finger,
 * a mouse, and with Space or Enter held down.
 */
export function HoldButton({ label, ms = 900, onHold, disabled, className = '' }: Props) {
  const [phase, setPhase] = useState<'idle' | 'holding' | 'done'>('idle');
  const active = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const viaPointer = useRef(false);
  const cb = useRef(onHold);
  cb.current = onHold;

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const start = (pointer: boolean) => {
    if (disabled || active.current) return;
    active.current = true;
    viaPointer.current = pointer;
    setPhase('holding');
    timer.current = window.setTimeout(() => {
      setPhase('done');
      navigator.vibrate?.(12);
      if (viaPointer.current) swallowGhostClick();
      cb.current();
    }, ms);
  };
  const stop = () => {
    if (!active.current) return;
    active.current = false;
    window.clearTimeout(timer.current);
    setPhase('idle');
  };

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic or already gone */ }
    start(true);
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
    stop();
  };

  return (
    <button
      type="button"
      className={`nw-key nw-key--dark nw-pill nw-hold ${className}`}
      style={{ '--hold-ms': `${ms}ms` } as CSSProperties}
      aria-label={label}
      aria-disabled={disabled || undefined}
      data-holding={phase === 'holding'}
      data-done={phase === 'done'}
      onPointerDown={onPointerDown}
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
    </button>
  );
}
