import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  // GitHub Pages on the custom domain ninthwindow.app serves from the root.
  base: '/',
  // VITE_* values live in the repo root's .env (see .env.example).
  envDir: fileURLToPath(new URL('../..', import.meta.url)),
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'NinthWindow',
        short_name: 'NinthWindow',
        description: 'Describe the app you want. We write the brief, then build it.',
        theme_color: '#eef0f2',
        background_color: '#eef0f2',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // The shell (HTML, JS, CSS, self-hosted fonts, icons) works offline. API calls always go to the network.
        // public/ icons are matched here; CNAME (no extension) stays out of the precache.
        globPatterns: ['**/*.{html,js,css,woff2,svg,png}'],
        // Latin fonts only offline; other scripts still load from the site when online (unicode-range).
        globIgnores: ['**/*-{cyrillic,cyrillic-ext,greek,greek-ext,vietnamese}-*.woff2'],
        navigateFallback: '/index.html',
        cleanupOutdatedCaches: true,
      },
    }),
  ],
});
