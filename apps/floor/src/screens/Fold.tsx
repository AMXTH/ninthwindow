import { useId, type KeyboardEvent, type ReactNode } from 'react';
import type { Section } from './attention.ts';

type Props = {
  id: Section; title: string; summary?: ReactNode; attention?: boolean; open: boolean;
  onToggle: (id: Section) => void; children: ReactNode;
};

/**
 * One fold-out section of the order screen (plan 3a-3 §7, owner notes #34 and #36): a title row (the title, a short
 * status on the right and an arrow) that opens and closes the section. A section that needs the owner has an amber light
 * on its row and an amber ring. Closed, the children stay mounted (a half-typed plan is kept) but hidden.
 */
export function Fold({ id, title, summary, attention = false, open, onToggle, children }: Props) {
  const body = useId();
  // Enter toggles here (and not again through the button's own click), so it is one toggle wherever it comes from
  const key = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'Enter' || e.repeat) return;
    e.preventDefault();
    onToggle(id);
  };
  return (
    <section className={`nw-card fl-fold${attention ? ' fl-fold--lit' : ''}`} data-section={id}>
      <h2 className="fl-fold__h">
        <button type="button" className="fl-fold__row" aria-expanded={open} aria-controls={body} onClick={() => onToggle(id)} onKeyDown={key}>
          <span className="fl-fold__mark" aria-hidden="true">{attention && <i className="fl-fold__light" />}</span>
          <span className="fl-fold__title">{title}{attention && <span className="nw-sr"> (needs you)</span>}</span>
          {summary != null && summary !== '' && <span className="fl-fold__sum">{summary}</span>}
          <svg className="fl-fold__chev" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M1.5 3.5h9L6 9z" fill="currentColor" /></svg>
        </button>
      </h2>
      <div id={body} className="fl-fold__body" hidden={!open}>{children}</div>
    </section>
  );
}
