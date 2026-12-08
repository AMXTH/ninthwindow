import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@nw/theme.css';
import { App } from './App.tsx';
import { mountDevTools } from './devtools/mount.tsx';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// The Dev tools panel is always on in the Floor (the client site has it only in its /dev/ build).
mountDevTools();
