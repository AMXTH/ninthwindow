// In-tree copy of packages/shared/src/refs.ts (edge functions bundle only this folder). refs.test.ts checks for drift.
/** A link the client adds as a reference, kept in `answers.ref_links`. */
export type RefLink = { url: string; note: string };

export const MAX_REF_LINKS = 10;
export const MAX_REF_URL = 500;
export const MAX_REF_NOTE = 300;

/**
 * The stored form of a link the client typed: the URL parser's own `href`, https only, a dotted host, no user or
 * password. A bare `example.com/look` gets `https://`. Null when it is not such a link. Storing `href` means what is
 * kept is exactly what a browser would open (`https:////evil.com` and `https:evil.com` become `https://evil.com/`).
 */
export function normaliseRefUrl(raw: string): string | null {
  const t = raw.trim();
  if (!t) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`);
    if (u.protocol !== 'https:' || !u.hostname.includes('.') || u.username || u.password) return null;
    return u.href.startsWith(`https://${u.host}/`) ? u.href : null;
  } catch {
    return null;
  }
}

/** One link: url already in its normalised https://host/... form, up to 500 characters; note up to 300. */
export function validRefLink(v: unknown): v is RefLink {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const { url, note } = v as Record<string, unknown>;
  if (typeof url !== 'string' || typeof note !== 'string') return false;
  if (url.length > 500 || note.length > 300) return false;
  return normaliseRefUrl(url) === url;
}

/** The whole `answers.ref_links` value: an array of at most 10 valid links. */
export function validRefLinks(v: unknown): v is RefLink[] {
  return Array.isArray(v) && v.length <= 10 && v.every(validRefLink);
}
