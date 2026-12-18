// The notes panel's only server (spec §3, §8). Called from a client's app, never the site:
//   POST { action, key?, … } from an app origin https://[<x>.]nw-xxxxxxxxxx.pages.dev, whose slug must be the key's
//   order's (Review Focus 1). Actions: pair { code } → { key }; status → { open, left, max, perDay, until, reason };
//   tidy { words, current? } → { items }; check { items } → { items }; photo → { path, uploadUrl };
//   send { items, raw? } → { round, number }.
// Errors: 403 wrong_origin | wrong_app (keys; pair answers 400 bad_code from the wrong app); 401 bad_key (unknown or revoked: the panel goes back to Connect);
// 400 bad_request | bad_code; 410 expired; 413 too_long; 422 too_many { count } | nothing_found; 409 closed | none_left;
// 429 limit (tidy, check, photo) | rate_limited; 502 tidy_failed | check_failed.
// Logs carry reason codes only: never a key, a code, words or a line.
import { appSlugFromOrigin, clientIp, endpoint, isAppOrigin, json, readJson } from '../_shared/http.ts';
import { dbFromEnv, type Deps, type KeyOrder, type NoteItem, type NoteTag } from '../_shared/db.ts';
import { rateLimit } from '../_shared/guard.ts';
import { hashToken, newToken } from '../_shared/tokens.ts';
import { hashPairCode, normalizePairCode } from '../_shared/pairCode.ts';
import { type CheckedItem, checkItems, type Item, MAX_SPLIT, NOTE_TAGS, tidyWords } from '../_shared/notesAi.ts';
import { parseMarkdown } from '../_shared/markdown.ts';
import { deadline, orderLink, TIME_ZONE } from '../_shared/orders.ts';
import { raiseAlert } from '../_shared/alerts.ts';
import { aiMeter } from '../_shared/aiSpend.ts';
import { sendEmail } from '../_shared/email.ts';
import { hasTokenSecret, orderToken } from '../_shared/orderToken.ts';

const MAX_LINES = 25;
const MAX_LINE = 2000;
const MAX_WORDS = 24_000;
const MAX_CURRENT = 50; // tidy's context: more than a round holds, never more than this
const PER_DAY = 10; // tidies, and checks, per key per ET day
const SEND_CHECKS_PER_DAY = 20; // Send's re-checks of changed lines, per key per ET day
const SEND_MAX_SPLIT = 100; // Send never drops split pieces: more than MAX_SPLIT from one line is refused
const PHOTOS_PER_DRAFT = 5;
const PAIR_PER_HOUR = 10;
const CALLS_PER_MIN = 120; // any keyed call, per IP
const KEY_RE = /^[A-Za-z0-9_-]{20,100}$/;

type Origin = string | null;
/** An error's content-free code (callClaude's claude_*, notesAi's), or 'unknown': nothing else reaches a log. */
/** The notes calls' deps with their meter: ai_spend source 'tidy', ref the order id (and ai_limit on a refusal for money). */
const metered = (deps: Deps, orderId: string) => ({ ...deps, meter: aiMeter(deps, 'tidy', orderId) });
const codeOf = (e: unknown) => (e instanceof Error && /^[a-z0-9_]{1,40}$/.test(e.message) ? e.message : 'unknown');
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const reply = (origin: Origin) => (body: unknown, status = 200) => json(body, status, origin, isAppOrigin);

/** The ET calendar day (YYYY-MM-DD) and the instant it began, for the per-day limits' rate_hits window. */
function etDay(now: Date): { day: string; start: Date } {
  const fmt = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(d);
  const day = fmt(now);
  const hour = (d: Date) => new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, hour: '2-digit', hourCycle: 'h23' }).format(d);
  // ET midnight is 04:00 or 05:00 UTC
  const start = [4, 5].map((h) => new Date(`${day}T0${h}:00:00Z`)).find((d) => fmt(d) === day && hour(d) === '00')
    ?? new Date(`${day}T05:00:00Z`);
  return { day, start };
}

/**
 * After a sent round: the owner's round_received alert (Changes queue; dedupe per round) and the client's "We've got
 * your round" email (Plan 3 design §5), when the order has an email. Neither ever changes Send's answer; logs reason
 * codes only.
 */
