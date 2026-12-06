import { createRoot } from 'react-dom/client';
import { NotesTab } from './NotesTab.tsx';

/** Mounts the Dev tools panel in its own root, beside the app. Only loaded when VITE_DEVTOOLS=1. */
export function mountDevTools(): void {
  const el = document.createElement('div');
  el.id = 'nw-devtools';
  document.body.append(el);
  createRoot(el).render(<NotesTab />);
}
