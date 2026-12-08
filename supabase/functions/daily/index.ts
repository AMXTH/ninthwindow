import { json } from '../_shared/http.ts';
import { dbFromEnv, type Deps, type StuckOrder } from '../_shared/db.ts';
import { hashToken } from '../_shared/tokens.ts';
import { draftToken, hasTokenSecret, MIN_SECRET } from '../_shared/orderToken.ts';
import { sendEmail } from '../_shared/email.ts';
import { resumeLink } from '../_shared/orders.ts';
import { createStripe } from '../_shared/stripe.ts';
import { stripeReason } from '../_shared/orderAccess.ts';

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
 *              (migration 0010, at most once per order, reason and UTC day): one email to OWNER_EMAIL listing their
 *              numbers. No OWNER_EMAIL, or a failed send, counts as failed (ok:false); the events are written anyway.
 */
const MAX_REMINDERS = 50;
const SEND_GAP_MS = 600;
const RETRY_429_MS = 1500;

type Sleep = (ms: number) => Promise<void>;
const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Constant-time compare of two strings of any length (compares their SHA-256 digests). */
async function secretMatches(given: string | null, expected: string | undefined): Promise<boolean> {
  if (!given || !expected || expected.length < MIN_SECRET) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([given, expected].map(async (s) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))));
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STUCK_LINE: Record<StuckOrder['reason'], string> = {
  fee_paid: 'fee paid, but no hold on the card yet.',
  order_email: 'the order email has not gone out.',
  hold_orphaned: 'a card hold could not be cancelled and may still be on the client\'s card.',
};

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
      if (await deps.db.completeApprove(o.id, detail)) c.approved++;
      else c.unresolved++;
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

async function stuck(deps: Deps) {
  const rows = await deps.db.flagStuckOrders();
  const c = { flagged: rows.length, emailed: 0, failed: 0 };
  if (rows.length === 0) return c;
  const to = deps.env('OWNER_EMAIL');
  if (!to || !EMAIL_RE.test(to)) {
    c.failed++;
    console.warn('owner_alert_failed', 'no_owner_email');
    return c;
  }
  const orders = rows.map((r) => `Order #${r.number}: ${STUCK_LINE[r.reason]}`).join('\n');
  try {
    await sendEmail(to, 'owner_alert', { count: String(new Set(rows.map((r) => r.number)).size), orders },
      { apiKey: deps.env('RESEND_API_KEY') ?? '', from: deps.env('EMAIL_FROM') ?? '' }, deps.fetch);
    c.emailed = 1;
  } catch (e) {
    c.failed++;
    console.warn('owner_alert_failed', reason(e));
  }
  return c;
}

const STEPS: [string, (deps: Deps, sleep: Sleep) => Promise<Record<string, unknown>>][] = [
  ['reminders', reminders],
  ['expire', expire],
  ['holds', async (deps) => ({ flagged: await deps.db.flagExpiringHolds() })],
  ['keepalive', async (deps) => (await deps.db.ping(), { ok: true })],
  ['rateHits', async (deps) => ({ deleted: await deps.db.purgeRateHits() })],
  ['capturing', capturing],
  ['stuck', stuck],
];

/** `sleep` is injectable so tests do not wait for the send pacing. */
export function makeHandler(deps: Deps, sleep: Sleep = realSleep) {
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (!(await secretMatches(req.headers.get('x-cron-secret'), deps.env('DAILY_CRON_SECRET')))) {
      return json({ error: 'unauthorized' }, 401);
    }
    const steps: Record<string, unknown> = {};
    let ok = true;
    let threw = false;
    for (const [name, step] of STEPS) {
      try {
        const r = await step(deps, sleep);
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
