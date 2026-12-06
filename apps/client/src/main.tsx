import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './theme.css';
import { App } from './App.tsx';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// The Dev tools panel ships only in development builds (VITE_DEVTOOLS=1), never in the public site.
if (import.meta.env.VITE_DEVTOOLS === '1') {
  void import('./devtools/mount.tsx').then((m) => m.mountDevTools());
}
