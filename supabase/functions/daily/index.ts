import { json } from '../_shared/http.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { hashToken } from '../_shared/tokens.ts';
import { draftToken, hasTokenSecret, orderToken } from '../_shared/orderToken.ts';
import { sendEmail } from '../_shared/email.ts';
import { dayLine, orderLink, resumeLink } from '../_shared/orders.ts';
import { SLUG } from '../_shared/studio.ts';
import { createStripe } from '../_shared/stripe.ts';
import { stripeReason } from '../_shared/orderAccess.ts';
import { secretMatches } from '../_shared/cron.ts';
import { alertForOrder, RESOLVED_BY } from '../_shared/alerts.ts';

/**
 * POST, called once a day at 09:17 UTC by pg_cron + pg_net (migration 0007) with the header `x-cron-secret`.
 * Not a browser endpoint: no CORS, no Turnstile. The header must equal DAILY_CRON_SECRET (32+ chars), else 401.
 *
 * Steps run one after the other and each on its own: a failing step is logged with a reason code and reported as
 * { error } in the summary, and the others still run. The answer is { ok, steps } with counts only; it never carries
 * emails, tokens or ids. 500 when a step threw; 200 otherwise, with ok:false when any step counted failed > 0.
 *   reminders  day-5 draft_reminder, once per draft: claim (reminded_at) before sending, release if the send fails.
 *              At most 50 a run, 600 ms apart (Resend's rate limit), one retry after a 429; the rest wait for tomorrow,
 *              so the run stays well inside pg_net's 60 s timeout.
 *   expire     drafts expired over 4 days ago (0010: past Stripe's 3-day webhook retries) and not referenced by an order:
 *              their drafts/<id>/ uploads, then the row.
 *   holds      hold_expiring event for held orders whose hold ends within 24 h (at most one per order per UTC day).
 *   keepalive  select 1, so the free project never pauses.
 *   rateHits   rate_hits windows older than 1 day.
 *   capturing  orders stuck in 'capturing' for 10+ minutes, settled from the hold PaymentIntent's status.
 *   stuck      orders still in fee_paid (no hold) an hour after payment, or whose order email has not gone out
 *              (migration 0010, at most once per order, reason and UTC day): the events only. The hourly job raises the
 *              owner alerts from them.
 *   hostingEnding  the client's hosting_ending email, once per order (the email_hosting_ending claim: claim, send, mark
 *              sent; a failed send releases it and tomorrow's run tries again), on the first run within 7 days of
 *              hosted_until (hostingEndingDue, 0027), with their order page link and the date (ET). Paced as reminders.
 *   hostingExpired  each order whose hosted_until has passed (hostingExpiredDue): its handover zips under '<slug>/' in
 *              the `handovers` bucket are deleted, then expire_hosting queues the `expired` clean-up (the hourly job
 *              dispatches it) and clears handover_zip_path. A storage failure leaves the order for tomorrow.
 *   clientData  the 90-day clean-up the privacy policy promises (clientDataDue, 0045): 90 days after an order's hosting
 *              ended, or after it closed without a build, its files (photos, briefs, note photos, mockups) are removed,
 *              then delete_client_data deletes the answers, briefs, drafts and notes. The order record stays. A storage
 *              failure leaves the order for tomorrow. Counts only, at most 50 a run.
 *   orphanUploads  drafts/<id>/ folders in the uploads bucket that have no draft row (and no order made from the draft)
 *              and whose newest object is over a day old: the objects are removed. Counts only, at most 200 folders a run.
 *   orphanBriefs   objects in the briefs bucket over a day old that no briefs row (nor orders.brief_path) points at (a
 *              send that threw after the upload): removed. Counts only, at most 200 a run.
 *   These three are housekeeping, so they run last and stop 45 s after the run started (inside pg_net's 60 s): what
 *   they did not reach, or what is past the 200 a run, is counted as `deferred` and waits for tomorrow.
 */
const MAX_REMINDERS = 50;
const SEND_GAP_MS = 600;
const RETRY_429_MS = 1500;

type Sleep = (ms: number) => Promise<void>;
const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const reason = (e: unknown) => (e instanceof Error && /^[a-z0-9_]{1,64}$/.test(e.message) ? e.message : 'error');

async function reminders(deps: Deps, sleep: Sleep) {
  const secret = deps.env('ORDER_TOKEN_SECRET');
  if (!hasTokenSecret(secret)) throw new Error('no_token_secret');
  const opts = { apiKey: deps.env('RESEND_API_KEY') ?? '', from: deps.env('EMAIL_FROM') ?? '' };
  const ids = await deps.db.dueDraftReminders();
  const c = { due: ids.length, sent: 0, skipped: 0, failed: 0, deferred: 0 };
  let attempts = 0;
  for (const id of ids) {
    if (attempts >= MAX_REMINDERS) {
      c.deferred++; // never claimed: tomorrow's run picks it up
      continue;
    }
    const token = await draftToken(secret, id);
    // The claim also checks the stored hash, so a draft whose token is not derivable is never sent a dead link.
    const email = await deps.db.claimDraftReminder(id, await hashToken(token));
    if (!email) {
      c.skipped++;
      continue;
    }
    if (attempts++ > 0) await sleep(SEND_GAP_MS);
    const send = () => sendEmail(email, 'draft_reminder', { link: resumeLink(token) }, opts, deps.fetch);
    try {
      try {
        await send();
      } catch (e) {
        if (reason(e) !== 'email_failed_429') throw e;
        await sleep(RETRY_429_MS);
        await send();
      }
      c.sent++;
    } catch (e) {
      c.failed++;
      console.warn('draft_reminder_failed', reason(e));
      await deps.db.releaseDraftReminder(id);
    }
  }
  return c;
}

