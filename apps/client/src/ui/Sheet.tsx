import { useEffect, useId, useRef, type ReactNode } from 'react';

/**
 * A sheet that rises from the bottom (`role="dialog"`, modal). Focus moves in (to the element marked `data-autofocus`,
 * else the first control) once the press that opened it has finished, Tab stays inside, Escape or a click on the
 * backdrop closes it, and focus goes back to where it was (or to the screen's heading, if that control has gone, e.g. the
 * Decline key after a decline). `description` is the sheet's explanation, read out with its title. Closes on click, not pointerdown, so the tap's own click
 * cannot land on whatever is underneath.
 */
export function Sheet({ title, description, onClose, children }: {
  title: string; description?: ReactNode; onClose: () => void; children: ReactNode;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    let before = document.activeElement as HTMLElement | null;
    const focusables = () => [...(sheet.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input, textarea, a[href], [tabindex="0"]') ?? [])];
    const raf = requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) before = document.activeElement as HTMLElement;
      (sheet.current?.querySelector<HTMLElement>('[data-autofocus]') ?? focusables()[0])?.focus();
    });
    const onKey = (e: KeyboardEvent) => {
      // Sheets can stack ("Still there?" over an open one): only the top one answers Escape and Tab.
      const all = document.querySelectorAll('.nw-sheet');
      if (all.length > 1 && all[all.length - 1] !== sheet.current) return;
      if (e.key === 'Escape') return close.current();
      if (e.key !== 'Tab' || !sheet.current) return;
      const items = focusables();
      if (!items.length) return;
      const first = items[0]!, last = items[items.length - 1]!;
      const inside = sheet.current.contains(document.activeElement);
      if (e.shiftKey && (document.activeElement === first || !inside)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !inside)) { e.preventDefault(); first.focus(); }
    };
    addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(raf);
      removeEventListener('keydown', onKey);
      if (before?.isConnected) before.focus();
      else document.querySelector<HTMLElement>('main h1')?.focus();
    };
  }, []);

  return (
    <div className="nw-sheet-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={sheet} className="nw-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}>
        <span className="nw-sheet__grip" aria-hidden="true" />
        <h2 id={titleId}>{title}</h2>
        {description && <p id={descId} className="nw-body">{description}</p>}
        {children}
      </div>
    </div>
  );
}
