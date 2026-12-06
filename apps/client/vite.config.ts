import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { contentSecurityPolicy } from './src/lib/csp.ts';
import { siteFor } from './src/lib/site.ts';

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

/** The preview build says so in its tab and home-screen titles. */
function titled(title: string): Plugin {
  return {
    name: 'nw-title',
    transformIndexHtml: (html) => html
      .replace('<title>NinthWindow</title>', `<title>${title}</title>`)
      .replace('name="apple-mobile-web-app-title" content="NinthWindow"', `name="apple-mobile-web-app-title" content="${title}"`),
  };
}

export default defineConfig(({ command, mode }) => {
  // GitHub Pages on the custom domain ninthwindow.app serves from the root; the Dev tools preview is built with
  // NW_BASE=/dev/ into the same site (src/lib/site.ts, .github/workflows/deploy-client.yml).
  const site = siteFor(process.env.NW_BASE);
  return {
    base: site.base,
    envDir,
    plugins: [
      csp(command, mode),
      titled(site.title),
      react(),
      VitePWA({
        registerType: 'autoUpdate',
        manifest: site.manifest,
        workbox: {
          // The shell (HTML, JS, CSS, self-hosted fonts, icons) works offline. API calls always go to the network.
          // public/ icons are matched here; CNAME (no extension) stays out of the precache.
          globPatterns: ['**/*.{html,js,css,woff2,svg,png}'],
          // Latin fonts only offline; other scripts still load from the site when online (unicode-range).
          globIgnores: ['**/*-{cyrillic,cyrillic-ext,greek,greek-ext,vietnamese}-*.woff2'],
          navigateFallback: site.navigateFallback,
          navigateFallbackDenylist: site.navigateFallbackDenylist,
          cleanupOutdatedCaches: true,
        },
      }),
    ],
  };
});