async function expire(deps: Deps) {
  const ids = await deps.db.expiredDrafts();
  const c = { expired: ids.length, deleted: 0, objects: 0, failed: 0 };
  for (const id of ids) {
    try {
      c.objects += await deps.db.removeDraftObjects(id); // files first: a row is never deleted with files left behind
      if (await deps.db.deleteExpiredDraft(id)) c.deleted++;
    } catch (e) {
      c.failed++;
      console.warn('draft_expire_failed', reason(e));
    }
  }
  return c;
}

const ORPHAN_AGE_MS = 24 * 3_600_000;
const MAX_ORPHANS = 200;
/** The housekeeping steps stop this long after the run started (deps.now), inside pg_net's 60 s. */
const BUDGET_MS = 45_000;

/** When the run started, for the housekeeping steps' time budget. */
interface Run { started: number }
const overBudget = (deps: Deps, run: Run) => deps.now().getTime() - run.started >= BUDGET_MS;

async function orphanUploads(deps: Deps, _sleep: Sleep, run: Run) {
  const c = { folders: 0, objects: 0, failed: 0, deferred: 0 };
  const cutoff = deps.now().getTime() - ORPHAN_AGE_MS;
  for (const f of await deps.db.listDraftFolders()) {
    if (c.folders >= MAX_ORPHANS || overBudget(deps, run)) {
      c.deferred++; // not looked at: tomorrow's run does
      continue;
    }
    try {
      if (new Date(f.newest).getTime() >= cutoff || await deps.db.draftExists(f.draftId)) continue;
      c.objects += await deps.db.removeDraftObjects(f.draftId);
      c.folders++;
    } catch (e) {
      c.failed++;
      console.warn('orphan_uploads_failed', reason(e));
    }
  }
  return c;
}

async function orphanBriefs(deps: Deps, _sleep: Sleep, run: Run) {
  const c = { removed: 0, failed: 0, deferred: 0 };
  const cutoff = deps.now().getTime() - ORPHAN_AGE_MS;
  for (const o of await deps.db.listBriefObjects()) {
    if (c.removed >= MAX_ORPHANS || overBudget(deps, run)) {
      c.deferred++;
      continue;
    }
    try {
      if (new Date(o.created).getTime() >= cutoff || await deps.db.briefPathReferenced(o.path)) continue;
      await deps.db.deleteBriefObject(o.path);
      c.removed++;
    } catch (e) {
      c.failed++;
      console.warn('orphan_briefs_failed', reason(e));
    }
  }
  return c;
}

const MAX_CLIENT_DATA = 50;

async function clientData(deps: Deps, _sleep: Sleep, run: Run) {
  const ids = await deps.db.clientDataDue();
  const c = { due: ids.length, deleted: 0, objects: 0, skipped: 0, failed: 0, deferred: 0 };
  let tried = 0;
  for (const id of ids) {
    if (tried >= MAX_CLIENT_DATA || overBudget(deps, run)) {
      c.deferred++;
      continue;
    }
    tried++;
    try {
      c.objects += await deps.db.removeOrderObjects(id); // files first: the rows are never marked done with files left behind
      if (await deps.db.deleteClientData(id)) c.deleted++;
      else c.skipped++;
    } catch (e) {
      c.failed++;
      console.warn('client_data_failed', reason(e));
    }
  }
  return c;
}

async function capturing(deps: Deps) {
  const stuck = await deps.db.stuckCapturingOrders();
  const c = { stuck: stuck.length, approved: 0, held: 0, expired: 0, unresolved: 0, failed: 0 };
  if (stuck.length === 0) return c;
  const stripe = createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', deps.fetch);
  for (const o of stuck) {
    if (!o.holdIntent) {
      c.unresolved++;
      console.warn('capture_unresolved', 'no_intent');
      continue;
    }
    let status: string;
    try {
      status = (await stripe.retrievePaymentIntent(o.holdIntent)).status;
    } catch (e) {
      c.failed++; // leave the order alone; tomorrow's run (or a webhook) tries again
      console.warn('capture_reconcile_failed', stripeReason(e));
      continue;
    }
    const detail = { intent: o.holdIntent, pi_status: status, via: 'daily' };
    // Each outcome goes through a guarded SQL path, which writes the order_events row. A captured hold is the truth
    // whoever captured it (complete_approve); a revert is applied only while the claim is still stale.
    if (status === 'succeeded') {
      if (await deps.db.completeApprove(o.id, detail)) {
        c.approved++;
        await alertForOrder(deps, o.id, 'approved', RESOLVED_BY.approved);
      } else c.unresolved++;
    } else if (status === 'requires_capture' || status === 'canceled') {
      const to = status === 'canceled' ? 'hold_expired' : 'held';
      if (await deps.db.revertStaleCapture(o.id, to, detail)) c[to === 'held' ? 'held' : 'expired']++;
      else c.unresolved++;
    } else {
      c.unresolved++;
      console.warn('capture_unresolved', /^[a-z_]{1,32}$/.test(status) ? status : 'unknown_status');
    }
  }
  return c;
}

