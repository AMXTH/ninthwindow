import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { alias } from './vite.config.ts';

// Use a preinstalled Chromium when one is given (or at the sandbox default); otherwise Playwright's own.
const chromium = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);

// Like the client's: every test runs in headless Chromium (Vitest browser mode).
export default defineConfig({
  plugins: [react()],
  resolve: { alias },
  // pre-bundled up front, so a cold run (CI) does not reload mid-test when it discovers them
  optimizeDeps: { include: ['react', 'react/jsx-dev-runtime', 'react-dom/client', 'zustand', 'zustand/middleware', '@supabase/supabase-js'] },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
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
