import type { OrderRow } from './db.ts';
import { MAX_REF_LINKS, MAX_REF_NOTE, normaliseRefUrl, type RefLink } from './refs.ts';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The client's links (answers.ref_links), normalised and capped. Anything malformed is dropped. */
export function refLinks(answers: unknown): RefLink[] {
  const list = isObj(answers) && Array.isArray(answers.ref_links) ? answers.ref_links : [];
  const out: RefLink[] = [];
  for (const l of list) {
    if (out.length >= MAX_REF_LINKS) break;
    if (!isObj(l) || typeof l.url !== 'string') continue;
    const url = normaliseRefUrl(l.url);
    if (url) out.push({ url, note: typeof l.note === 'string' ? l.note.slice(0, MAX_REF_NOTE) : '' });
  }
  return out;
}

/** The order's photo paths: only those under orders/<id>/ (anything else in `uploads` is never signed). */
export function photoPaths(o: OrderRow): string[] {
  const prefix = `orders/${o.id}/`;
  const list = Array.isArray(o.uploads) ? o.uploads : [];
  return list.flatMap((u) => (isObj(u) && typeof u.path === 'string' && u.path.startsWith(prefix) && !u.path.includes('..') ? [u.path] : []));
}
