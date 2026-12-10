import { createRoot } from 'react-dom/client';
import { NotesTab, type DevApp } from './NotesTab.tsx';
import { useProbe } from './probe.ts';
import { REVIEWS } from './reviews.ts';
import { GADGETS } from './ratings.ts';
import { parseRoute, redactedHref } from '../router.ts';
import { apiConfig } from '../api.ts';

/** The client site, as the panel sees it. */
const clientApp: DevApp = {
  here: () => redactedHref(parseRoute(location.hash)),
  useCtx: () => useProbe((s) => s.ctx),
  functionsUrl: apiConfig.functionsUrl,
  reviews: REVIEWS,
  gadgets: GADGETS,
  // a question route rates "Questions", and so on
  gadget: () => {
    const r = parseRoute(location.hash);
    return r.name === 'q' ? 'question' : r.name === 'start' || r.name === 'resume' ? 'home' : r.name;
  },
};

/** Mounts the Dev tools panel in its own root, beside the app. Only loaded when VITE_DEVTOOLS=1. */
export function mountDevTools(): void {
  const el = document.createElement('div');
  el.id = 'nw-devtools';
  document.body.append(el);
  createRoot(el).render(<NotesTab app={clientApp} />);
}
