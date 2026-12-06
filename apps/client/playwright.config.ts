import { existsSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

// Use a preinstalled Chromium when one is given (or at the sandbox default); otherwise Playwright's own.
const chromium = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const PORT = 4179;

/**
 * End-to-end tests against the built site (vite preview). Every edge function is mocked with page.route
 * (e2e/mock.ts) on a fake functions host, and Cloudflare Turnstile is replaced by a stub, so nothing leaves the machine.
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
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      VITE_FUNCTIONS_URL: 'https://fn.test/functions/v1',
      VITE_SUPABASE_ANON_KEY: 'e2e-anon-key',
      VITE_TURNSTILE_SITE_KEY: 'e2e-site-key',
      VITE_STRIPE_PUBLISHABLE_KEY: 'pk_test_e2e',
      VITE_SUPABASE_URL: 'https://storage.test',
      VITE_DEVTOOLS: '',
    },
  },
});
