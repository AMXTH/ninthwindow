import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { contentSecurityPolicy } from '../client/src/lib/csp.ts';
import { siteFor } from '../client/src/lib/site.ts';

// VITE_* values live in the repo root's .env (see .env.example), shared with the client.
const envDir = fileURLToPath(new URL('../..', import.meta.url));
const client = (p: string) => fileURLToPath(new URL(`../client/src/${p}`, import.meta.url));

/**
 * The Floor imports the client's parts (keys, cards, belt, theme, Dev tools) rather than copying them. The same
 * aliases are in tsconfig.json `paths`; vitest.config.ts reuses these.
 */
export const alias = [
  { find: /^@nw\/ui\/(.*)$/, replacement: client('ui/$1') },
  { find: /^@nw\/devtools\/(.*)$/, replacement: client('devtools/$1') },
  { find: /^@nw\/lib\/(.*)$/, replacement: client('lib/$1') },
  { find: /^@nw\/theme\.css$/, replacement: client('theme.css') },
];

/** Writes the Content-Security-Policy meta (the client's src/lib/csp.ts, `app: 'floor'`) into the page. */
function csp(command: 'build' | 'serve', mode: string): Plugin {
  const policy = contentSecurityPolicy(loadEnv(mode, envDir, 'VITE_'), { dev: command === 'serve', app: 'floor' });
  return {
    name: 'nw-csp',
    transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' }],
  };
}

export default defineConfig(({ command, mode }) => {
  // Served at ninthwindow.app/floor/, beside the client site (deploy-client.yml builds it with NW_BASE=/floor/).
  const site = siteFor(process.env.NW_BASE || '/floor/', 'floor');
  return {
    base: site.base,
    envDir,
    resolve: { alias },
    plugins: [
      csp(command, mode),
      react(),
      VitePWA({
        registerType: 'autoUpdate',
        manifest: site.manifest,
        workbox: {
          // The shell works offline; owner calls always go to the network.
          globPatterns: ['**/*.{html,js,css,woff2,svg,png}'],
          globIgnores: ['**/*-{cyrillic,cyrillic-ext,greek,greek-ext,vietnamese}-*.woff2'],
          navigateFallback: site.navigateFallback,
          navigateFallbackDenylist: site.navigateFallbackDenylist,
          cleanupOutdatedCaches: true,
        },
      }),
    ],
  };
});
