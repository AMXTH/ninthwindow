import { json } from '../_shared/http.ts';
import { type AlertKind, dbFromEnv, type Deps, isHeadStart, type OrderDue } from '../_shared/db.ts';
import { secretMatches } from '../_shared/cron.ts';
import { deliverAlert, raiseAlert, RESOLVED_BY } from '../_shared/alerts.ts';
import { createStripe, StripeError } from '../_shared/stripe.ts';
import { sendEmail } from '../_shared/email.ts';
import { hasTokenSecret, orderToken } from '../_shared/orderToken.ts';
import { orderLink } from '../_shared/orders.ts';
import { draftFailedAlert, kickInBackground, laterItems, oneLine } from '../_shared/briefDraft.ts';
import { MAX_QUOTE_ITEMS, type QuoteBody, sendBrief } from '../_shared/sendBrief.ts';
import { alertTitle, dispatchCleanup, FAILED_TITLE, headStartFailedTitle, startAndDispatch, type StudioKind } from '../_shared/studio.ts';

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
 *               when the client has used all 3 brief changes and only their approval is missing (spec §12).
 *   events      stuck or refund_needed per order event of the last 2 days, event:<event_id>. The daily job writes the
 *               stuck events once a day, so a still-stuck order is told again each day (spec §12): while its stuck alert
 *               for that reason is still open, the same alert is sent again (repeated; no second row on the Floor);
 *               once the owner has tapped Done on it, that order and reason raise nothing more.
 *   secondChance  spec §13: closes brief-only each order whose second-chance window passed (lapsed_second_chances,
 *               which includes a second hold that also ran out). Its hold intent is read first: one the client has
 *               confirmed (requires_capture, or processing / succeeded) is skipped and never closed (Review Focus 5:
 *               the webhook moves it to held); an unconfirmed one is cancelled (cancel-<pi>-brief-only). Then
 *               close_brief_only, the brief_only_closed email, and the order's alerts dismissed (RESOLVED_BY.closed).
 *               The email is claimed like the order emails (email_brief_only_closed) and sent without a button when
 *               there is no link; a failed send releases the claim and a later run (up to 3 days) sends it.
 *               A Stripe or database failure leaves the order for the next hour (failed).
 *   staleBuilds failStaleBuilds(3): a build with no report from the robot after 3 h is failed (no_report; the stage goes
 *               back) and rings build_failed, "Build failed: #<n> <plan> (no report)", build_failed:<buildId>; a sketch's
 *               says "Preview failed: #<n> (no report)" (its stage never moved), a head start (0043) "Full build head
 *               start failed: #<n> (no report)" (its stage never moved either).
 *   autoBuild   each approved order past settings.auto_build_hours with no build yet (autoBuildCandidates): with a build
 *               plan it is started (by 'auto') and dispatched, build_auto:<buildId> "Auto-build started: #<n> <plan>"; a
 *               refused dispatch finishes the build as failed (stage back to approved) and rings build_failed. Without a
 *               plan it rings build_failed "Can't auto-start #<n>: no build plan", no_plan:<orderId> (once, not hourly).
 *               busy (the owner got there first) and wrong_stage count as skipped. Counts { started, failed, noPlan,
 *               skipped }, plus deferred when the budget ran out (those orders are candidates again next hour).
 *   autoRounds  each delivered order whose oldest queued round was sent settings.auto_build_hours ago, with no round in
 *               testing (the owner is checking one: it is not pulled back), no open build, no flagged note without a
 *               ruling, and no failed or stopped round build of those rounds (autoRoundCandidates, 0027): a round build of
 *               its queued rounds is started (by 'auto') and dispatched, as the owner's Start (round_received, build_ready
 *               and build_failed settled), build_auto:<buildId> "Round auto-build started: #<n> <plan>". A refused dispatch
 *               re-queues the rounds and rings build_failed (startAndDispatch); the owner takes it from there.
 *   handovers   handoverCandidates (closing, or the plan ended; no open round or build; no failed or stopped handover): the
 *               handover build is started (by 'auto') and dispatched. Handover ready comes with the robot's report.
 *   handoverSend  handoverSendDue (ready settings.handover_auto_hours ago, not sent, no open build, no failed Send to
 *               client since): the final deliver is started (by 'auto') as Send to client starts it, settling
 *               handover_ready, handover_soon and build_failed, then handover_auto_sent:<orderId> "Handover sent by
 *               itself: #<n> <plan>". Runs before handoverRemind, so a handover sent now gets no reminder.
 *   handoverRemind  handoverRemindDue (one hour before the auto-send): handover_soon:<orderId>, "Handover sends in 1 h:
 *               #<n> <plan>", once per order.
 *   promises    missedPromises (0027), an emergency alert each: promise_missed:<orderId> "Promise missed: #<n> <plan>
 *               (first build)" for a first build past build_due_at, promise_missed:round:<roundId> "... (round <n>)" for a
 *               round past due_at; once each.
 *   cleanups    cleanupsDue: each is claimed (one more try) and ops.yml dispatched with its cleanup_id; it stays running
 *               until the robot reports (studio-report finishes it). A refused dispatch finishes the try as failed. Then
 *               each clean-up out of tries (5; cleanupsGivenUp) rings cleanup_failed:<id>:<created epoch> "Clean-up
 *               failed: <slug> (<reason>, <n> tries)", once per queueing (a slug queued again may ring again). Counts { due, dispatched, skipped, failed, gaveUp, deferred }.
 *   Every step that starts a build counts { started, failed, skipped } (+ deferred past the budget); skipped is a
 *   start_build refusal (busy: the owner got there first, wrong_stage, ...). Started builds are never delivered by the
 *   hourly job except the handover's final deliver.
 *   drafts      staleBriefDrafts (R2): a draft left queued or running over 15 minutes is put back to queued and kicked again
 *               (once; the retry uses BRIEF_RETRY_MODEL); one stale a second time is failed by the call, and rings
 *               draft_failed:<draftId> "Draft failed: write it in the Claude app: #<n>" while the order still waits for its
 *               brief (submitted or brief). Counts { due, kicked, failed }.
 *   aiSpend     the advance AI spend warning (2026-12-18): when settings.ai_monthly_limit_usd is set, ai_spend_month (our
 *               estimate for the current UTC calendar month; Anthropic resets the limit at 00:00 UTC on the 1st) at 75% or
 *               more of it rings ai_spend:75:<YYYY-MM> "AI spend at 75%: $X of $Y this month", at 90% or more
 *               ai_spend:90:<YYYY-MM> the same with 90 (only the higher one when both are crossed at once); each once a month.
 *               Counts as the other alert steps (due 0 when off or under 75%).
 *   retry       the stored alerts that were never delivered (not the ones this run just raised). After 45 s the
 *               rest are counted as `deferred` and wait for the next hour.
 *
 * POST { job: 'brief-auto' } (Plan 4a Task 6b), every 10 minutes by pg_cron (migration 0031, invoke_brief_auto: the same
 * Vault 'hourly_url' and 'cron_secret'), runs only these two steps, in this order, as { ok, steps: { briefAuto, mockupKick } }
 * (the auto-send first, so a brief it just sent gets no mockup):
 *   briefAuto   briefAutoDue (0031): each order still waiting for its first brief whose newest draft is ready, due at the
 *               draft's finish + settings.brief_auto_hours. At due - 1 h it rings brief_auto_soon:1h:<draft> "Brief goes
 *               out in 1 hour: #<n>" (not when the wait is under 1 h), at due - 30 min brief_auto_soon:30m:<draft> "...
 *               in 30 minutes: #<n>", and at due it sends the draft's brief and build plan (sendBrief, auto) with the
 *               Path 2 quote { hours: estimateHours, claudeCents 1500, hostingCents 0 }: a trimmed draft offers the full
 *               version with its "Later, if you want it" bullets, one that fits the recommended version with its
 *               suggestions. brief_auto_sent:<draft> rings "Brief sent by itself: #<n>", or "Sent without the full
 *               version (past our line): #<n>" / "Sent without the offer (quote invalid): #<n>" when the quote was
 *               dropped. The auto-send is only the first brief (expectedVersion 0): an order no longer 'submitted', or one sendBrief refuses (stale, wrong_stage: the owner sent first) is skipped, with no send and no alert; one that
 *               throws is failed, rings stuck brief_auto_failed:<draft> "brief auto-send failed" once, and is tried
 *               again on the next run. A draft that is not ready (failed or running) is never auto-sent. Counts
 *               { due, reminded, sent, skipped, failed } (+ deferred past the budget).
 *   mockupKick  mockupDue (0040): each paid, submitted $39 order whose newest draft is ready with a deck and has no mockup
 *               yet (mockup_status none) gets one mockup run started (by 'auto', startAndDispatch kind 'mockup' with the
 *               draft): it catches a Redraft whose old run was still going, and an order that was busy when its draft
 *               finished (the draft's own start is in brief-draft, as soon as it is ready). A failed mockup is never
 *               started again (only the owner's Try again). A draft whose auto-send is under 25 minutes away is skipped
 *               (the mockup would come too late). busy, limit, wrong_stage and wrong_plan count as skipped; a refused
 *               dispatch is failed (build_failed rings). Bounded by the run budget (deferred past it). Counts
 *               { due, started, skipped } (+ failed, deferred when any).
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
  const fresh = rows.filter((e) => e.repeatOf === null);
  const c = {
    ...await raiseAll(deps, run, fresh.map((e) => ({
      orderId: e.orderId, kind: (REFUND.has(e.kind) ? 'refund_needed' : 'stuck') as AlertKind, dedupeKey: `event:${e.eventId}`,
      order: e.number === null ? null : { number: e.number, plan: e.plan }, extra: e.kind.replace(/_/g, ' '),
    }))),
    repeated: 0,
  };
  c.due = rows.length;
  // The daily repeat of a stuck alert still open on the Floor: the same row is sent again (no second row).
  for (const e of rows.filter((x) => x.repeatOf !== null)) {
    if (overBudget(deps, run)) {
      c.deferred++; // not marked repeated: listed again next hour
      continue;
    }
    try {
      const row = await deps.db.repeatOwnerAlert(e.repeatOf!, e.eventId);
      if (!row) continue; // dismissed or repeated since it was listed
      c.repeated++;
      run.raised.add(row.dedupe_key); // delivery is tried now; if it fails, the retry step tries next hour
      if ((await deliverAlert(deps, row)) === 'failed') c.failed++;
    } catch {
      c.failed++;
      console.warn('alert_failed', 'stuck');
    }
  }
  return c;
}

/** Same 10 s limit as the alerts: a hung Stripe or Resend must not stall the run past pg_net's 60 s. */
const timed = (deps: Deps) => ((u: string, i: RequestInit = {}) => deps.fetch(u, { ...i, signal: AbortSignal.timeout(10_000) })) as typeof fetch;

/** The client has confirmed this hold (or Stripe is finishing it): never cancel it or close its order. */
const CONFIRMED = new Set(['requires_capture', 'processing', 'succeeded']);

async function secondChance(deps: Deps, run: Run) {
  const rows = await deps.db.lapsedSecondChances();
  const c = { due: rows.length, closed: 0, skipped: 0, failed: 0, deferred: 0 };
  const stripe = createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', timed(deps));
  const tried = new Set<string>();
  for (const row of rows) {
    if (overBudget(deps, run)) {
      c.deferred++;
      continue;
    }
    try {
      if (row.holdIntent) {
        const pi = await stripe.retrievePaymentIntent(row.holdIntent);
        if (CONFIRMED.has(pi.status)) {
          c.skipped++;
          continue;
        }
        if (pi.status !== 'canceled') await stripe.cancelPaymentIntent(row.holdIntent, {}, `cancel-${row.holdIntent}-brief-only`);
      }
      if (!(await deps.db.closeBriefOnly(row.id))) {
        // close_brief_only refused: the order is no longer a lapsed chance. Either the owner closed it since it was
        // listed, or (a millisecond race) the client confirmed their card between our retrieve and the cancel and the
        // webhook moved it to held. In the race our cancel released that new authorization: no money moves, the
        // payment_intent.canceled webhook records it, and a later run sees the order as it then is.
        c.skipped++;
        continue;
      }
      c.closed++;
    } catch (e) {
      c.failed++;
      console.warn('second_chance_failed', e instanceof StripeError ? e.message : reason(e));
      continue;
    }
    await deps.db.dismissAlerts(row.id, RESOLVED_BY.closed).catch(() => console.warn('alert_dismiss_failed', 'closed'));
    tried.add(row.id);
    if (!(await closedEmail(deps, row.id))) c.failed++;
  }
  // A close whose email failed on an earlier run is no longer listed above (the order is declined): send it now.
  for (const id of await deps.db.unsentClosedEmails()) {
    if (tried.has(id)) continue;
    if (overBudget(deps, run)) {
      c.deferred++;
      continue;
    }
    if (!(await closedEmail(deps, id))) c.failed++;
  }
  return c;
}

/**
 * The client's brief_only_closed email, at most once per order (the same claim as the webhook's order emails: claim,
 * send, mark sent, release the claim if the send fails, so a later run tries again). The link is their order page (the
 * brief stays readable there); with no link the email goes out without the button. False when the send failed.
 */
async function closedEmail(deps: Deps, orderId: string): Promise<boolean> {
  const kind = 'email_brief_only_closed';
  try {
    const o = await deps.db.getOrder(orderId);
    if (!o?.client_email) return true;
    if (!(await deps.db.claimOrderEmail(orderId, kind))) return true; // sent already, or another run is sending it
    try {
      const secret = deps.env('ORDER_TOKEN_SECRET');
      const link = hasTokenSecret(secret) && o.stripe_session_id ? orderLink(await orderToken(secret, o.stripe_session_id)) : '';
      await sendEmail(o.client_email, 'brief_only_closed', { link, number: String(o.number) },
        { apiKey: deps.env('RESEND_API_KEY') ?? '', from: deps.env('EMAIL_FROM') ?? '' }, timed(deps));
    } catch (e) {
      await deps.db.releaseOrderEmail(orderId, kind).catch(() => {});
      throw e;
    }
    await deps.db.markOrderEmailSent(orderId, kind);
    return true;
  } catch (e) {
    console.warn('brief_only_email_failed', reason(e));
    return false;
  }
}

const STALE_HOURS = 3;

async function staleBuilds(deps: Deps, run: Run) {
  const rows = await deps.db.failStaleBuilds(STALE_HOURS);
  // A sketch's or a mockup's row says so ("Preview failed: #<n>", "Mockup failed: #<n>"); a failed lookup falls back to the build wording.
  // A head start (0043) says "Full build head start failed: #<n> (no report)".
  const found = await Promise.all(rows.map((b) => deps.db.getBuild(b.buildId).catch(() => null)));
  return raiseAll(deps, run, rows.map((b, i) => {
    const k = found[i]?.kind ?? 'build';
    return {
      orderId: b.orderId, kind: 'build_failed' as AlertKind, dedupeKey: `build_failed:${b.buildId}`, order: { number: b.number, plan: b.plan },
      title: k === 'sketch' || k === 'mockup' ? `${alertTitle(k, FAILED_TITLE[k], b)} (no report)`
        : found[i] && isHeadStart(found[i]) ? `${headStartFailedTitle(b.number)} (no report)`
        : `${`Build failed: #${b.number} ${b.plan ?? ''}`.trimEnd()} (no report)`,
    };
  }));
}

async function autoBuild(deps: Deps, run: Run) {
  const rows = await deps.db.autoBuildCandidates();
  const c = { started: 0, failed: 0, noPlan: 0, skipped: 0 };
  let deferred = 0;
  /** An alert's own failure to deliver counts as failed (it stays stored; the retry step tries again). */
  const alert = async (a: Parameters<typeof raiseAlert>[1]) => {
    run.raised.add(a.dedupeKey);
    try {
      if ((await raiseAlert(deps, a)) === 'failed') c.failed++;
    } catch {
      c.failed++;
      console.warn('alert_failed', a.kind);
    }
  };
  for (const row of rows) {
    if (overBudget(deps, run)) {
      deferred++;
      continue;
    }
    const order = { number: row.number, plan: row.plan };
    if (!row.hasPlan) {
      c.noPlan++;
      await alert({
        orderId: row.orderId, kind: 'build_failed', dedupeKey: `no_plan:${row.orderId}`, order,
        title: `Can't auto-start #${row.number}: no build plan`,
      });
      continue;
    }
    try {
      const r = await startAndDispatch(deps, row.orderId, 'build', 'auto', null);
      if (r.outcome === 'busy' || r.outcome === 'wrong_stage' || r.outcome === 'not_found') c.skipped++;
      else if (r.outcome === 'no_plan') c.noPlan++; // the plan was cleared since it was listed
      else if (r.outcome === 'dispatch_failed') {
        c.failed++;
        if (r.alertKey) run.raised.add(r.alertKey);
      } else {
        c.started++;
        await alert({
          orderId: row.orderId, kind: 'build_auto', dedupeKey: `build_auto:${r.buildId}`, order,
          title: `Auto-build started: #${row.number} ${row.plan ?? ''}`.trimEnd(),
        });
      }
    } catch (e) {
      c.failed++;
      console.warn('auto_build_failed', reason(e));
    }
  }
  return deferred > 0 ? { ...c, deferred } : c;
}

/** Raises one alert (marked as tried this run); a failure to deliver counts as failed and the retry step tries again. */
async function raiseOne(deps: Deps, run: Run, c: { failed: number }, a: Parameters<typeof raiseAlert>[1]) {
  run.raised.add(a.dedupeKey);
  try {
    if ((await raiseAlert(deps, a)) === 'failed') c.failed++;
  } catch {
    c.failed++;
    console.warn('alert_failed', a.kind);
  }
}

/** "<head>: #<n> <plan>", the plan left out when there is none. */
const titled = (head: string, o: { number: number; plan: string | null }) => `${head}: #${o.number} ${o.plan ?? ''}`.trimEnd();

/** Dismisses the order's open alerts of these kinds (logged, never thrown). */
const settle = (deps: Deps, orderId: string, kinds: AlertKind[], code: string) => () =>
  deps.db.dismissAlerts(orderId, kinds).then(() => {}, () => console.warn('alert_dismiss_failed', code));

interface StartCounts { started: number; failed: number; skipped: number }

/**
 * Starts and dispatches a build of `kind` by 'auto' for each row, under the run's budget. `before` may skip a row
 * (counted skipped); `onStarted` runs between start_build and the dispatch; `after` runs once dispatched.
 */
async function startEach(
  deps: Deps, run: Run, rows: OrderDue[], kind: StudioKind, code: string,
  opts: {
    before?: (row: OrderDue) => Promise<boolean>;
    onStarted?: (row: OrderDue) => () => Promise<void>;
    after?: (row: OrderDue, buildId: number, c: StartCounts) => Promise<void>;
  } = {},
) {
  const c: StartCounts = { started: 0, failed: 0, skipped: 0 };
  let deferred = 0;
  for (const row of rows) {
    if (overBudget(deps, run)) {
      deferred++; // still due next hour
      continue;
    }
    try {
      if (opts.before && !(await opts.before(row))) {
        c.skipped++;
        continue;
      }
      const r = await startAndDispatch(deps, row.orderId, kind, 'auto', null, opts.onStarted?.(row));
      if (r.outcome === 'dispatched' && r.buildId !== null) {
        c.started++;
        if (opts.after) await opts.after(row, r.buildId, c);
      } else if (r.outcome === 'dispatch_failed') {
        c.failed++; // startAndDispatch put things back and rang build_failed
        if (r.alertKey) run.raised.add(r.alertKey);
      } else c.skipped++; // busy (the owner got there first), wrong_stage, no_rounds, rounds_open, ...
    } catch (e) {
      c.failed++;
      console.warn(code, reason(e));
    }
  }
  return deferred > 0 ? { ...c, deferred } : c;
}

async function autoRounds(deps: Deps, run: Run) {
  return startEach(deps, run, await deps.db.autoRoundCandidates(), 'round', 'auto_rounds_failed', {
    onStarted: (row) => settle(deps, row.orderId, RESOLVED_BY.build_started, 'build_started'),
    after: (row, buildId, c) => raiseOne(deps, run, c, {
      orderId: row.orderId, kind: 'build_auto', dedupeKey: `build_auto:${buildId}`, order: row,
      title: titled('Round auto-build started', row),
    }),
  });
}

async function handovers(deps: Deps, run: Run) {
  return startEach(deps, run, await deps.db.handoverCandidates(), 'handover', 'auto_handover_failed');
}

async function handoverSend(deps: Deps, run: Run) {
  return startEach(deps, run, await deps.db.handoverSendDue(), 'deliver', 'auto_send_failed', {
    // as Send to client: only a ready, unsent handover (a deliver now must be the final one); and, as handover_send_due,
    // not once a final deliver failed since Handover ready (the owner's Send to client may have failed after the list)
    before: async (row) => {
      const o = await deps.db.getOrder(row.orderId);
      if (!o || o.stage !== 'delivered' || !o.handover_ready_at || o.handover_sent_at) return false;
      const ready = new Date(o.handover_ready_at).getTime();
      return !(await deps.db.listBuilds(o.id)).some((b) => b.kind === 'deliver' && b.purpose === 'final' && b.status === 'failed'
        && new Date(b.started_at).getTime() > ready);
    },
    onStarted: (row) => settle(deps, row.orderId, RESOLVED_BY.handover_sent, 'handover_sent'),
    after: (row, _buildId, c) => raiseOne(deps, run, c, {
      orderId: row.orderId, kind: 'handover_auto_sent', dedupeKey: `handover_auto_sent:${row.orderId}`, order: row,
      title: titled('Handover sent by itself', row),
    }),
  });
}

async function handoverRemind(deps: Deps, run: Run) {
  const rows = await deps.db.handoverRemindDue();
  return raiseAll(deps, run, rows.map((o) => ({
    orderId: o.orderId, kind: 'handover_soon' as AlertKind, dedupeKey: `handover_soon:${o.orderId}`, order: o,
    title: titled('Handover sends in 1 h', o),
  })));
}

async function promises(deps: Deps, run: Run) {
  const rows = await deps.db.missedPromises();
  return raiseAll(deps, run, rows.map((p) => ({
    orderId: p.orderId, kind: 'promise_missed' as AlertKind, order: { number: p.number, plan: p.plan },
    dedupeKey: p.roundId === null ? `promise_missed:${p.orderId}` : `promise_missed:round:${p.roundId}`,
    title: `${titled('Promise missed', p)} (${p.roundId === null ? 'first build' : `round ${p.roundNumber}`})`,
  })));
}

async function cleanups(deps: Deps, run: Run) {
  const rows = await deps.db.cleanupsDue();
  const c = { due: rows.length, dispatched: 0, skipped: 0, failed: 0, gaveUp: 0, deferred: 0 };
  for (const row of rows) {
    if (overBudget(deps, run)) {
      c.deferred++;
      continue;
    }
    try {
      if (!(await deps.db.claimCleanup(row.id))) {
        c.skipped++; // claimed by another run since it was listed
        continue;
      }
      // running until the robot reports (studio-report's finish_cleanup)
      if (await dispatchCleanup(deps, row.id)) c.dispatched++;
      else {
        c.failed++;
        await deps.db.finishCleanup(row.id, false);
      }
    } catch (e) {
      c.failed++;
      console.warn('cleanup_step_failed', reason(e));
    }
  }
  for (const g of await deps.db.cleanupsGivenUp()) {
    if (overBudget(deps, run)) {
      c.deferred++;
      continue;
    }
    c.gaveUp++;
    await raiseOne(deps, run, c, {
      // the row's created time is in the key: queue_cleanup resets it when the slug is queued again, which may ring again
      orderId: null, kind: 'cleanup_failed', dedupeKey: `cleanup_failed:${g.id}:${g.createdEpoch}`, order: null,
      title: `Clean-up failed: ${g.slug} (${g.reason}, ${g.attempts} tries)`,
    });
  }
  return c;
}

async function drafts(deps: Deps, run: Run) {
  const rows = await deps.db.staleBriefDrafts();
  const c = { due: rows.length, kicked: 0, failed: 0 };
  for (const d of rows) {
    try {
      if (!d.failed) {
        await kickInBackground(deps, d.id);
        c.kicked++;
        continue;
      }
      c.failed++;
      if (!d.alert) continue; // SQL decided: a brief was sent since the draft, or the order moved on
      const o = await deps.db.getOrder(d.orderId);
      if (o) await raiseOne(deps, run, { failed: 0 }, draftFailedAlert(o, d.id));
    } catch {
      console.warn('draft_step_failed', 'error');
    }
  }
  return c;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The auto-send's quote: Claude use $15, no hosting (the hours are the draft's estimate). */
export const AUTO_CLAUDE_CENTS = 1500;

/** A mockup takes about 10-20 minutes: one whose brief goes out by itself sooner than this is not started (it would
 * come too late for the send, and the robot's minutes would be wasted). */
const MOCKUP_LEAD_MS = 25 * MINUTE;

/** Starts the mockup run for each draft that is due one (mockupDue), under the run's budget. */
async function mockupKick(deps: Deps, run: Run) {
  const rows = await deps.db.mockupDue();
  const c = { due: rows.length, started: 0, skipped: 0, failed: 0 };
  let deferred = 0;
  for (const row of rows) {
    if (overBudget(deps, run)) {
      deferred++; // still due on the next run
      continue;
    }
    if (new Date(row.dueAt).getTime() - deps.now().getTime() < MOCKUP_LEAD_MS) {
      c.skipped++; // the auto-send is under 25 minutes away: the brief goes plain
      continue;
    }
    try {
      const r = await startAndDispatch(deps, row.orderId, 'mockup', 'auto', null, undefined, row.draftId);
      if (r.outcome === 'dispatched') c.started++;
      else if (r.outcome === 'dispatch_failed') {
        c.failed++; // startAndDispatch finished the build as failed and rang build_failed
        if (r.alertKey) run.raised.add(r.alertKey);
      } else c.skipped++; // busy, wrong_stage, wrong_plan, no_draft, limit, not_found
    } catch (e) {
      c.failed++;
      console.warn('mockup_kick_failed', reason(e));
    }
  }
  return deferred > 0 ? { ...c, deferred } : c;
}

async function briefAuto(deps: Deps, run: Run) {
  const rows = await deps.db.briefAutoDue();
  const c = { due: rows.length, reminded: 0, sent: 0, skipped: 0, failed: 0 };
  let deferred = 0;
  /** Rings one alert; true when it was new (not a duplicate). A failure to deliver counts as failed (retry tries again). */
  const ring = async (a: Parameters<typeof raiseAlert>[1]) => {
    run.raised.add(a.dedupeKey);
    try {
      const r = await raiseAlert(deps, a);
      if (r === 'failed') c.failed++;
      return r !== 'duplicate';
    } catch {
      c.failed++;
      console.warn('alert_failed', a.kind);
      return false;
    }
  };
  for (const row of rows) {
    if (overBudget(deps, run)) {
      deferred++; // still due on the next run
      continue;
    }
    const now = deps.now().getTime();
    const due = new Date(row.dueAt).getTime();
    const order = { number: row.number, plan: row.plan };
    // the reminder says whether the mockup is ready, from the draft's mockup_status when the reminder rings
    let mockupWords = 'no mockup yet';
    const soon = (left: '1h' | '30m', words: string) => ring({
      orderId: row.orderId, kind: 'brief_auto_soon', dedupeKey: `brief_auto_soon:${left}:${row.draftId}`, order,
      title: `Brief goes out in ${words}: #${row.number} · ${mockupWords}`,
    });
    if (now < due) {
      try {
        if ((await deps.db.getBriefDraft(row.draftId))?.mockup_status === 'ready') mockupWords = 'mockup ready';
      } catch {
        console.warn('mockup_status_failed', 'error');
      }
      // the latest reminder that applies; the 1-hour one only when the wait is at least 1 hour
      if (now >= due - 30 * MINUTE) {
        if (await soon('30m', '30 minutes')) c.reminded++;
      } else if (due - HOUR >= new Date(row.finishedAt).getTime()) {
        if (await soon('1h', '1 hour')) c.reminded++;
      }
      continue;
    }
    try {
      const [o, d] = await Promise.all([deps.db.getOrder(row.orderId), deps.db.getBriefDraft(row.draftId)]);
      // auto-send is only ever the first brief: an order past 'submitted' (the owner sent first) is skipped, never updated
      if (!o || !d || d.order_id !== o.id || d.status !== 'ready' || !d.brief_md || o.stage !== 'submitted') {
        c.skipped++;
        continue;
      }
      const kind = d.fit === 'fits' ? 'recommended' as const : 'full' as const;
      const quote: QuoteBody | null = d.estimate_hours ? {
        hours: d.estimate_hours, claudeCents: AUTO_CLAUDE_CENTS, hostingCents: 0, kind,
        // at most 10 items, as an owner's quote (owner-brief refuses more)
        items: (kind === 'recommended' ? (d.suggestions ?? []).map(oneLine).filter(Boolean) : laterItems(d.brief_md)).slice(0, MAX_QUOTE_ITEMS),
      } : null;
      const r = await sendBrief(deps, {
        orderId: o.id, expectedVersion: 0, markdown: d.brief_md, draftId: d.id,
        ...(d.build_plan ? { buildPlan: d.build_plan } : {}), quote, auto: true,
      });
      if (!r.ok) {
        c.skipped++; // the owner sent first (stale: version moved past 0; wrong_stage), or the order cannot take a brief now
        continue;
      }
      c.sent++;
      const title = r.dropped === 'past_line'
        ? `Sent without the ${r.kind === 'recommended' ? 'recommended' : 'full'} version (past our line): #${row.number}`
        : r.dropped === 'bad_quote' ? `Sent without the offer (quote invalid): #${row.number}` : `Brief sent by itself: #${row.number}`;
      await ring({ orderId: o.id, kind: 'brief_auto_sent', dedupeKey: `brief_auto_sent:${row.draftId}`, order, title });
    } catch (e) {
      c.failed++;
      console.warn('brief_auto_failed', reason(e));
      await ring({
        orderId: row.orderId, kind: 'stuck', dedupeKey: `brief_auto_failed:${row.draftId}`, order, extra: 'brief auto-send failed',
      });
    }
  }
  return deferred > 0 ? { ...c, deferred } : c;
}

/** The 75% and 90% marks of the owner's monthly AI limit, highest first. */
const SPEND_MARKS = [90, 75] as const;
const dollars = (n: number) => '$' + (Number.isInteger(n) ? String(n) : n.toFixed(2));

async function aiSpend(deps: Deps, run: Run) {
  const { aiMonthlyLimitUsd: limit } = await deps.db.getOwnerSettings();
  if (limit === null || !(limit > 0)) return raiseAll(deps, run, []);
  const spent = await deps.db.aiSpendMonth();
  const mark = SPEND_MARKS.find((m) => spent >= (limit * m) / 100);
  if (!mark) return raiseAll(deps, run, []);
  return raiseAll(deps, run, [{
    orderId: null, kind: 'ai_spend', dedupeKey: `ai_spend:${mark}:${deps.now().toISOString().slice(0, 7)}`, order: null,
    title: `AI spend at ${mark}%: ${dollars(Math.round(spent * 100) / 100)} of ${dollars(limit)} this month`,
  }]);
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
  ['secondChance', secondChance],
  ['staleBuilds', staleBuilds],
  ['autoBuild', autoBuild],
  ['autoRounds', autoRounds],
  ['handovers', handovers],
  ['handoverSend', handoverSend],
  ['handoverRemind', handoverRemind],
  ['promises', promises],
  ['cleanups', cleanups],
  ['drafts', drafts],
  ['aiSpend', aiSpend],
  ['retry', retry],
];

/** The 10-minute job (POST { job: 'brief-auto' }): the brief auto-send, then the mockup kick. */
const BRIEF_AUTO_STEPS: typeof STEPS = [['briefAuto', briefAuto], ['mockupKick', mockupKick]];

/** Which steps a request runs: { job: 'brief-auto' } the brief auto-send and mockup kick, anything else (the hourly cron's {}) the rest. */
async function stepsFor(req: Request): Promise<typeof STEPS> {
  const body = await req.json().catch(() => null) as { job?: unknown } | null;
  return body?.job === 'brief-auto' ? BRIEF_AUTO_STEPS : STEPS;
}

export function makeHandler(deps: Deps) {
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (!(await secretMatches(req.headers.get('x-cron-secret'), deps.env('DAILY_CRON_SECRET')))) {
      return json({ error: 'unauthorized' }, 401);
    }
    const chosen = await stepsFor(req);
    const run: Run = { started: deps.now().getTime(), raised: new Set() };
    const steps: Record<string, unknown> = {};
    let ok = true;
    let threw = false;
    for (const [name, step] of chosen) {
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
