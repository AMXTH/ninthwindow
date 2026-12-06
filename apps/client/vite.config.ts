import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { contentSecurityPolicy } from './src/lib/csp.ts';

// VITE_* values live in the repo root's .env (see .env.example).
const envDir = fileURLToPath(new URL('../..', import.meta.url));

/** Writes the Content-Security-Policy meta (src/lib/csp.ts) into every page, from this build's env. */
function csp(command: 'build' | 'serve', mode: string): Plugin {
  const policy = contentSecurityPolicy(loadEnv(mode, envDir, 'VITE_'), { dev: command === 'serve' });
  return {
    name: 'nw-csp',
    transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' }],
  };
}

export default defineConfig(({ command, mode }) => ({
  // GitHub Pages on the custom domain ninthwindow.app serves from the root.
  base: '/',
  envDir,
  plugins: [
    csp(command, mode),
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
}));
