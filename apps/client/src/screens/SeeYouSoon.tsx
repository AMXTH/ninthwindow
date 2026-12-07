import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { go } from '../router.ts';
import { Cube } from '../ui/Cube.tsx';
import { Key } from '../ui/Key.tsx';
import { Pill } from '../ui/Pill.tsx';

/**
 * Shown once Save for later has sent the link: a friendly thank-you over the whole screen. See you soon goes back to
 * the start (Begin later picks up where they left off); Keep going now, or Escape, returns to the question.
 */
export function SeeYouSoon({ sentTo, onClose }: { sentTo: string; onClose: () => void }) {
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', onKey);
    const behind = [...document.querySelectorAll<HTMLElement>('.nw-app > header, .nw-app > main, .nw-app > .nw-hero')];
    behind.forEach((el) => el.setAttribute('inert', ''));
    requestAnimationFrame(() => heading.current?.focus());
    return () => {
      removeEventListener('keydown', onKey);
      behind.forEach((el) => el.removeAttribute('inert'));
    };
  }, [onClose]);
  // outside <main> (made inert while this shows), beside the app frame
  return createPortal(
    <div className="nw-intro nw-bye" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="nw-intro__cube" aria-hidden="true"><Cube variant="pearl" size={120} /></div>
      <h2 id={titleId} ref={heading} tabIndex={-1} className="nw-intro__title">Thank you — your answers are saved.</h2>
      <p className="nw-body nw-intro__text">
        We've sent a link to <b>{sentTo}</b>. Pick up right where you left off, on any phone, any time in the next 7 days.
      </p>
      <p className="nw-body nw-intro__text">We look forward to seeing you soon.</p>
      <div className="nw-intro__go nw-bye__keys">
        <Pill tone="dark" wide onPress={() => { onClose(); go({ name: 'home' }); }}>See you soon</Pill>
        <Key className="nw-pill nw-pill--wide" act="click" onPress={onClose}>Keep going now</Key>
      </div>
    </div>,
    document.querySelector('.nw-app') ?? document.body,
  );
}
