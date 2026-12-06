// The order token is derived, not random: base64url(HMAC-SHA256(ORDER_TOKEN_SECRET, 'order:' + stripe_session_id)).
// Every webhook retry recomputes the same token, so emails sent by different runs carry the same working link.
// Only its SHA-256 hash (tokens.ts hashToken) is stored. Kept apart from tokens.ts, which is a drift-tested copy.
const MIN_SECRET = 32;

export async function orderToken(secret: string | undefined, sessionId: string): Promise<string> {
  if (!secret || secret.length < MIN_SECRET) throw new Error('no_token_secret');
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`order:${sessionId}`)));
  let bin = '';
  for (const b of mac) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
