import { useLayoutEffect, useRef, useState } from 'react';
import { Cube } from './Cube.tsx';

type Dir = 'fwd' | 'back' | null;

/**
 * The pearl cube above the questionnaire's step bar. It lives in the app frame (not in each question screen, which
 * remounts per question), so a step change can animate it: a hop and spin forward on Next, the other way on Back.
 * Decorative only (aria-hidden); "reduce motion" turns the animation off (theme.css).
 */
export function PearlHero({ step }: { step: number }) {
  const prev = useRef(step);
  const [dir, setDir] = useState<Dir>(null);
  const [turn, setTurn] = useState(0);
  useLayoutEffect(() => {
    if (step === prev.current) return;
    setDir(step > prev.current ? 'fwd' : 'back');
    setTurn((n) => n + 1); // a new key restarts the animation even in the same direction
    prev.current = step;
  }, [step]);
  return (
    <div className={`nw-hero${dir ? ` nw-hero--${dir}` : ''}`} aria-hidden="true">
      <div key={turn} className="nw-hero__cube">
        <Cube variant="pearl" size={96} />
      </div>
    </div>
  );
}
