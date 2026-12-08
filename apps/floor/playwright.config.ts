import { existsSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

// Use a preinstalled Chromium when one is given (or at the sandbox default); otherwise Playwright's own.
const chromium = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const PORT = 4181;

/**
 * End-to-end tests against the built Floor (vite preview, at /floor/). Supabase Auth and every owner function are
 * mocked with page.route (e2e/mock.ts) on fake hosts, and the fingerprint prompt is replaced by a stub, so nothing
 * leaves the machine and no real authenticator is needed.
 */
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? 'line' : 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://localhost:${PORT}`,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    // the service worker must not answer requests page.route is meant to see
    serviceWorkers: 'block',
    trace: 'off',
    launchOptions: chromium ? { executablePath: chromium } : {},
  },
  webServer: {
    command: `vite build --outDir dist-e2e --emptyOutDir --logLevel warn && vite preview --outDir dist-e2e --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/floor/`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      NW_BASE: '/floor/',
      VITE_FUNCTIONS_URL: 'https://fn.test/functions/v1',
      VITE_SUPABASE_URL: 'https://sb.test',
      VITE_SUPABASE_ANON_KEY: 'e2e-anon-key',
    },
  },
});
