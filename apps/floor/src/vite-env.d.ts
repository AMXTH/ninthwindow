/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** e.g. https://<ref>.supabase.co/functions/v1 */
  readonly VITE_FUNCTIONS_URL?: string;
  /** The Supabase project: Auth (sign-in) lives here. */
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
