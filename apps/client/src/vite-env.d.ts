/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** e.g. https://<ref>.supabase.co/functions/v1 */
  readonly VITE_FUNCTIONS_URL?: string;
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
  readonly VITE_STRIPE_PUBLISHABLE_KEY?: string;
  readonly VITE_TURNSTILE_SITE_KEY?: string;
  /** '1' mounts the Dev tools panel. Never set for the public build. */
  readonly VITE_DEVTOOLS?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
