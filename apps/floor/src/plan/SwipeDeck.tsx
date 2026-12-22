import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react';

/*
 * The owner's swipe deck (app-dev-harness): cards that swipe sideways one at a time. Native scrolling and scroll-snap do
 * the swiping; a scroll handler only leans, sinks and fades the cards off centre, and draws them in so the next one peeks. Reduced motion turns that off.
 */
const TILT = 14, SHRINK = 0.06, DEPTH = 60, FADE = 0.35, PULL = 7;
const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
export type DeckHandle = { jump(i: number): void };

export const SwipeDeck = forwardRef<DeckHandle, {
  label: string; count: number; keyOf: (i: number) => string; nameOf: (i: number) => string; card: (i: number) => ReactNode;
  /** The card to open on. */ start?: number; onIndex?: (i: number) => void;
}>(function SwipeDeck({ label, count, keyOf, nameOf, card, start = 0, onIndex }, ref) {
  const track = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(start);
  const told = useRef(start);
  const cb = useRef(onIndex);
  cb.current = onIndex;
  const layout = useCallback(() => {
    const el = track.current;
    if (!el) return;
    const mid = el.scrollLeft + el.clientWidth / 2;
    let best = 0, bestD = Infinity;
    [...el.children].forEach((x, i) => {
      const c = x as HTMLElement, d = (c.offsetLeft + c.offsetWidth / 2 - mid) / (c.offsetWidth || 1), a = Math.min(1.2, Math.abs(d)), lean = Math.max(-1, Math.min(1, d));
      c.style.transform = still() ? '' : `translateX(${-PULL * lean}%) perspective(900px) translateZ(${-DEPTH * a}px) rotateY(${-TILT * lean}deg) scale(${1 - SHRINK * a})`;
      c.style.opacity = still() ? '' : String(1 - FADE * Math.min(1, a));
      if (Math.abs(d) < bestD) { bestD = Math.abs(d); best = i; }
    });
    setAt(best);
    if (told.current !== best) { told.current = best; cb.current?.(best); }
  }, []);
  const jump = useCallback((i: number, smooth = true) => {
    const el = track.current, c = el?.children[i] as HTMLElement | undefined;
    if (el && c) el.scrollTo({ left: c.offsetLeft - (el.clientWidth - c.offsetWidth) / 2, behavior: smooth && !still() ? 'smooth' : 'auto' });
  }, []);
  useImperativeHandle(ref, () => ({ jump: (i) => jump(i) }), [jump]);
  useEffect(() => { jump(start, false); layout(); }, []);
  useEffect(() => { layout(); }, [count, layout]);
  useEffect(() => { addEventListener('resize', layout); return () => removeEventListener('resize', layout); }, [layout]);
  const all = Array.from({ length: count }, (_, i) => i);
  return (
    <div className="pl-deckwrap">
      <div className="pl-deck" ref={track} onScroll={layout} role="list" aria-label={label}>
        {all.map((i) => <div key={keyOf(i)} className="pl-deck__card" role="listitem">{card(i)}</div>)}
      </div>
      {count > 1 && count <= 12 && (
        <div className="pl-pager">
          {all.map((i) => <button key={keyOf(i)} type="button" aria-label={`Show ${nameOf(i)}`} aria-current={i === at || undefined} onClick={() => jump(i)}><i /></button>)}
        </div>
      )}
      {count > 12 && <p className="nw-sm pl-count">{at + 1} of {count}</p>}
    </div>
  );
});
