import type { Db } from './db.ts';

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** Verifies a Turnstile token. Any failure (network, bad response) counts as not verified. */
export async function verifyTurnstile(
  token: string,
  ip: string,
  secret: string,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  if (!token || !secret) return false;
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (ip && ip !== 'unknown') body.set('remoteip', ip);
    const res = await fetchFn(VERIFY_URL, { method: 'POST', body });
    if (!res.ok) return false;
    return (await res.json())?.success === true;
  } catch {
    return false;
  }
}

/** Fixed-window limiter backed by rate_hits. Returns true if the call is allowed. */
export async function rateLimit(
  db: Db,
  key: string,
  max: number,
  windowSec: number,
  now: () => Date = () => new Date(),
): Promise<boolean> {
  const ms = windowSec * 1000;
  const windowStart = new Date(Math.floor(now().getTime() / ms) * ms);
  return (await db.hitRate(key, windowStart)) <= max;
}
