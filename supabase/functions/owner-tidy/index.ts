import { endpoint, json, readJson } from '../_shared/http.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { requireOwner } from '../_shared/owner.ts';
import { rateLimit } from '../_shared/guard.ts';
import { type Item, tidyWords } from '../_shared/notesAi.ts';
import { aiMeter } from '../_shared/aiSpend.ts';

const MAX_WORDS = 24_000; // 20 minutes of words, as client-notes
const MAX_CURRENT = 50;
const MAX_LINE = 2000;
const PER_HOUR = 30;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** An error's content-free code (callClaude's claude_*, notesAi's), or 'unknown': nothing else reaches a log. */
const codeOf = (e: unknown) => (e instanceof Error && /^[a-z0-9_]{1,40}$/.test(e.message) ? e.message : 'unknown');

/**
 * POST { words, current? } (owner only): the Dev tools' talk-through. The same tidy step as client-notes (notesAi's
 * tidyWords, client words as data), for the owner's own notes; no app title, no daily limit, 30 an hour per owner.
 *   200 { items: [{ text, kind }] }
 *   400 bad_request | 413 too_long (over 24,000 characters) | 422 nothing_found | 429 rate_limited | 502 tidy_failed
 * Logs carry reason codes only, never the words.
 */
export function makeHandler(deps: Deps) {
  return endpoint('owner-tidy', async (req, origin) => {
    const owner = await requireOwner(deps, req, origin);
    if (owner instanceof Response) return owner;

    const b = await readJson(req);
    if (!b || typeof b.words !== 'string' || !b.words.trim()) return json({ error: 'bad_request' }, 400, origin);
    if (b.words.length > MAX_WORDS) return json({ error: 'too_long' }, 413, origin);
    const current: Item[] = (Array.isArray(b.current) ? b.current : []).slice(0, MAX_CURRENT)
      .filter((c): c is Record<string, unknown> => isObj(c) && typeof c.text === 'string' && !!c.text.trim())
      .map((c) => ({ text: (c.text as string).slice(0, MAX_LINE), kind: c.kind === 'question' ? 'question' : 'change' }));
    if (!(await rateLimit(deps.db, `owner-tidy:${owner.userId}`, PER_HOUR, 3600, deps.now))) return json({ error: 'rate_limited' }, 429, origin);

    try {
      return json({ items: await tidyWords({ ...deps, meter: aiMeter(deps, 'tidy') }, b.words, current, '') }, 200, origin);
    } catch (e) {
      const code = codeOf(e);
      if (code === 'tidy_empty') return json({ error: 'nothing_found' }, 422, origin);
      console.warn('tidy_failed', code);
      return json({ error: 'tidy_failed' }, 502, origin);
    }
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
