// Pairing codes for the notes panel (spec §8): 6 characters from an alphabet without look-alikes (no I, L, O, 0, 1),
// valid 10 minutes, single use. Only the hash is stored (pair_codes.code_hash, 0024); `order-app connect` mints them and
// `client-notes pair` redeems them, both through hashPairCode so the two always agree.
import { hashToken } from './tokens.ts';

export const PAIR_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const PAIR_LENGTH = 6;
const PAIR_RE = new RegExp(`^[${PAIR_ALPHABET}]{${PAIR_LENGTH}}$`);

/** The code as typed, trimmed and upper-cased; null when it can't be a pairing code. */
export function normalizePairCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const c = raw.trim().toUpperCase();
  return PAIR_RE.test(c) ? c : null;
}

/** A fresh random code (rejection sampling, so every character is equally likely). */
export function newPairCode(): string {
  const n = PAIR_ALPHABET.length;
  const limit = 256 - (256 % n);
  let out = '';
  while (out.length < PAIR_LENGTH) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if (b < limit && out.length < PAIR_LENGTH) out += PAIR_ALPHABET[b % n];
    }
  }
  return out;
}

/** Hex SHA-256 of the normalized code: what pair_codes stores. */
export function hashPairCode(code: string): Promise<string> {
  return hashToken(code.trim().toUpperCase());
}
