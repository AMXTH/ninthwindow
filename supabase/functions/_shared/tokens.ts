// COPY of packages/shared/src/tokens.ts (edge functions must import only from supabase/functions).
// tokens.test.ts fails if the two drift.
// Web Crypto only, so this file runs unchanged in Node 22 and Deno.
function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** 32 random bytes, base64url (43 chars). */
export function newToken(): string {
  return toBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
}

/** Hex SHA-256 of the token; only this hash is ever stored. */
export async function hashToken(t: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}
