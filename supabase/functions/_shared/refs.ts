// In-tree copy of packages/shared/src/refs.ts (edge functions bundle only this folder). refs.test.ts checks for drift.
/** A link the client adds as a reference, kept in `answers.ref_links`. */
export type RefLink = { url: string; note: string };

export const MAX_REF_LINKS = 10;
export const MAX_REF_URL = 500;
export const MAX_REF_NOTE = 300;

/** One link: https only, a real host, url up to 500 characters, note up to 300. */
export function validRefLink(v: unknown): v is RefLink {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const { url, note } = v as Record<string, unknown>;
  if (typeof url !== 'string' || typeof note !== 'string') return false;
  if (url.length > 500 || note.length > 300) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname.includes('.') && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** The whole `answers.ref_links` value: an array of at most 10 valid links. */
export function validRefLinks(v: unknown): v is RefLink[] {
  return Array.isArray(v) && v.length <= 10 && v.every(validRefLink);
}
