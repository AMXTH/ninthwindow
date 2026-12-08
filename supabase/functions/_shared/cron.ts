import { MIN_SECRET } from './orderToken.ts';

/** Constant-time compare of two strings of any length (compares their SHA-256 digests). Shared by the cron functions. */
export async function secretMatches(given: string | null, expected: string | undefined): Promise<boolean> {
  if (!given || !expected || expected.length < MIN_SECRET) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([given, expected].map(async (s) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))));
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
