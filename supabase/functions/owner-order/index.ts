import { endpoint, json, readJson } from '../_shared/http.ts';
import { dbFromEnv, type Deps, type OrderRow } from '../_shared/db.ts';
import { requireOwner } from '../_shared/owner.ts';
import { timelineText } from '../_shared/timeline.ts';
import { photoPaths, refLinks } from '../_shared/orderRefs.ts';
import { createStripe, type Stripe, StripeError } from '../_shared/stripe.ts';
import { dispatchCleanup } from '../_shared/studio.ts';
import { alertForOrder } from '../_shared/alerts.ts';
import { sendEmail } from '../_shared/email.ts';
import { hasTokenSecret, orderToken } from '../_shared/orderToken.ts';
import { orderLink, usd } from '../_shared/orders.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STAGES = ['submitted', 'brief', 'approved', 'building', 'testing', 'delivered', 'complete', 'declined'];
const MAX_LIST = 200;
const HOUR = 3_600_000;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function cards(summary: unknown) {
  const list = (summary as { cards?: unknown } | null)?.cards;
  if (!Array.isArray(list)) return [];
  return list.filter(isObj).map((c) => ({
    key: String(c.key ?? ''), title: String(c.title ?? ''), text: String(c.text ?? ''), flagged: c.flagged === true,
    note: typeof c.note === 'string' ? c.note : '',
  }));
}

const dueAt = (o: OrderRow, briefHours: number) =>
  o.created_at ? new Date(new Date(o.created_at).getTime() + briefHours * HOUR).toISOString() : null;

/** The round that matters to the owner now: one to check (testing), else one building, else the oldest queued; null when none is open. */
function openRound<R extends { number: number; status: string }>(rounds: R[]): R | null {
  for (const st of ['testing', 'building', 'queued']) {
    const r = rounds.find((x) => x.status === st);
    if (r) return r;
  }
  return null;
}

