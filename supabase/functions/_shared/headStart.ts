import type { BriefDeck, Deps, FullReport, OrderRow, Path2Job } from './db.ts';
import { laterItems, oneLine } from './briefDraft.ts';

/** The heading of the build plan's extra section on a head start (studio-order adds it; the robot builds it too). */
export const ALSO_BUILD_HEADING = 'Full version: also build';
/** At most this many extra items go to the robot and to the Floor's "Still to build". */
const MAX_ITEMS = 20;
/** The halfway check's lines: 1 to 10, each at most 160 characters (SQL path2_lines_ok). */
const LINE_MAX = 160;
const LINES_MAX = 10;

/**
 * What the full version adds to the brief's first version, one line each, de-duplicated (case and spacing ignored), in
 * order: the job's quote items (what the client was quoted and paid for: the suggestions on a recommended version, the
 * brief's "Later" items on a full one), then on a full version also the deck's `full.adds` (the bigger version's
 * features) and the brief's "Later, if you want it" items. At most 20.
 */
export function fullExtras(job: Pick<Path2Job, 'quote'>, briefMd: string | null, deck: BriefDeck | null): string[] {
  const quoted = Array.isArray(job.quote.items) ? job.quote.items.filter((i): i is string => typeof i === 'string') : [];
  const more = job.quote.kind === 'recommended' ? [] : [...(deck?.full?.adds ?? []), ...(briefMd ? laterItems(briefMd) : [])];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...quoted, ...more]) {
    const line = oneLine(String(raw));
    const key = line.toLowerCase().replace(/[*_`]/g, '');
    if (!line || seen.has(key)) continue;
    seen.add(key);
    out.push(line);
  }
  return out.slice(0, MAX_ITEMS);
}

/**
 * The build plan a head start's robot gets: the brief's build plan, then a clearly headed section that lists what the
 * full version adds. With no extras the plan is unchanged (the robot builds the plan as it is).
 */
export function fullBuildPlan(plan: string, extras: string[]): string {
  if (extras.length === 0) return plan;
  return `${plan.trimEnd()}\n\n## ${ALSO_BUILD_HEADING}\n\n`
    + 'The client paid for the full version. Build everything in the plan above, and also these, in the same look:\n\n'
    + `${extras.map((x) => `- ${x}`).join('\n')}\n`;
}

/**
 * The full version's extras and the first version's screens for an order with a Path 2 job, from its latest sent brief
 * and the draft that brief was sent from (its deck). Never throws: a lookup that fails gives what it can.
 */
export async function fullScope(deps: Deps, o: OrderRow, job: Pick<Path2Job, 'quote'>): Promise<{ extras: string[]; screens: string[] }> {
  try {
    const briefs = await deps.db.listBriefs(o.id);
    const latest = briefs.reduce<(typeof briefs)[number] | null>((a, r) => (a === null || r.version > a.version ? r : a), null);
    const draft = latest?.draft_id ? await deps.db.getBriefDraft(latest.draft_id).catch(() => null) : null;
    const deck = draft && draft.order_id === o.id ? draft.deck : null;
    const screens = Array.isArray(deck?.screens) ? deck.screens.filter((x): x is string => typeof x === 'string') : [];
    return { extras: fullExtras(job, latest?.markdown ?? draft?.brief_md ?? null, deck), screens };
  } catch {
    console.warn('head_start_scope_failed', 'error');
    return { extras: fullExtras(job, null, null), screens: [] };
  }
}

/** A line cut to the halfway check's 160 characters (ending in …). */
const fit = (s: string) => {
  const l = oneLine(s);
  return [...l].length > LINE_MAX ? `${[...l].slice(0, LINE_MAX - 1).join('').trimEnd()}…` : l;
};

/**
 * The halfway check pre-filled from a finished head start: done = the first version's screens, then what the robot's
 * report says it built; left = what the report says it left (with why). With no report (a robot from before 0044): done
 * = the robot's summary line and the first version's screens, left = the full version's extras. Each list 0 to 10 lines
 * of at most 160 characters (the owner edits them).
 */
export function halfwayPrefill(summary: string | null, screens: string[], extras: string[], report: FullReport | null = null):
  { done: string[]; left: string[] } {
  const shown = screens.map((s) => `${s} screen`);
  const done = report ? [...shown, ...report.built] : [...(summary && summary.trim() ? [summary] : []), ...shown];
  const left = report ? report.left : extras;
  return { done: done.map(fit).filter(Boolean).slice(0, LINES_MAX), left: left.map(fit).filter(Boolean).slice(0, LINES_MAX) };
}
