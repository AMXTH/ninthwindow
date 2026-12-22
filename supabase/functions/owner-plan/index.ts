import { endpoint, json, readJson } from '../_shared/http.ts';
import { dbFromEnv, type Deps, type PlanState } from '../_shared/db.ts';
import { requireOwner } from '../_shared/owner.ts';
import { rateLimit } from '../_shared/guard.ts';
import { aiMeter } from '../_shared/aiSpend.ts';
import { tidyPlanNote } from '../_shared/planTidy.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9-]{1,40}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_WORDS = 24_000;
const MAX_LINES = 50;
const MAX_LINE = 1000;
const TIDY_PER_HOUR = 60;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isState = (v: unknown): v is PlanState => typeof v === 'string' && ['d', 'p', 'o', 'l'].includes(v);
const isId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const text = (v: unknown, max: number): v is string => typeof v === 'string' && !!v.trim() && v.length <= max;
/** A real calendar day (2027-02-30 is not one). */
const isDay = (v: unknown): v is string => {
  if (typeof v !== 'string' || !DAY.test(v)) return false;
  const t = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === v;
};
const lines = (v: unknown): string[] | null =>
  Array.isArray(v) && v.length <= MAX_LINES && v.every((x) => typeof x === 'string' && x.length <= MAX_LINE) ? (v as string[]).map((x) => x.trim()).filter(Boolean) : null;

/** What the screen needs to draw a plan at all: windows with ids and names, steps with unique ids, a title and a state. */
export function goodPlan(d: unknown): d is Record<string, unknown> {
  if (!isObj(d) || !text(d.asOf, 40) || !Array.isArray(d.windows) || d.windows.length < 1 || d.windows.length > 9) return false;
  const seen = new Set<string>();
  const wins = new Set<string>();
  return d.windows.every((w) => {
    if (!isObj(w) || typeof w.id !== 'string' || !SLUG.test(w.id) || wins.has(w.id) || !text(w.name, 60) || !Array.isArray(w.items)) return false;
    wins.add(w.id);
    return w.items.every((i) => {
      if (!isObj(i) || typeof i.id !== 'string' || !SLUG.test(i.id) || seen.has(i.id) || !text(i.title, 200) || !isState(i.state)) return false;
      seen.add(i.id);
      return true;
    });
  });
}

/**
 * The Plan tab (owner only; tables in 0047). GET answers everything: { plan, updatedAt, ticks: { item: state },
 * notes: [{ id, win, pri, raw, title, points, asks, sentAt, createdAt }], dates: [{ id, title, on }] }; plan null before
 * the first sync. POST takes one of, and answers { ok: true } unless said:
 *   { plan }                       a new plan (goodPlan, else 400 bad_plan); the owner's newer ticks stay (SQL save_plan)
 *   { tick: { item, state } }
 *   { note: { id, win, pri, raw, title, points, asks } }   adds or replaces; it then needs sending again
 *   { sent: id }                   404 not_found when the note is gone
 *   { deleteNote: id }
 *   { date: { id, title, on } }, { deleteDate: id }
 *   { tidy: { words, current? } }  200 { title, points, asks }. 413 too_long, 422 nothing_found, 429 rate_limited (60 an
 *                                  hour), 502 tidy_failed. Nothing is saved.
 * Anything else: 400 bad_request. Logs reason codes only, never the plan's or a note's words.
 */
export function makeHandler(deps: Deps) {
  return endpoint('owner-plan', async (req, origin) => {
    const owner = await requireOwner(deps, req, origin);
    if (owner instanceof Response) return owner;
    const fail = (error: string, status = 400) => json({ error }, status, origin);
    const ok = () => json({ ok: true }, 200, origin);

    if (req.method === 'GET') {
      const p = await deps.db.getPlan();
      return json({
        plan: p.doc, updatedAt: p.updatedAt, ticks: Object.fromEntries(p.ticks.map((t) => [t.item, t.state])),
        notes: p.notes.map((n) => ({
          id: n.id, win: n.win, pri: n.pri, raw: n.raw, title: n.title, points: n.points, asks: n.asks, sentAt: n.sent_at, createdAt: n.created_at,
        })),
        dates: p.dates.map((d) => ({ id: d.id, title: d.title, on: d.on_date })),
      }, 200, origin);
    }

    const b = await readJson(req);
    if (!b || Object.keys(b).length !== 1) return fail('bad_request');

    if ('plan' in b) {
      if (!goodPlan(b.plan)) return fail('bad_plan');
      await deps.db.savePlan(b.plan);
      return ok();
    }
    if (isObj(b.tick)) {
      const { item, state } = b.tick;
      if (typeof item !== 'string' || !SLUG.test(item) || !isState(state)) return fail('bad_request');
      await deps.db.setPlanTick(item, state);
      return ok();
    }
    if (isObj(b.note)) {
      const n = b.note, points = lines(n.points), asks = lines(n.asks);
      if (!isId(n.id) || !(n.win === null || (typeof n.win === 'string' && SLUG.test(n.win))) || ![0, 1, 2].includes(n.pri as number)
        || !text(n.raw, MAX_WORDS) || !(n.title === null || text(n.title, 120)) || !points || !asks) return fail('bad_request');
      await deps.db.savePlanNote({ id: n.id, win: n.win as string | null, pri: n.pri as number, raw: n.raw, title: n.title as string | null, points, asks });
      return ok();
    }
    if (isId(b.sent)) return (await deps.db.markPlanNoteSent(b.sent)) ? ok() : fail('not_found', 404);
    if (isId(b.deleteNote)) {
      await deps.db.deletePlanNote(b.deleteNote);
      return ok();
    }
    if (isObj(b.date)) {
      const { id, title, on } = b.date;
      if (!isId(id) || !text(title, 120) || !isDay(on)) return fail('bad_request');
      await deps.db.savePlanDate({ id, title: title.trim(), on_date: on });
      return ok();
    }
    if (isId(b.deleteDate)) {
      await deps.db.deletePlanDate(b.deleteDate);
      return ok();
    }
    if (isObj(b.tidy)) {
      const { words, current: c } = b.tidy;
      if (typeof words !== 'string' || !words.trim()) return fail('bad_request');
      if (words.length > MAX_WORDS) return fail('too_long', 413);
      const points = isObj(c) ? lines(c.points) : null, asks = isObj(c) ? lines(c.asks) : null;
      const current = isObj(c) && typeof c.title === 'string' && points && asks ? { title: c.title.slice(0, 120), points, asks } : null;
      if (!(await rateLimit(deps.db, `owner-plan-tidy:${owner.userId}`, TIDY_PER_HOUR, 3600, deps.now))) return fail('rate_limited', 429);
      try {
        return json(await tidyPlanNote(deps, words, current, aiMeter(deps, 'tidy')), 200, origin);
      } catch (e) {
        const code = e instanceof Error && /^[a-z0-9_]{1,40}$/.test(e.message) ? e.message : 'unknown';
        console.warn('plan_tidy_failed', code);
        return code === 'tidy_empty' ? fail('nothing_found', 422) : fail('tidy_failed', 502);
      }
    }
    return fail('bad_request');
  }, { get: true });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