async function roundReceived(deps: Deps, orderId: string, roundId: number, number: number, flagged: number) {
  const o = await deps.db.getOrder(orderId).catch(() => null);
  if (!o) return;
  const extra = `Round ${number}${flagged ? ` · ${flagged} flagged` : ''}`;
  await raiseAlert(deps, { orderId, kind: 'round_received', dedupeKey: `round_received:${roundId}`, order: { number: o.number, plan: o.plan }, extra })
    .catch(() => console.warn('alert_failed', 'round_received'));
  if (!o.client_email) return;
  try {
    const due = (await deps.db.listRounds(orderId)).find((r) => r.id === roundId)?.due_at ?? null;
    const secret = deps.env('ORDER_TOKEN_SECRET');
    const link = hasTokenSecret(secret) && o.stripe_session_id ? orderLink(await orderToken(secret, o.stripe_session_id)) : '';
    const timed = ((u: string, i: RequestInit = {}) => deps.fetch(u, { ...i, signal: AbortSignal.timeout(10_000) })) as typeof fetch;
    await sendEmail(o.client_email, 'round_received', { link, number: String(o.number), round: String(number), due: deadline(due) },
      { apiKey: deps.env('RESEND_API_KEY') ?? '', from: deps.env('EMAIL_FROM') ?? '' }, timed);
  } catch (e) {
    console.warn('client_email_failed', 'round_received', e instanceof Error && /^email_failed_\d+$/.test(e.message) ? e.message : 'error');
  }
}

/** One more use of a per-key, per-ET-day allowance; false once over `max`. */
async function underDaily(deps: Deps, what: string, id: string, max: number): Promise<boolean> {
  const { day, start } = etDay(deps.now());
  return (await deps.db.hitRate(`notes-${what}:${id}:${day}`, start)) <= max;
}

/** Client lines as sent: 1..max objects with a text of 1..2,000 characters (trimmed) and a kind. Null when malformed. */
function parseItems(v: unknown, max = Infinity): (Item & { photo_path?: unknown })[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > max) return null;
  const out: (Item & { photo_path?: unknown })[] = [];
  for (const x of v) {
    if (!isObj(x) || typeof x.text !== 'string') return null;
    const text = x.text.trim();
    if (!text || text.length > MAX_LINE) return null;
    out.push({ text, kind: x.kind === 'question' ? 'question' : 'change', ...(x.photo_path !== undefined ? { photo_path: x.photo_path } : {}) });
  }
  return out;
}

/** The order's current brief: its Markdown, else the summary cards' text; and its first heading as the app's title. */
async function briefOf(deps: Deps, orderId: string): Promise<{ text: string; title: string }> {
  const o = await deps.db.getOrder(orderId);
  const version = o?.brief_version ?? 0;
  const md = version > 0 ? (await deps.db.listBriefs(orderId)).find((b) => b.version === version)?.markdown ?? '' : '';
  const h = parseMarkdown(md).find((b) => b.t === 'h');
  const title = h && h.t === 'h' ? h.inl.map((i) => i.text).join('').replace(/\s+/g, ' ').trim() : '';
  if (md.trim()) return { text: md, title };
  const cards = (o?.summary as { cards?: unknown } | null)?.cards;
  const text = Array.isArray(cards)
    ? cards.filter(isObj).map((c) => `${String(c.title ?? '')}: ${String(c.text ?? '')}`).join('\n')
    : '';
  return { text, title };
}

/** The ruling a closed order gets for anything that only makes sense while rounds can be sent (none_left may wait a day). */
const closed = (k: KeyOrder) => !k.roundsLeft.open && k.roundsLeft.reason !== 'none_left';

