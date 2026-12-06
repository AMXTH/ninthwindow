/**
 * Where a build is served and how it installs. The public site is at `/` (ninthwindow.app). The Dev tools preview
 * (VITE_DEVTOOLS=1, deploy-client.yml) is built with `NW_BASE=/dev/` into the same Pages site, so it must be a separate
 * app: its own manifest id, name, scope and icons, and the production service worker (scope `/`) must not answer its
 * navigations with the production page. Pure, so it is unit tested; vite.config.ts uses it.
 */

const BASE = /^\/(?:[a-z0-9][a-z0-9-]*\/)*$/;

export function siteFor(rawBase: string | undefined) {
  const base = rawBase || '/';
  if (!BASE.test(base)) throw new Error(`NW_BASE must look like /dev/ (got ${JSON.stringify(rawBase)})`);
  const preview = base !== '/';
  const name = preview ? 'NinthWindow (dev)' : 'NinthWindow';
  return {
    base,
    /** The page title and home-screen title (index.html). */
    title: name,
    manifest: {
      id: base,
      name,
      short_name: preview ? 'NW dev' : 'NinthWindow',
      description: 'Describe the app you want. We write the brief, then build it.',
      theme_color: '#eef0f2',
      background_color: '#eef0f2',
      display: 'standalone' as const,
      start_url: base,
      scope: base,
      icons: [
        { src: `${base}icons/icon-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: `${base}icons/icon-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: `${base}icons/maskable-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    },
    navigateFallback: `${base}index.html`,
    // the root service worker's scope covers /dev/ too: leave the preview's pages to the network (and its own worker)
    navigateFallbackDenylist: preview ? [] : [/^\/dev(\/|$)/],
  };
}
