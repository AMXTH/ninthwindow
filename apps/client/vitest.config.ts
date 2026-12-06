import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// Use a preinstalled Chromium when one is given (or at the sandbox default); otherwise Playwright's own.
const chromium = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);

// Image tests need a real canvas, so they run in headless Chromium (Vitest browser mode).
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    browser: {
      enabled: true,
      headless: true,
      provider: 'playwright',
      name: 'chromium',
      providerOptions: {
        launch: chromium ? { executablePath: chromium } : {},
      },
    },
  },
});