export function makeHandler(deps: Deps) {
  return endpoint('client-notes', async (req, origin) => {
    const answer = reply(origin);
    const slug = appSlugFromOrigin(origin);
    if (!slug) return answer({ error: 'wrong_origin' }, 403);
    const ip = clientIp(req);
    const body = await readJson(req);
    if (!body) return answer({ error: 'bad_request' }, 400);

    if (body.action === 'pair') {
      if (!(await rateLimit(deps.db, `notes-pair:${ip}`, PAIR_PER_HOUR, 3600, deps.now))) return answer({ error: 'rate_limited' }, 429);
      const code = normalizePairCode(body.code);
      if (!code) return answer({ error: 'bad_code' }, 400);
      const codeHash = await hashPairCode(code);
      const codeSlug = await deps.db.pairCodeSlug(codeHash);
      if (codeSlug === null) return answer({ error: 'bad_code' }, 400);
      if (codeSlug !== slug) {
        // not burned, and not told apart from an unknown code: a live code's existence isn't revealed
        console.warn('notes_wrong_app');
        return answer({ error: 'bad_code' }, 400);
      }
      const key = newToken();
      const r = await deps.db.redeemPairCode(codeHash, await hashToken(key));
      if (r.outcome === 'ok') return answer({ key });
      if (r.outcome === 'expired') return answer({ error: 'expired' }, 410);
      return answer({ error: 'bad_code' }, 400);
    }

    if (!(await rateLimit(deps.db, `notes:${ip}`, CALLS_PER_MIN, 60, deps.now))) return answer({ error: 'rate_limited' }, 429);
    if (typeof body.key !== 'string' || !KEY_RE.test(body.key)) return answer({ error: 'bad_key' }, 401);
    const keyHash = await hashToken(body.key);
    const k = await deps.db.keyOrder(keyHash);
    if (!k) return answer({ error: 'bad_key' }, 401);
    if (k.slug !== slug) {
      console.warn('notes_wrong_app'); // Review Focus 1: a key is good only from its own app
      return answer({ error: 'wrong_app' }, 403);
    }

    switch (body.action) {
      case 'status': {
        const o = await deps.db.getOrder(k.orderId);
        const left = k.roundsLeft;
        const max = left.perDay ? o?.rounds_per_day ?? null : o?.rounds_max ?? null;
        return answer({ open: left.open, left: left.left, max, perDay: left.perDay, until: k.planEndsAt, reason: left.reason });
      }

      case 'tidy': {
        if (typeof body.words !== 'string' || !body.words.trim()) return answer({ error: 'bad_request' }, 400);
        if (body.words.length > MAX_WORDS) return answer({ error: 'too_long' }, 413);
        const current: Item[] = (Array.isArray(body.current) ? body.current : []).slice(0, MAX_CURRENT)
          .filter((c): c is Record<string, unknown> => isObj(c) && typeof c.text === 'string' && !!c.text.trim())
          .map((c) => ({ text: (c.text as string).slice(0, MAX_LINE), kind: c.kind === 'question' ? 'question' : 'change' }));
        if (closed(k)) return answer({ error: 'closed' }, 409);
        if (!(await underDaily(deps, 'tidy', keyHash, PER_DAY))) return answer({ error: 'limit' }, 429);
        const { title } = await briefOf(deps, k.orderId);
        try {
          return answer({ items: await tidyWords(metered(deps, k.orderId), body.words, current, title) });
        } catch (e) {
          const code = codeOf(e);
          if (code === 'tidy_empty') return answer({ error: 'nothing_found' }, 422);
          console.warn('tidy_failed', code);
          return answer({ error: 'tidy_failed' }, 502);
        }
      }

      case 'check': {
        if (Array.isArray(body.items) && body.items.length > MAX_LINES) return answer({ error: 'too_many', count: body.items.length }, 422);
        const items = parseItems(body.items, MAX_LINES);
        if (!items) return answer({ error: 'bad_request' }, 400);
        if (closed(k)) return answer({ error: 'closed' }, 409);
        if (!(await underDaily(deps, 'check', keyHash, PER_DAY))) return answer({ error: 'limit' }, 429);
        const { text } = await briefOf(deps, k.orderId);
        let checked: CheckedItem[];
        try {
          checked = await checkItems(metered(deps, k.orderId), items.map(({ text, kind }) => ({ text, kind })), text);
        } catch (e) {
          console.warn('check_failed', codeOf(e));
          return answer({ error: 'check_failed' }, 502);
        }
        // save_last_check holds a round's worth: lines past 25 must be removed before Send anyway, and an unsaved
        // line is simply checked again there.
        await deps.db.saveLastCheck(keyHash, checked.slice(0, MAX_LINES));
        return answer({ items: checked });
      }

      case 'photo': {
        if (closed(k)) return answer({ error: 'closed' }, 409);
        // ≤ 5 upload addresses per round draft (the order's next round number), per ET day: a removed photo's slot
        // comes back the next day or with the next round.
        const next = (await deps.db.listRounds(k.orderId)).reduce((m, r) => Math.max(m, r.number), 0) + 1;
        if (!(await underDaily(deps, 'photo', `${k.orderId}:r${next}`, PHOTOS_PER_DRAFT))) return answer({ error: 'limit' }, 429);
        const path = `${k.orderId}/${crypto.randomUUID()}.jpg`;
        return answer({ path, uploadUrl: await deps.db.createNotePhotoUploadUrl(path) });
      }

      case 'send': {
        if (Array.isArray(body.items) && body.items.length > MAX_LINES) return answer({ error: 'too_many', count: body.items.length }, 422);
        const items = parseItems(body.items, MAX_LINES);
        if (!items) return answer({ error: 'bad_request' }, 400);
        const photoRe = new RegExp(`^${k.orderId}/[0-9a-f-]{36}\\.jpg$`);
        if (items.some((i) => i.photo_path !== undefined && i.photo_path !== null && !(typeof i.photo_path === 'string' && photoRe.test(i.photo_path)))) {
          return answer({ error: 'bad_request' }, 400);
        }
        if (items.filter((i) => typeof i.photo_path === 'string').length > PHOTOS_PER_DRAFT) return answer({ error: 'too_many_photos' }, 422);
        if (body.raw !== undefined && body.raw !== null && typeof body.raw !== 'string') return answer({ error: 'bad_request' }, 400);
        const raw = typeof body.raw === 'string' && body.raw.trim() ? body.raw : null;
        if (raw && raw.length > MAX_WORDS) return answer({ error: 'too_long' }, 413);
        if (!k.roundsLeft.open) return answer({ error: k.roundsLeft.reason === 'none_left' ? 'none_left' : 'closed' }, 409);

        // Review Focus 2: every line not exactly as the last check answered it is checked again here, and this count
        // is the one that counts.
        const saved = new Map<string, CheckedItem>();
        const last = await deps.db.lastCheck(keyHash);
        for (const c of Array.isArray(last) ? last : []) {
          if (isObj(c) && typeof c.text === 'string') saved.set(c.text.trim(), c as unknown as CheckedItem);
        }
        const fresh = items.map((it, i) => ({ it, i })).filter(({ it }) => !saved.has(it.text));
        const groups = new Map<number, CheckedItem[]>();
        if (fresh.length) {
          if (!(await underDaily(deps, 'send-check', keyHash, SEND_CHECKS_PER_DAY))) return answer({ error: 'limit' }, 429);
          const { text } = await briefOf(deps, k.orderId);
          let checked: CheckedItem[];
          try {
            checked = await checkItems(metered(deps, k.orderId), fresh.map(({ it }) => ({ text: it.text, kind: it.kind })), text, SEND_MAX_SPLIT);
          } catch (e) {
            console.warn('check_failed', codeOf(e));
            return answer({ error: 'check_failed' }, 502); // never sent unchecked
          }
          // checkItems answers in request order: a split group carries splitFrom, a single line is the next index
          let cursor = 0;
          for (const c of checked) {
            const idx = c.splitFrom ?? cursor;
            cursor = idx + 1;
            const at = fresh[idx]?.i;
            if (at === undefined) continue;
            groups.set(at, [...(groups.get(at) ?? []), c]);
          }
        }
        const tagOf = (t: unknown): NoteTag | null => (NOTE_TAGS.includes(t as NoteTag) ? t as NoteTag : null);
        const final: NoteItem[] = [];
        let overSplit = false;
        items.forEach((it, i) => {
          const photo = typeof it.photo_path === 'string' ? it.photo_path : null;
          const isSaved = saved.has(it.text);
          const lines = isSaved ? [saved.get(it.text)!] : groups.get(i) ?? [{ text: it.text, kind: it.kind, tag: 'other', flagged: false }];
          if (lines.length > MAX_SPLIT) overSplit = true;
          // The client always sees what we read: a line that is still one line keeps the client's own words (the
          // model gives only its kind, tag and flag); the model's words go only on split pieces, whose count the
          // client was told.
          const own = isSaved || lines.length === 1;
          lines.forEach((c, n) => final.push({
            text: own ? it.text : c.text, kind: isSaved ? it.kind : c.kind, tag: tagOf(c.tag),
            flagged: c.flagged === true, flag_reason: c.flagged === true && typeof c.reason === 'string' && c.reason.trim() ? c.reason : null,
            ...(n === 0 && photo ? { photo_path: photo } : {}),
          }));
        });
        if (overSplit) return answer({ error: 'too_many', count: final.length }, 422);
        if (final.length > MAX_LINES) return answer({ error: 'too_many', count: final.length }, 422);

        const r = await deps.db.submitRound(keyHash, final, raw);
        if (r.outcome === 'sent') {
          await deps.db.saveLastCheck(keyHash, []).catch(() => console.warn('last_check_clear_failed'));
          if (r.roundId !== null && r.number !== null) await roundReceived(deps, k.orderId, r.roundId, r.number, final.filter((n) => n.flagged).length);
          return answer({ round: String(r.roundId), number: r.number });
        }
        if (r.outcome === 'closed' || r.outcome === 'none_left') return answer({ error: r.outcome }, 409);
        if (r.outcome === 'too_many') return answer({ error: 'too_many', count: final.length }, 422);
        console.warn('notes_send_bad');
        return answer({ error: 'bad_request' }, 400);
      }

      default:
        return answer({ error: 'bad_request' }, 400);
    }
  }, { origins: isAppOrigin });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