/** The typed confirm: the order's number, as a number or as text ("1001", " #1001 "). */
const confirmed = (c: unknown, n: number) =>
  typeof c === 'number' ? c === n : typeof c === 'string' && c.trim().replace(/^#/, '') === String(n);

/**
 * Claims the slug's clean-up and starts the studio's cleanup job. 'dispatched'; 'later' when GitHub refused (the try
 * finishes as failed and the hourly job dispatches it again after an hour) or the row is not claimable now (already
 * running); 'none' without a slug. Never throws.
 */
async function cleanUp(deps: Deps, slug: string | null): Promise<'dispatched' | 'later' | 'none'> {
  if (!slug) return 'none';
  try {
    const c = await deps.db.getCleanupBySlug(slug);
    if (!c || !(await deps.db.claimCleanup(c.id))) return 'later';
    if (await dispatchCleanup(deps, c.id)) return 'dispatched';
    await deps.db.finishCleanup(c.id, false);
  } catch {
    console.warn('cleanup_dispatch_failed', 'error');
  }
  return 'later';
}

/** order_refunded, once (the email_order_refunded claim). Never throws; logs reason codes only. */
async function emailRefunded(deps: Deps, o: OrderRow, refundedCents: number, feeToo: boolean) {
  try {
    if (!o.client_email || !(await deps.db.claimOrderEmail(o.id, 'email_order_refunded'))) return;
    const secret = deps.env('ORDER_TOKEN_SECRET');
    const link = hasTokenSecret(secret) && o.stripe_session_id ? orderLink(await orderToken(secret, o.stripe_session_id)) : '';
    const timed = ((u: string, i: RequestInit = {}) => deps.fetch(u, { ...i, signal: AbortSignal.timeout(10_000) })) as typeof fetch;
    await sendEmail(o.client_email, 'order_refunded', {
      link, number: String(o.number), amount: usd(refundedCents), fee: feeToo || !o.fee_cents ? '' : usd(o.fee_cents),
    }, { apiKey: deps.env('RESEND_API_KEY') ?? '', from: deps.env('EMAIL_FROM') ?? '' }, timed)
      .catch((e) => console.warn('client_email_failed', 'order_refunded', e instanceof Error && /^email_failed_\d+$/.test(e.message) ? e.message : 'error'));
    // kept even when the send failed: nothing retries it, and the claim stops a second email on a repeated tap
    await deps.db.markOrderEmailSent(o.id, 'email_order_refunded').catch(() => console.warn('email_mark_failed', 'order_refunded'));
  } catch {
    console.warn('client_email_failed', 'order_refunded');
  }
}

/** Refund statuses that count as refunded: pending and requires_action may still settle (a later refund.failed is not
 * tracked yet; decisions.md). */
const COUNTED = new Set(['pending', 'succeeded', 'requires_action']);

/** What the intent's refunds already cover, in cents (every refund on it, made by an earlier try or by hand). */
async function refundedSoFar(stripe: Stripe, intent: string): Promise<number> {
  return (await stripe.listRefunds(intent))
    .filter((r) => COUNTED.has(r.status) && Number.isSafeInteger(r.amount))
    .reduce((n, r) => n + (r.amount as number), 0);
}

/**
 * Brings the intent's refunds up to `target` cents: looks first, and refunds only `target - refunded so far` (nothing
 * when that is covered). Without a target it refunds what is left of the intent. charge_already_refunded counts as
 * done; amount_too_large (a refund made meanwhile) looks again before failing. Throws on any other failure.
 */
async function refundUpTo(stripe: Stripe, intent: string, target: number | undefined, key: string): Promise<void> {
  const done = await refundedSoFar(stripe, intent);
  if (target !== undefined && done >= target) return;
  let status: string;
  try {
    status = (await stripe.refund(intent, target !== undefined ? target - done : undefined, key)).status;
  } catch (e) {
    if (e instanceof StripeError && e.code === 'amount_too_large' && target !== undefined && (await refundedSoFar(stripe, intent)) >= target) return;
    throw e;
  }
  if (status === 'failed' || status === 'canceled') throw new Error(`refund_${status}`);
}

/**
 * Cancel and refund (Plan 3 design §7), after the typed confirm: claim_cancel_refund (409 busy, wrong_stage, not_paid;
 * it numbers the try), then for the hold intent (total - fee) and, with feeToo, the fee intent (the fee): the intent's
 * refunds are listed first and only what is still missing is refunded (refundUpTo), with the Idempotency-Key
 * refund:<order id>:<intent id>:<attempt>, fresh per try. A refund made by an earlier try, or by hand in the dashboard,
 * is therefore never made twice, and a Stripe error cached for one try's key does not block the next try.
 * A Stripe failure leaves the order refunding (frozen: no build can start), raises refund_needed:<order> (one per order)
 * and answers 502 refund_failed: the owner taps again, which claims again (refund_retry) and retries. So does a database
 * failure after Stripe refunded (the retry's lookup finds the refunds and makes none). Then complete_cancel_refund
 * (declined + refunded; the slug queued for clean-up), the order_refunded email, the refund_needed:<order> alert (only
 * that one: a duplicate payment's refund_needed stays open) dismissed, and the clean-up dispatched.
 */
async function cancelRefund(deps: Deps, o: OrderRow, feeToo: boolean, origin: string | null): Promise<Response> {
  if (!o.hold_intent || (feeToo && !o.fee_intent)) return json({ error: 'no_intent' }, 409, origin);
  const claim = await deps.db.claimCancelRefund(o.id);
  if (claim.outcome !== 'claimed') return json({ error: claim.outcome }, 409, origin);
  const hold = claim.holdIntent ?? o.hold_intent;
  const fee = claim.feeIntent ?? o.fee_intent;
  // the hold was captured in full: total - fee (the stored hold), or whatever is left of it when the amounts are missing
  const holdCents = o.total_cents != null && o.fee_cents != null ? o.total_cents - o.fee_cents : o.hold_cents ?? undefined;
  const feeCents = o.fee_cents ?? undefined;
  const refunds: [string, number | undefined][] = [[hold, holdCents], ...(feeToo && fee ? [[fee, feeCents] as [string, number | undefined]] : [])];
  const stripe = createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', deps.fetch);
  const needed = async (status: number, error: string) => {
    await alertForOrder(deps, o.id, 'refund_needed');
    return json({ error }, status, origin);
  };
  try {
    for (const [intent, amount] of refunds) {
      await refundUpTo(stripe, intent, amount && amount > 0 ? amount : undefined, `refund:${o.id}:${intent}:${claim.attempt}`);
    }
  } catch (e) {
    console.warn('refund_failed', e instanceof StripeError ? e.message : e instanceof Error && /^refund_\w+$/.test(e.message) ? e.message : 'error');
    return needed(502, 'refund_failed');
  }
  let completed: boolean;
  let now: OrderRow | null = null;
  try {
    completed = await deps.db.completeCancelRefund(o.id, feeToo);
    if (!completed) now = await deps.db.getOrder(o.id);
  } catch {
    // Stripe refunded but the order was not moved on: it stays refunding; the retry's lookup finds the refunds
    console.warn('refund_complete_failed', 'db_error');
    return needed(502, 'refund_failed');
  }
  if (!completed) {
    // a second tap completed it meanwhile, or (never expected: the order is frozen) it moved on: the owner looks
    if (now?.payment_state === 'refunded') return json({ error: 'wrong_stage' }, 409, origin);
    console.warn('refund_complete_refused', now?.stage ?? 'gone');
    return needed(409, 'wrong_stage');
  }
  const refundedCents = refunds.reduce((n, [, c]) => n + (c ?? 0), 0);
  await emailRefunded(deps, o, refundedCents, feeToo);
  await deps.db.dismissAlertByKey(`refund_needed:${o.id}`).catch(() => console.warn('alert_dismiss_failed', 'refund_needed'));
  const cleanup = await cleanUp(deps, o.app_slug ?? null);
  return json({ stage: 'declined', paymentState: 'refunded', refundedCents, feeToo, cleanup }, 200, origin);
}

/**
 * Delete test order (Plan 3 design §7), after the typed confirm: test orders only (409 not_test, checked before anything
 * is removed), never with a build open (409 busy). The order's storage objects (uploads, briefs, note photos, handover
 * zips) go first (502 storage_failed keeps the order, to try again), then delete_test_order (which lowers the paid count
 * and queues the slug's clean-up), then the clean-up is dispatched.
 */
async function deleteTest(deps: Deps, o: OrderRow, origin: string | null): Promise<Response> {
  if (!o.test) return json({ error: 'not_test' }, 409, origin);
  const latest = await deps.db.latestBuild(o.id);
  if (latest && (latest.status === 'starting' || latest.status === 'running')) return json({ error: 'busy' }, 409, origin);
  try {
    await deps.db.removeOrderObjects(o.id);
    if (o.app_slug) await deps.db.removeHandoverZips(o.app_slug);
  } catch {
    console.warn('delete_test_storage_failed', 'storage_error');
    return json({ error: 'storage_failed' }, 502, origin);
  }
  const { outcome, slug } = await deps.db.deleteTestOrder(o.id);
  if (outcome === 'not_found') return json({ error: 'not_found' }, 404, origin);
  if (outcome !== 'deleted') return json({ error: outcome }, 409, origin);
  return json({ deleted: true, cleanup: await cleanUp(deps, slug) }, 200, origin);
}

/**
 * POST (owner only), one of:
 *   { list: true, stage? }     the order list, newest first, at most 200: id, number, firstName, plan, stage,
 *                              paymentState and the next deadline (a brief due while submitted, a hold ending while it
 *                              is held at stage brief; else null). -> { orders }
 *   { orderId, reveal? }       one order in full: the order, summary cards, the client's links, 5-minute signed photo URLs
 *                              (paths under orders/<id>/ only), every brief version with a signed PDF URL, and the
 *                              timeline in plain words (unknown event kinds are hidden).
 *                              The client's email and phone appear under `contact` only when reveal is true, which also
 *                              writes a contact_revealed event; otherwise the key is absent.
 *                              Also the latest build (or null), buildPlan, previewUrl (the last good preview), appSlug, buildDueAt, approvedAt and autoBuildHours.
 *                              order.hasFeeIntent: the brief fee has its own payment (cancel_refund's feeToo needs it).
 *                              In the list, a delivered order with an open round carries round { number, status }, and closing: true once the job is closed.
 *                              The order path (Plan 3a-2): rounds, oldest first, each with its notes (flag reason, the
 *                              owner's ruling, a 5-minute signed photo URL) and the client's raw words; roundsLeft
 *                              (SQL rounds_left); planEndsAt, pausedAt, closingAt; keysActive (paired devices); test;
 *                              handover (null until Handover ready): readyAt, autoSendAt (ready + handover_auto_hours,
 *                              null once sent), sentAt, zipPath and finalUrl (the checked handover build's address), versions (the zip's contents, oldest first:
 *                              { tag, kind: first|round, round: number|null, deliveredAt }).
 *   { orderId, action: 'cancel_refund', confirm, feeToo }   Cancel and refund (approved, or testing before the first
 *                              delivery): confirm is the order number (else 400 confirm); feeToo (boolean) refunds the
 *                              brief fee too. 200 { stage, paymentState, refundedCents, feeToo, cleanup }; 409 busy,
 *                              wrong_stage, not_paid, no_intent; 502 refund_failed (Stripe, or the database after Stripe
 *                              refunded: the order stays refunding and refund_needed rings; tap again to retry). See cancelRefund.
 *   { orderId, action: 'delete_test', confirm }   Delete test order: 200 { deleted: true, cleanup }; 409 not_test, busy;
 *                              502 storage_failed. See deleteTest. cleanup: 'dispatched', 'later' (the hourly job) or 'none'.
 * 400 bad_request, 404 not_found. Logs nothing about the order (reason codes only).
 */
export function makeHandler(deps: Deps) {
  return endpoint('owner-order', async (req, origin) => {
    const owner = await requireOwner(deps, req, origin);
    if (owner instanceof Response) return owner;

    const bad = () => json({ error: 'bad_request' }, 400, origin);
    const b = await readJson(req);
    if (!b) return bad();
    const settings = await deps.db.getOwnerSettings();

    if (b.list !== undefined) {
      if (b.list !== true || b.orderId !== undefined || b.reveal !== undefined) return bad();
      if (b.stage !== undefined && (typeof b.stage !== 'string' || !STAGES.includes(b.stage))) return bad();
      const rows = await deps.db.listOrders({ stage: b.stage as string | undefined, limit: MAX_LIST });
      // a delivered order's open round, for its row's badge
      const open = new Map<string, { number: number; status: string }>();
      await Promise.all(rows.filter((o) => o.stage === 'delivered').map(async (o) => {
        const r = openRound(await deps.db.listRounds(o.id));
        if (r) open.set(o.id, { number: r.number, status: r.status });
      }));
      return json({
        orders: rows.map((o) => ({
          id: o.id, number: o.number, firstName: o.first_name ?? '', plan: o.plan, stage: o.stage, paymentState: o.payment_state,
          nextDeadline: o.stage === 'submitted' && o.payment_state ? { kind: 'brief_due', at: dueAt(o, settings.briefHours) }
            : o.stage === 'brief' && o.payment_state === 'held' && o.hold_expires_at ? { kind: 'hold_ends', at: o.hold_expires_at }
            : null,
          ...(open.has(o.id) ? { round: open.get(o.id) } : {}),
          ...(o.closing_at ? { closing: true } : {}), // the job is closed: the row says what the handover waits for
        })),
      }, 200, origin);
    }

    if (typeof b.orderId !== 'string' || !UUID.test(b.orderId)) return bad();
    if (b.action !== undefined) {
      if (b.reveal !== undefined || (b.action !== 'cancel_refund' && b.action !== 'delete_test')) return bad();
      if (b.action === 'cancel_refund' && typeof b.feeToo !== 'boolean') return bad();
      const o = await deps.db.getOrder(b.orderId);
      if (!o) return json({ error: 'not_found' }, 404, origin);
      if (!confirmed(b.confirm, o.number)) return json({ error: 'confirm' }, 400, origin);
      return b.action === 'cancel_refund' ? cancelRefund(deps, o, b.feeToo as boolean, origin) : deleteTest(deps, o, origin);
    }
    if (b.reveal !== undefined && typeof b.reveal !== 'boolean') return bad();
    const o = await deps.db.getOrder(b.orderId);
    if (!o) return json({ error: 'not_found' }, 404, origin);
    if (b.reveal === true) await deps.db.addOrderEvent(o.id, 'contact_revealed', {});

    const [photos, briefRows, events, build, autoBuildHours, roundRows, roundsLeft, keysActive, builds] = await Promise.all([
      Promise.all(photoPaths(o).map((p) => deps.db.createUploadUrl(p).then((url) => ({ url }), () => null))),
      deps.db.listBriefs(o.id),
      deps.db.listOrderEvents(o.id),
      deps.db.latestBuild(o.id),
      deps.db.getAutoBuildHours(),
      deps.db.listRounds(o.id),
      deps.db.roundsLeft(o.id),
      deps.db.activeNotesKeys(o.id),
      o.handover_ready_at ? deps.db.listBuilds(o.id) : Promise.resolve([]),
    ]);
    const rounds = await Promise.all(roundRows.map(async (r) => ({
      id: r.id, number: r.number, status: r.status, sentAt: r.sent_at, dueAt: r.due_at, deliveredAt: r.delivered_at, rawWords: r.raw_words,
      notes: await Promise.all((await deps.db.listNotes(r.id)).map(async (n) => ({
        id: n.id, text: n.text, kind: n.kind, tag: n.tag, flagged: n.flagged, reason: n.flag_reason, ruling: n.ruling, rulingReason: n.ruling_reason,
        // only the order's own folder (as client-notes stores them); a signing failure hides the photo, not the note
        photoUrl: n.photo_path && n.photo_path.startsWith(`${o.id}/`) ? await deps.db.createNotePhotoUrl(n.photo_path).catch(() => null) : null,
      }))),
    })));
    const handoverBuild = builds.filter((x) => x.kind === 'handover' && x.status === 'ok').at(-1);
    // What the zip holds, oldest first: the first build's version and each delivered round's last ok round build (as studio-order's handover answer picks them)
    const versions = () => {
      const cut = builds.filter((x) => x.kind === 'handover' && x.status === 'ok').at(-1)?.id ?? Infinity;
      const ok = builds.filter((x) => x.status === 'ok' && x.id < cut).sort((a, b) => a.id - b.id);
      const out: { tag: string; kind: 'first' | 'round'; round: number | null; deliveredAt: string | null }[] = [];
      const seen = new Set<number>();
      const first = ok.filter((x) => x.kind === 'build').at(-1);
      if (first && o.app_slug) { seen.add(first.id); out.push({ tag: `${o.app_slug}-b${first.id}`, kind: 'first', round: null, deliveredAt: o.delivered_at ?? null }); }
      for (const r of roundRows.filter((x) => x.status === 'delivered').sort((a, b) => a.number - b.number)) {
        const b = ok.filter((x) => x.kind === 'round' && x.round_ids.map(Number).includes(r.id)).at(-1);
        if (!b || seen.has(b.id) || !o.app_slug) continue;
        seen.add(b.id);
        out.push({ tag: `${o.app_slug}-b${b.id}`, kind: 'round', round: r.number, deliveredAt: r.delivered_at });
      }
      return out;
    };
    const handover = o.handover_ready_at
      ? {
        readyAt: o.handover_ready_at,
        autoSendAt: o.handover_sent_at ? null : new Date(new Date(o.handover_ready_at).getTime() + settings.handoverAutoHours * HOUR).toISOString(),
        sentAt: o.handover_sent_at ?? null,
        zipPath: o.handover_zip_path ?? null,
        finalUrl: handoverBuild?.preview_url ?? null,
        versions: versions(),
      }
      : null;
    const briefs = await Promise.all(briefRows.map(async (r) => ({
      version: r.version, markdown: r.markdown, pdfUrl: await deps.db.createBriefUrl(r.pdf_path).catch(() => null),
      counted: r.counted, createdAt: r.created_at,
    })));
    const timeline = events.flatMap((e) => {
      const text = timelineText(e.kind, e.detail);
      return text === null ? [] : [{ kind: e.kind, at: e.at, text }];
    });

    const body: Record<string, unknown> = {
      order: {
        id: o.id, number: o.number, firstName: o.first_name ?? '', plan: o.plan, stage: o.stage, paymentState: o.payment_state,
        feeCents: o.fee_cents, holdCents: o.hold_cents, holdExpiresAt: o.hold_expires_at, createdAt: o.created_at ?? null,
        dueAt: dueAt(o, settings.briefHours), briefVersion: o.brief_version ?? 0, briefChanges: o.brief_changes ?? 0,
        secondChanceUntil: o.second_chance_until ?? null, // spec §13: the end of the window to confirm the card again
        hasFeeIntent: !!o.fee_intent, // the Floor offers "Refund the brief fee too" only when there is a fee payment to refund
      },
      summary: cards(o.summary),
      refLinks: refLinks(o.answers),
      photos: photos.filter((p) => p !== null),
      briefs,
      timeline,
      // The build robot (spec: build): the latest build, the plan it follows, the app's studio name and the 48 h promise.
      build: build && {
        id: build.id, status: build.status, kind: build.kind, startedBy: build.started_by, previewUrl: build.preview_url,
        startedAt: build.started_at, finishedAt: build.finished_at, summary: build.summary,
      },
      buildPlan: o.build_plan ?? null,
      previewUrl: o.preview_url ?? null, // the last good preview (kept when a later build fails or is stopped)
      appSlug: o.app_slug ?? null,
      buildDueAt: o.build_due_at ?? null,
      approvedAt: o.approved_at ?? null,
      autoBuildHours,
      // the order path (Plan 3a-2)
      rounds,
      roundsLeft,
      planEndsAt: o.plan_ends_at ?? null,
      pausedAt: o.paused_at ?? null,
      closingAt: o.closing_at ?? null,
      keysActive,
      test: o.test === true,
      handover,
    };
    if (b.reveal === true) body.contact = { email: o.client_email, phone: o.phone ?? null };
    return json(body, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