/** 10 s per call, as the alerts: a hung Resend must not stall the run past pg_net's 60 s. */
const timed = (deps: Deps) => ((u: string, i: RequestInit = {}) => deps.fetch(u, { ...i, signal: AbortSignal.timeout(10_000) })) as typeof fetch;

async function hostingEnding(deps: Deps, sleep: Sleep) {
  const kind = 'email_hosting_ending';
  const rows = await deps.db.hostingEndingDue();
  const c = { due: rows.length, sent: 0, skipped: 0, failed: 0 };
  const secret = deps.env('ORDER_TOKEN_SECRET');
  const opts = { apiKey: deps.env('RESEND_API_KEY') ?? '', from: deps.env('EMAIL_FROM') ?? '' };
  let attempts = 0;
  for (const row of rows) {
    try {
      const o = await deps.db.getOrder(row.orderId);
      if (!o?.client_email || !(await deps.db.claimOrderEmail(o.id, kind))) {
        c.skipped++; // no address, or sent already / being sent by another run
        continue;
      }
      try {
        if (attempts++ > 0) await sleep(SEND_GAP_MS);
        const link = hasTokenSecret(secret) && o.stripe_session_id ? orderLink(await orderToken(secret, o.stripe_session_id)) : '';
        await sendEmail(o.client_email, 'hosting_ending', { link, number: String(o.number), until: dayLine(row.hostedUntil) }, opts, timed(deps));
      } catch (e) {
        await deps.db.releaseOrderEmail(o.id, kind).catch(() => {});
        throw e;
      }
      await deps.db.markOrderEmailSent(o.id, kind);
      c.sent++;
    } catch (e) {
      c.failed++;
      console.warn('hosting_ending_failed', reason(e));
    }
  }
  return c;
}

async function hostingExpired(deps: Deps) {
  const rows = await deps.db.hostingExpiredDue();
  const c = { due: rows.length, expired: 0, zips: 0, failed: 0 };
  for (const row of rows) {
    try {
      // the zips first: the order is never marked expired with its download left behind
      if (row.slug && SLUG.test(row.slug)) c.zips += await deps.db.removeHandoverZips(row.slug);
      if (await deps.db.expireHosting(row.orderId)) c.expired++;
    } catch (e) {
      c.failed++;
      console.warn('hosting_expire_failed', reason(e));
    }
  }
  return c;
}

/** Writes the stuck events (once per order, reason and UTC day). The hourly job turns them into owner alerts. */
async function stuck(deps: Deps) {
  return { flagged: (await deps.db.flagStuckOrders()).length };
}

const STEPS: [string, (deps: Deps, sleep: Sleep, run: Run) => Promise<Record<string, unknown>>][] = [
  ['reminders', reminders],
  ['expire', expire],
  ['holds', async (deps) => ({ flagged: await deps.db.flagExpiringHolds() })],
  ['keepalive', async (deps) => (await deps.db.ping(), { ok: true })],
  ['rateHits', async (deps) => ({ deleted: await deps.db.purgeRateHits() })],
  ['capturing', capturing],
  ['stuck', stuck],
  ['hostingEnding', hostingEnding],
  ['hostingExpired', hostingExpired],
  // housekeeping last, under the time budget: the steps above must never wait on a large storage sweep
  ['clientData', clientData],
  ['orphanUploads', orphanUploads],
  ['orphanBriefs', orphanBriefs],
];

/** `sleep` is injectable so tests do not wait for the send pacing. */
export function makeHandler(deps: Deps, sleep: Sleep = realSleep) {
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (!(await secretMatches(req.headers.get('x-cron-secret'), deps.env('DAILY_CRON_SECRET')))) {
      return json({ error: 'unauthorized' }, 401);
    }
    const run: Run = { started: deps.now().getTime() };
    const steps: Record<string, unknown> = {};
    let ok = true;
    let threw = false;
    for (const [name, step] of STEPS) {
      try {
        const r = await step(deps, sleep, run);
        steps[name] = r;
        if (typeof r.failed === 'number' && r.failed > 0) ok = false;
      } catch (e) {
        ok = false;
        threw = true;
        steps[name] = { error: reason(e) };
        console.error('daily_step_failed', name, reason(e));
      }
    }
    return json({ ok, steps }, threw ? 500 : 200);
  };
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
