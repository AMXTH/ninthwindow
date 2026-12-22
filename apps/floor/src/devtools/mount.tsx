import { createRoot } from 'react-dom/client';
import { NotesTab, type DevApp } from '@nw/devtools/NotesTab.tsx';
import type { ReviewItem } from '@nw/devtools/reviews.ts';
import { useFloorProbe } from './probe.ts';
import reviews from './reviews.json';
import { hrefOf, parseRoute } from '../router.ts';
import { config, useSession } from '../auth.ts';

/** The Floor, as the client's Dev tools panel sees it: its own routes, probe, review list and Rate gadgets. */
const floorApp: DevApp = {
  namespace: 'floor',
  here: () => hrefOf(parseRoute(location.hash)),
  useCtx: () => useFloorProbe((s) => s.ctx),
  functionsUrl: config.functionsUrl,
  reviews: reviews as ReviewItem[],
  gadgets: [
    { id: 'signin', name: 'Sign-in' },
    { id: 'floor', name: 'Floor' },
    { id: 'orders', name: 'Orders' },
    { id: 'order', name: 'Order page' },
    { id: 'plan', name: 'Plan' },
    { id: 'settings', name: 'Settings' },
    { id: 'belt', name: 'Belt' },
    { id: 'hold', name: 'Hold to close' },
  ],
  gadget: () => (useSession.getState().status === 'signedIn' ? parseRoute(location.hash).name : 'signin'),
};

/**
 * Mounts the Dev tools panel (notes to GitHub issues, Review, Rate) in its own root, beside the app. Always on in the
 * Floor: only the owner can open it. No swipe deck. The GitHub token is kept on this phone only.
 */
export function mountDevTools(): void {
  const el = document.createElement('div');
  el.id = 'nw-devtools';
  document.body.append(el);
  createRoot(el).render(<NotesTab app={floorApp} />);
}
