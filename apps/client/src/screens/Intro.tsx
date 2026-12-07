import { useEffect, useId, useRef } from 'react';
import { create } from 'zustand';
import { Cube } from '../ui/Cube.tsx';
import { Pill } from '../ui/Pill.tsx';

/** Whether the intro is showing. Only for this visit: never persisted, so a reload never brings it back. */
export const useIntro = create<{ open: boolean; show(): void; hide(): void }>((set) => ({
  open: false,
  show: () => set({ open: true }),
  hide: () => set({ open: false }),
}));

/** How long the intro stays before it moves on by itself. */
export const INTRO_MS = 3500;

/**
 * Shown once over the first question when a client starts fresh (Begin, or a widget link): the questions are short,
 * and everything can be reviewed and edited before submitting. It moves on by itself, or at once on a tap anywhere,
 * Let's go, or Escape.
 */
export function Intro() {
  const hide = useIntro((s) => s.hide);
  const titleId = useId();
  const go = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = window.setTimeout(hide, INTRO_MS);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') hide(); };
    addEventListener('keydown', onKey);
    requestAnimationFrame(() => go.current?.querySelector('button')?.focus());
    // the page behind is out of reach while the intro shows (aria-modal alone does not stop Tab)
    const behind = [...document.querySelectorAll<HTMLElement>('.nw-app > header, .nw-app > main, .nw-app > .nw-hero')];
    behind.forEach((el) => el.setAttribute('inert', ''));
    return () => {
      window.clearTimeout(t);
      removeEventListener('keydown', onKey);
      behind.forEach((el) => el.removeAttribute('inert'));
      // focus lands where every new screen puts it: the question's heading
      document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true });
    };
  }, [hide]);
  return (
    <div className="nw-intro" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={hide}>
      <div className="nw-intro__cube" aria-hidden="true"><Cube variant="pearl" size={120} /></div>
      <h2 id={titleId} className="nw-intro__title">A few quick questions.</h2>
      <p className="nw-body nw-intro__text">Answer as best you can — you'll review and edit everything with us before you submit.</p>
      <div ref={go} className="nw-intro__go"><Pill tone="dark" wide onPress={hide}>Let's go</Pill></div>
    </div>
  );
}
