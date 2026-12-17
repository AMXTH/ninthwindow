import { endpoint, json } from '../_shared/http.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { requireOwner } from '../_shared/owner.ts';
import { PUSH_ONLY } from '../_shared/alerts.ts';
import { etToday } from '../_shared/orders.ts';

const HOUR = 3_600_000;
const DAY = 86_400_000;
/** Keys are shown from this many days before they expire. */
const KEY_WARN_DAYS = 5;

const STAGES = ['submitted', 'brief', 'approved', 'full_build', 'building', 'testing', 'delivered', 'complete', 'declined'];

/** Whole days from today (Eastern, the owner's day) to a YYYY-MM-DD date: negative once past. */
const daysUntil = (date: string, now: Date) => Math.round((Date.parse(date + 'T00:00:00Z') - Date.parse(etToday(now) + 'T00:00:00Z')) / DAY);

/**
 * GET (owner only) -> the floor's first screen:
 *   briefsOwed  paid orders at stage 'submitted' (the same ones the brief-due alert counts)
 *   nextDue     the one of them whose brief is due first (created_at + the owner's brief hours), or null
 *   line        how many orders sit at each of the nine stages (0 when none)
 *   needsYou    open (undismissed) alerts, except the push-only kinds (PUSH_ONLY): highest priority first, then newest. number is null for an alert with no order
 *   queues      builds: approved orders (oldest promise first) waiting for or in their first build: orderId, number,
 *               firstName, dueAt (build_due_at), autoStartsAt (approval + auto-build hours; null when auto-start is off or a
 *               build has run). changes: the open rounds of delivered orders (queued, building, testing), oldest due first:
 *               orderId, number, firstName, round, status, dueAt, autoStartsAt (queued rounds only, sent + auto-build hours)
 *   keys        key dates within 5 days of expiring, or past (daysLeft is negative once past), soonest first
 * Reads only. Logs nothing.
 */
export function makeHandler(deps: Deps) {
  return endpoint('owner-floor', async (req, origin) => {
    const owner = await requireOwner(deps, req, origin);
    if (owner instanceof Response) return owner;

    const now = deps.now();
    const [settings, submitted, counts, alerts] = await Promise.all([
      deps.db.getOwnerSettings(), deps.db.listOrders({ stage: 'submitted', limit: 500 }), deps.db.stageCounts(),
      deps.db.listOpenAlerts().then((rows) => rows.filter((a) => !PUSH_ONLY.has(a.kind))),
    ]);
    const owed = submitted.filter((o) => o.payment_state != null)
      .map((o) => ({ o, due: new Date(o.created_at ?? now.toISOString()).getTime() + settings.briefHours * HOUR }))
      .sort((a, b) => a.due - b.due);
    const first = owed[0];

    const numbers = new Map<string, number | null>();
    for (const id of new Set(alerts.flatMap((a) => (a.order_id ? [a.order_id] : [])))) {
      numbers.set(id, (await deps.db.getOrder(id))?.number ?? null);
    }
    const needsYou = alerts
      .sort((a, b) => b.priority - a.priority || b.created_at.localeCompare(a.created_at))
      .map((a) => ({
        id: a.id, kind: a.kind, orderId: a.order_id, number: a.order_id ? numbers.get(a.order_id) ?? null : null,
        title: a.title, createdAt: a.created_at, priority: a.priority,
      }));

    const autoHours = await deps.db.getAutoBuildHours();
    const autoAt = (from: string | null | undefined) =>
      autoHours === null || !from ? null : new Date(new Date(from).getTime() + autoHours * HOUR).toISOString();
    const [approved, delivered] = await Promise.all([
      deps.db.listOrders({ stage: 'approved', limit: 200 }), deps.db.listOrders({ stage: 'delivered', limit: 200 }),
    ]);
    const builds = (await Promise.all(approved.map(async (o) => ({
      orderId: o.id, number: o.number, firstName: o.first_name ?? '', dueAt: o.build_due_at ?? null,
      // a sketch (the Clickable preview) or a mockup is not a build: the order still auto-starts (auto_build_candidates, 0029, 0040)
      autoStartsAt: (await deps.db.listBuilds(o.id)).some((x) => x.kind !== 'sketch' && x.kind !== 'mockup') ? null : autoAt(o.approved_at),
    })))).sort((a, b) => (a.dueAt ?? '9').localeCompare(b.dueAt ?? '9') || a.number - b.number);
    const changes = (await Promise.all(delivered.map(async (o) => (await deps.db.listRounds(o.id))
      .filter((r) => r.status === 'queued' || r.status === 'building' || r.status === 'testing')
      .map((r) => ({
        orderId: o.id, number: o.number, firstName: o.first_name ?? '', round: r.number, status: r.status, dueAt: r.due_at,
        autoStartsAt: r.status === 'queued' ? autoAt(r.sent_at) : null,
      }))))).flat().sort((a, b) => (a.dueAt ?? '9').localeCompare(b.dueAt ?? '9') || a.number - b.number || a.round - b.round);

    const keys = settings.keyDates
      .map((k) => ({ key: k.key, label: k.label, expires: k.expires, doc: k.doc, daysLeft: daysUntil(k.expires, now) }))
      .filter((k) => k.daysLeft <= KEY_WARN_DAYS)
      .sort((a, b) => a.daysLeft - b.daysLeft);

    return json({
      briefsOwed: owed.length,
      nextDue: first ? { orderId: first.o.id, number: first.o.number, firstName: first.o.first_name ?? '', dueAt: new Date(first.due).toISOString() } : null,
      line: Object.fromEntries(STAGES.map((st) => [st, counts[st] ?? 0])),
      needsYou,
      queues: { builds, changes },
      keys,
    }, 200, origin);
  }, { get: true });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
