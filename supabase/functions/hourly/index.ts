import { json } from '../_shared/http.ts';
import { type AlertKind, dbFromEnv, type Deps } from '../_shared/db.ts';
import { secretMatches } from '../_shared/cron.ts';
import { deliverAlert, raiseAlert } from '../_shared/alerts.ts';

/**
 * POST, called every hour at minute 41 by pg_cron + pg_net (migration 0013, invoke_hourly) with the header
 * `x-cron-secret`, the same guard as the daily job (DAILY_CRON_SECRET, 32+ chars, else 401). Not a browser endpoint.
 *
 * Each step runs on its own: a step that throws is logged and reported as { error }, the others still run. The answer
 * is { ok, steps } with counts only, never titles, numbers or ids. 500 when a step threw; 200 otherwise, with ok:false
 * when an alert could not be delivered (it stays stored and the `retry` step tries again, up to 5 attempts in 2 days).
 * Every alert has a dedupe key, so a second run raises nothing new.
 *   briefDue    brief_due:<orderId>, for briefs due within 12 h or already late.
 *   holdEnding  hold_ending:<orderId>:<hold_expires_at>, for holds ending within 24 h; "final brief, not approved"
 *               when the brief has been sent and only the client's approval is missing.
 *   events      stuck or refund_needed per order event of the last 2 days, event:<event_id>. The daily job writes the
 *               stuck events once a day, so a still-stuck order is told again each day.
 *   retry       the stored alerts that were never delivered (not the ones this run just raised). After 45 s the
 *               rest are counted as `deferred` and wait for the next hour.
 */
const DUE_HOURS = 12;
const MAX_RETRIES = 20;
/** Stop raising and retrying after this long (deps.now), inside pg_net's 60 s. The rest stay unsent for the next hour. */
const BUDGET_MS = 45_000;

/** One run: when it started, and the alerts it raised itself (the retry step must not try those a second time). */
interface Run { started: number; raised: Set<string> }

const REFUND: ReadonlySet<string> = new Set(['checkout_rejected', 'duplicate_payment', 'release_failed_captured']);

const reason = (e: unknown) => (e instanceof Error && /^[a-z0-9_]{1,64}$/.test(e.message) ? e.message : 'error');

interface Counts { due: number; raised: number; duplicate: number; failed: number; deferred: number }

const overBudget = (deps: Deps, run: Run) => deps.now().getTime() - run.started >= BUDGET_MS;

/** Raises each alert on its own, so one bad row never stops the rest. */
async function raiseAll(deps: Deps, run: Run, items: Parameters<typeof raiseAlert>[1][]): Promise<Counts> {
  const c: Counts = { due: items.length, raised: 0, duplicate: 0, failed: 0, deferred: 0 };
  for (const a of items) {
    if (overBudget(deps, run)) {
      c.deferred++; // not raised: still due next hour
      continue;
    }
    try {
      const r = await raiseAlert(deps, a);
      if (r !== 'duplicate') run.raised.add(a.dedupeKey); // delivery was just tried; retry leaves it to the next run
      if (r === 'duplicate') c.duplicate++;
      else {
        c.raised++;
        if (r === 'failed') c.failed++; // stored, not delivered: the retry step picks it up
      }
    } catch {
      c.failed++;
      run.raised.add(a.dedupeKey);
      console.warn('alert_failed', a.kind);
    }
  }
  return c;
}

async function briefDue(deps: Deps, run: Run) {
  const rows = await deps.db.briefsDueSoon(DUE_HOURS);
  return raiseAll(deps, run, rows.map((o) => ({
    orderId: o.id, kind: 'brief_due' as AlertKind, dedupeKey: `brief_due:${o.id}`, order: { number: o.number, plan: o.plan },
  })));
}

async function holdEnding(deps: Deps, run: Run) {
  const rows = await deps.db.holdsEndingSoon();
  return raiseAll(deps, run, rows.map((o) => ({
    orderId: o.id, kind: 'hold_ending' as AlertKind, dedupeKey: `hold_ending:${o.id}:${o.holdExpiresAt}`,
    order: { number: o.number, plan: o.plan }, ...(o.final ? { extra: 'final brief, not approved' } : {}),
  })));
}

async function events(deps: Deps, run: Run) {
  const rows = await deps.db.alertableEvents();
  return raiseAll(deps, run, rows.map((e) => ({
    orderId: e.orderId, kind: (REFUND.has(e.kind) ? 'refund_needed' : 'stuck') as AlertKind, dedupeKey: `event:${e.eventId}`,
    order: e.number === null ? null : { number: e.number, plan: e.plan }, extra: e.kind.replace(/_/g, ' '),
  })));
}

async function retry(deps: Deps, run: Run) {
  const rows = (await deps.db.unsentAlerts()).filter((r) => !run.raised.has(r.dedupe_key)).slice(0, MAX_RETRIES);
  const c = { due: rows.length, sent: 0, failed: 0, deferred: 0 };
  for (const row of rows) {
    if (overBudget(deps, run)) {
      c.deferred++;
      continue;
    }
    try {
      if ((await deliverAlert(deps, row)) === 'failed') c.failed++;
      else c.sent++;
    } catch {
      c.failed++;
      console.warn('alert_failed', row.kind);
    }
  }
  return c;
}

const STEPS: [string, (deps: Deps, run: Run) => Promise<object>][] = [
  ['briefDue', briefDue],
  ['holdEnding', holdEnding],
  ['events', events],
  ['retry', retry],
];

export function makeHandler(deps: Deps) {
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (!(await secretMatches(req.headers.get('x-cron-secret'), deps.env('DAILY_CRON_SECRET')))) {
      return json({ error: 'unauthorized' }, 401);
    }
    const run: Run = { started: deps.now().getTime(), raised: new Set() };
    const steps: Record<string, unknown> = {};
    let ok = true;
    let threw = false;
    for (const [name, step] of STEPS) {
      try {
        const r = await step(deps, run);
        steps[name] = r;
        if ((r as { failed?: number }).failed) ok = false;
      } catch (e) {
        ok = false;
        threw = true;
        steps[name] = { error: reason(e) };
        console.error('hourly_step_failed', name, reason(e));
      }
    }
    return json({ ok, steps }, threw ? 500 : 200);
  };
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
