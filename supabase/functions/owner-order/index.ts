import { SAMPLE_IDEAS, testDraft } from '../_shared/testDraft.ts';
import { splitShots } from '../_shared/mockup.ts';
import { endpoint, json, readJson } from '../_shared/http.ts';
import { type BriefDraftRow, dbFromEnv, type Deps, isHeadStart, type OrderRow } from '../_shared/db.ts';
import { fullScope, halfwayPrefill } from '../_shared/headStart.ts';
import { requireOwner } from '../_shared/owner.ts';
import { timelineText } from '../_shared/timeline.ts';
import { photoPaths, refLinks } from '../_shared/orderRefs.ts';
import { createStripe, type Stripe, StripeError } from '../_shared/stripe.ts';
import { alertForOrder } from '../_shared/alerts.ts';
import { sendEmail } from '../_shared/email.ts';
import { hasTokenSecret, orderToken } from '../_shared/orderToken.ts';
import { orderLink, readPrices, usd } from '../_shared/orders.ts';
import { kickInBackground } from '../_shared/briefDraft.ts';
import { dispatchCleanup, startAndDispatch } from '../_shared/studio.ts';
import { clientLink, halfDue, payUrlOrNull, readLines, readLink } from '../_shared/path2Pay.ts';
import { quoteLines } from '../_shared/quote.ts';
import { buildToCheck, phoneChecked, phoneCheckView, phoneItems } from '../_shared/phoneCheck.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STAGES = ['submitted', 'brief', 'approved', 'full_build', 'building', 'testing', 'delivered', 'complete', 'declined'];
const MAX_LIST = 200;
const HOUR = 3_600_000;
/** The drafts shown with an order (at most 5 are ever made) and a Redraft note's limit (brief_drafts.owner_note). */
const MAX_DRAFTS = 5;
const MAX_NOTE = 500;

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
  // read before the claim: a failure here leaves the order as it was
  const p = feeToo ? await previewPart(deps, o) : { now: 0, before: 0 };
  const claim = await deps.db.claimCancelRefund(o.id);
  if (claim.outcome !== 'claimed') return json({ error: claim.outcome }, 409, origin);
  const hold = claim.holdIntent ?? o.hold_intent;
  const fee = claim.feeIntent ?? o.fee_intent;
  // the hold was captured in full: total - fee (the stored hold), or whatever is left of it when the amounts are missing
  const holdCents = o.total_cents != null && o.fee_cents != null ? o.total_cents - o.fee_cents : o.hold_cents ?? undefined;
  const feeCents = o.fee_cents ?? undefined;
  // the fee intent also took the $20 preview: its target covers what is refunded now and what was refunded by hand (Done)
  const feeTarget = feeCents === undefined ? undefined : feeCents + p.now + p.before;
  const refunds: [string, number | undefined][] = [[hold, holdCents], ...(feeToo && fee ? [[fee, feeTarget] as [string, number | undefined]] : [])];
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
  const refundedCents = refunds.reduce((n, [, c]) => n + (c ?? 0), 0) - p.before;
  await emailRefunded(deps, o, refundedCents, feeToo);
  await deps.db.dismissAlertByKey(`refund_needed:${o.id}`).catch(() => console.warn('alert_dismiss_failed', 'refund_needed'));
  if (p.now > 0 && o.preview_refund === 'owed') {
    // the owed $20 went back with the fee: recorded, and its "Refund the $20 in Stripe" row closed
    try {
      await deps.db.setPreviewRefund(o.id, 'refunded');
      await deps.db.dismissAlertByKey(`preview_refund:${o.id}`);
    } catch {
      console.warn('preview_refund_record_failed', 'db_error');
    }
  }
  const cleanup = await cleanUp(deps, o.app_slug ?? null);
  return json({ stage: 'declined', paymentState: 'refunded', refundedCents, feeToo, cleanup }, 200, origin);
}

/** The Clickable preview price this order paid with its fee, in cents: order_created's preview_cents, else (an event that
 * lacks it) the current settings price for the order's tier, else 0. */
async function previewPaid(deps: Deps, o: OrderRow): Promise<number> {
  const created = (await deps.db.listOrderEvents(o.id)).find((e) => e.kind === 'order_created');
  const c = created?.detail?.preview_cents;
  if (typeof c === 'number' && Number.isSafeInteger(c) && c >= 0) return c;
  const pricing = await deps.db.getPricing();
  const prices = readPrices(pricing.prices, pricing.foundingLimit);
  return prices && (o.tier === 'founding' || o.tier === 'standard') ? prices[o.tier].preview : 0;
}

/**
 * The preview's share of a fee-too refund (plan 3a-3 §5): `now`, refunded by this Cancel and refund (no sketch was sent
 * and it is not refunded yet); `before`, refunded already by hand (the owner's Done). A sketch counts as sent once a
 * brief went out while it was there and no refund was owed (set_preview_refund's rule): then the $20 is kept.
 */
async function previewPart(deps: Deps, o: OrderRow): Promise<{ now: number; before: number }> {
  if (!o.add_preview) return { now: 0, before: 0 };
  if (o.preview_refund === 'refunded') return { now: 0, before: await previewPaid(deps, o) };
  const sent = !!o.sketch_url && (o.brief_version ?? 0) > 0 && o.preview_refund !== 'owed';
  return sent ? { now: 0, before: 0 } : { now: await previewPaid(deps, o), before: 0 };
}

/**
 * Redraft (plan 3a-3 §1): the note, trimmed, must be 1 to 500 characters (400 note, so it never reaches the column's
 * check). queue_brief_draft, then brief-draft is kicked without waiting. 200 { draftId }; 409 busy, limit, wrong_stage;
 * 404 not_found.
 */
async function redraft(deps: Deps, orderId: string, raw: unknown, origin: string | null): Promise<Response> {
  const note = typeof raw === 'string' ? raw.trim() : '';
  const len = [...note].length;
  if (len < 1 || len > MAX_NOTE) return json({ error: 'note' }, 400, origin);
  const q = await deps.db.queueBriefDraft(orderId, note);
  if (q.outcome === 'not_found') return json({ error: 'not_found' }, 404, origin);
  if (q.outcome !== 'queued' || q.draftId === null) return json({ error: q.outcome }, 409, origin);
  await kickInBackground(deps, q.draftId);
  return json({ draftId: q.draftId }, 200, origin);
}

/**
 * Try the mockup again (plan 2026-12-16-brief-mockups, M6): a mockup run for the order's newest draft (start_build
 * 'mockup' checks it is ready with a deck at stage submitted, on a $39 order, and at most 8 per order). The stage never
 * moves. 200 { buildId, draftId }; 404 not_found; 409 no_draft (no draft at all, or the newest is not ready with a deck),
 * busy (a build or mockup is open), limit, wrong_stage, wrong_plan (not a $39 order: mockups are only for plan basic); 502 dispatch_failed (GitHub refused: the run is failed and
 * Mockup failed rings, as for the automatic start).
 */
async function retryMockup(deps: Deps, orderId: string, origin: string | null): Promise<Response> {
  const o = await deps.db.getOrder(orderId);
  if (!o) return json({ error: 'not_found' }, 404, origin);
  const newest = (await deps.db.latestBriefDrafts(o.id, 1))[0];
  if (!newest) return json({ error: 'no_draft' }, 409, origin);
  const { outcome, buildId } = await startAndDispatch(deps, o.id, 'mockup', 'owner', null, undefined, newest.id);
  if (outcome === 'not_found') return json({ error: 'not_found' }, 404, origin);
  if (outcome === 'dispatch_failed') return json({ error: 'dispatch_failed' }, 502, origin);
  if (outcome !== 'dispatched' || buildId === null) return json({ error: outcome }, 409, origin);
  return json({ buildId, draftId: newest.id }, 200, origin);
}

/**
 * A draft's mockup for the Floor: null until one was started; then its status and, once ready, 10-minute signed URLs
 * for the shots and the robot's designed PDF (pages 1-5), with the deck's screen names (the shots' alt text). A shot
 * that cannot be signed is left out; a PDF that cannot be signed is null.
 */
async function draftMockup(deps: Deps, d: BriefDraftRow) {
  if (!d.mockup_status || d.mockup_status === 'none') return null;
  const ready = d.mockup_status === 'ready';
  const sign = (p: string) => deps.db.signMockupUrl(p).catch(() => null);
  const { own, full } = splitShots(d.mockup_shots ?? []);
  const signAll = async (ps: string[]) => ready ? (await Promise.all(ps.map(sign))).filter((u): u is string => u !== null) : [];
  const [shots, fullShots] = await Promise.all([signAll(own), signAll(full)]);
  const pdfUrl = ready && d.mockup_pdf_path ? await sign(d.mockup_pdf_path) : null;
  const screens = Array.isArray(d.deck?.screens) ? d.deck.screens.filter((x) => typeof x === 'string') : [];
  // the quoted bigger version's 2 pictures (owner 2026-12-17), with their screen names and what that version adds
  const fullScreens = Array.isArray(d.deck?.full?.screens) ? d.deck.full.screens.filter((x) => typeof x === 'string') : [];
  return { status: d.mockup_status, shots, pdfUrl, screens, fullShots, fullScreens };
}

/** Use as example (plan 3a-3 §4) on one brief version: 200 { briefVersion, example }; 404 not_found; 409 pdf_only. */
async function example(deps: Deps, orderId: string, version: number, on: boolean, origin: string | null): Promise<Response> {
  const row = (await deps.db.listBriefs(orderId)).find((r) => r.version === version);
  if (!row) return json({ error: 'not_found' }, 404, origin);
  if (row.markdown === null) return json({ error: 'pdf_only' }, 409, origin);
  if (!(await deps.db.setBriefExample(row.id, on))) return json({ error: 'not_found' }, 404, origin);
  return json({ briefVersion: version, example: on }, 200, origin);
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

/** A Path 2 email to the client (path2_started, path2_halfway, path2_delivered). Never throws; logs reason codes only. True when sent. */
async function emailPath2(deps: Deps, o: OrderRow, template: 'path2_started' | 'path2_halfway' | 'path2_delivered', vars: Record<string, string>): Promise<boolean> {
  if (!o.client_email) return false;
  try {
    const timed = ((u: string, i: RequestInit = {}) => deps.fetch(u, { ...i, signal: AbortSignal.timeout(10_000) })) as typeof fetch;
    await sendEmail(o.client_email, template, { number: String(o.number), ...vars },
      { apiKey: deps.env('RESEND_API_KEY') ?? '', from: deps.env('EMAIL_FROM') ?? '' }, timed);
    return true;
  } catch (e) {
    console.warn('client_email_failed', template, e instanceof Error && /^email_failed_\d+$/.test(e.message) ? e.message : 'error');
    return false;
  }
}

/**
 * Plan 4a Path 2, the owner's actions on the order's job (SQL 0034 and 0038, row locks):
 *   path2_start   a queued job -> awaiting_first while a slot is free (409 full when every slot is taken): the first
 *                 half's Checkout page is made and the client gets "Your full build is starting" with it and the half's
 *                 amount (the order page when the page cannot be made just now: its Pay button makes one). A repeat
 *                 (already awaiting_first) answers 200 and emails nothing.
 *   path2_halfway the halfway check on a job in progress -> awaiting_second (halfway, below): the second half's page
 *                 (total - half) and "Your halfway check is ready". A repeat answers 200 and emails nothing.
 *   path2_deliver the finished app on a finishing job -> complete (deliver, below).
 *   path2_cancel  offered, queued or awaiting_first -> cancelled (stage full_build -> declined; an offer not chosen yet
 *                 leaves the stage). An open first-half page is expired so it cannot be paid (a payment that lands
 *                 anyway rings refund_needed in the webhook). The client is not emailed: the owner tells them.
 * 200 { state, emailed? }; 409 full, wrong_state, no_job.
 */
async function path2Action(deps: Deps, o: OrderRow, action: string, origin: string | null): Promise<Response> {
  if (action === 'path2_cancel') {
    const out = await deps.db.path2Cancel(o.id);
    if (out === 'wrong_state' || out === 'no_job') return json({ error: out }, 409, origin);
    if (out === 'cancelled') {
      // Read after the cancel (a cancelled job takes no new session), so a session order-full made meanwhile is still expired.
      const after = await deps.db.path2Job(o.id);
      const stripe = createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', deps.fetch);
      for (const sid of new Set([after?.firstSession, after?.secondSession])) {
        if (sid) await stripe.expireCheckoutSession(sid).catch(() => console.warn('path2_expire_failed'));
      }
    }
    return json({ state: 'cancelled' }, 200, origin);
  }
  const out = await deps.db.path2Start(o.id);
  if (out === 'full' || out === 'wrong_state' || out === 'no_job') return json({ error: out }, 409, origin);
  if (out === 'already') return json({ state: 'awaiting_first', emailed: false }, 200, origin);
  const job = await deps.db.path2Job(o.id);
  if (!job) throw new Error('no_job');
  const link = await clientLink(deps, o);
  const pay = await payUrlOrNull(deps, o, job, 'first', link);
  const emailed = await emailPath2(deps, o, 'path2_started', { link, pay: pay ?? '', amount: usd(halfDue(job, 'first')) });
  return json({ state: 'awaiting_first', emailed }, 200, origin);
}

/**
 * Whether the owner still has to go through the phone check (0049) of the robot build they are about to send: the one
 * behind `url`, else the newest that finished ok. False when the robot never built this order's full version, and once the
 * job has moved past the send (a repeat keeps its own answer).
 */
async function phoneCheckOpen(deps: Deps, o: OrderRow, url: string): Promise<boolean> {
  const state = (await deps.db.path2Job(o.id))?.state;
  if (state !== 'in_progress' && state !== 'finishing') return false;
  const b = buildToCheck(await deps.db.listBuilds(o.id), isHeadStart, url);
  return b !== null && !phoneChecked(b);
}

/**
 * The owner's phone check (0049): { buildId, ticks } keeps which items are ticked on one of this order's builds. Every tick
 * must be an item of that build's checklist. 200 { ticks, done }; 400 bad_request, 404 not_found.
 */
async function phoneCheck(deps: Deps, o: OrderRow, b: Record<string, unknown>, origin: string | null): Promise<Response> {
  const bad = () => json({ error: 'bad_request' }, 400, origin);
  if (!Number.isSafeInteger(b.buildId) || !Array.isArray(b.ticks) || b.ticks.length > 60) return bad();
  const build = (await deps.db.listBuilds(o.id)).find((x) => x.id === b.buildId && (x.kind === 'build' || x.kind === 'round') && x.status === 'ok');
  if (!build) return json({ error: 'not_found' }, 404, origin);
  const ids = new Set(phoneItems(build).map((i) => i.id));
  if (!b.ticks.every((t) => typeof t === 'string' && ids.has(t))) return bad();
  const ticks = [...new Set(b.ticks as string[])];
  await deps.db.setPhoneCheck(build.id, ticks);
  return json({ ticks, done: ticks.length === ids.size }, 200, origin);
}

/**
 * The halfway check (0038): previewUrl (a working preview of the partial build: https, at most 500 characters), done and
 * left (what is built and what is left: plain text, one item a line, 1 to 10 lines of at most 160 characters; blank
 * lines are dropped). 400 preview_url, done or left when one is not that. path2_halfway stores it and moves the job to
 * awaiting_second; the second half's Checkout page is made and the client is emailed "Your halfway check is ready": the
 * preview, the two lists, "To finish, pay the second half ($X). Or stop here and keep the halfway build.", the pay link
 * and the order page, but only when the job is still awaiting_second once the page is made (a client who stopped
 * meanwhile is not asked to pay: 200 { state: 'stopped', emailed: false }). A repeat (already awaiting_second) answers
 * 200, changes nothing and emails nothing.
 */
async function halfway(deps: Deps, o: OrderRow, b: Record<string, unknown>, origin: string | null): Promise<Response> {
  const previewUrl = readLink(b.previewUrl);
  if (!previewUrl) return json({ error: 'preview_url' }, 400, origin);
  const done = readLines(b.done);
  if (!done) return json({ error: 'done' }, 400, origin);
  const left = readLines(b.left);
  if (!left) return json({ error: 'left' }, 400, origin);
  if (await phoneCheckOpen(deps, o, previewUrl)) return json({ error: 'phone_check' }, 409, origin);
  const out = await deps.db.path2Halfway(o.id, { previewUrl, done, left });
  if (out === 'bad_input') return json({ error: 'bad_request' }, 400, origin);
  if (out === 'wrong_state' || out === 'no_job') return json({ error: out }, 409, origin);
  if (out === 'already') return json({ state: 'awaiting_second', emailed: false }, 200, origin);
  const job = await deps.db.path2Job(o.id);
  if (!job) throw new Error('no_job');
  const link = await clientLink(deps, o);
  const pay = await payUrlOrNull(deps, o, job, 'second', link);
  // the client may have stopped while the page was made: then no "halfway check is ready" email (it would ask them to pay)
  const now = await deps.db.path2Job(o.id);
  if (now?.state !== 'awaiting_second') return json({ state: now?.state ?? 'no_job', emailed: false }, 200, origin);
  const emailed = await emailPath2(deps, o, 'path2_halfway', {
    link, pay: pay ?? '', amount: usd(halfDue(job, 'second')), preview: previewUrl, done: done.join('\n'), left: left.join('\n'),
  });
  return json({ state: 'awaiting_second', emailed }, 200, origin);
}

/**
 * Deliver the finished app (0038): appUrl (https, at most 500 characters; else 400 app_url). path2_deliver moves a
 * finishing job (the second half paid) to complete and the order to stage complete, and the client is emailed "Your app
 * is finished" with the link. A repeat (already complete) answers 200 and emails nothing.
 */
async function deliver(deps: Deps, o: OrderRow, b: Record<string, unknown>, origin: string | null): Promise<Response> {
  const appUrl = readLink(b.appUrl);
  if (!appUrl) return json({ error: 'app_url' }, 400, origin);
  if (await phoneCheckOpen(deps, o, appUrl)) return json({ error: 'phone_check' }, 409, origin);
  const out = await deps.db.path2Deliver(o.id, appUrl);
  if (out === 'bad_input') return json({ error: 'app_url' }, 400, origin);
  if (out === 'wrong_state' || out === 'no_job') return json({ error: out }, 409, origin);
  if (out === 'already') return json({ state: 'complete', emailed: false }, 200, origin);
  const emailed = await emailPath2(deps, o, 'path2_delivered', { link: await clientLink(deps, o), app: appUrl });
  return json({ state: 'complete', emailed }, 200, origin);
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
 *                              Also the latest non-sketch build (or null), buildPlan, previewUrl (the last good preview), appSlug, buildDueAt, approvedAt and autoBuildHours.
 *                              order.hasFeeIntent: the brief fee has its own payment (cancel_refund's feeToo needs it).
 *                              In the list, a delivered order with an open round carries round { number, status }, and closing: true once the job is closed.
 *                              The order path (Plan 3a-2): rounds, oldest first, each with its notes (flag reason, the
 *                              owner's ruling, a 5-minute signed photo URL) and the client's raw words; roundsLeft
 *                              (SQL rounds_left); planEndsAt, pausedAt, closingAt; keysActive (paired devices); test;
 *                              Plan 3a-3: drafts (the latest 5, newest first: id, n, status, fit, fitNote, title, brief,
 *                              buildPlan, ownerNote, createdAt; Plan 4a: estimateHours and suggestions, null on older
 *                              drafts; brief mockups: mockup { status, shots, pdfUrl, screens } or null, see draftMockup), addPreview, sketchUrl (the latest ok sketch), sketches
 *                              (newest first: id, status, createdAt), previewRefund (null, owed, refunded), and on each
 *                              brief draftId and example. With feeToo, cancel_refund also refunds the $20 preview when no
 *                              sketch was sent and it was not refunded by hand (see previewPart).
 *                              handover (null until Handover ready): readyAt, autoSendAt (ready + handover_auto_hours,
 *                              null once sent), sentAt, zipPath and finalUrl (the checked handover build's address), versions (the zip's contents, oldest first:
 *                              { tag, kind: first|round, round: number|null, deliveredAt }).
 *   { orderId, action: 'cancel_refund', confirm, feeToo }   Cancel and refund (approved, or testing before the first
 *                              delivery): confirm is the order number (else 400 confirm); feeToo (boolean) refunds the
 *                              brief fee too. 200 { stage, paymentState, refundedCents, feeToo, cleanup }; 409 busy,
 *                              wrong_stage, not_paid, no_intent; 502 refund_failed (Stripe, or the database after Stripe
 *                              refunded: the order stays refunding and refund_needed rings; tap again to retry). See cancelRefund.
 *   { orderId, action: 'redraft', note }   Redraft (plan 3a-3): 200 { draftId } (brief-draft kicked); 400 note (blank or
 *                              over 500 characters once trimmed); 409 busy, limit, wrong_stage. See redraft.
 *   { orderId, action: 'mockup' }   Try the mockup again for the newest draft: 200 { buildId, draftId }; 404 not_found;
 *                              409 no_draft, busy, limit, wrong_stage, wrong_plan; 502 dispatch_failed. See retryMockup.
 *   { orderId, action: 'example', briefVersion, on }   Use as example on a sent brief: 200 { briefVersion, example };
 *                              404 not_found; 409 pdf_only.
 *   { orderId, action: 'reuse' }   Reuse these answers (test orders only): a fresh questionnaire draft with the order's answers
 *                              and summary; 200 { link, expiresAt } (the client site's resume link); 409 not_test.
 *   { sample: 'plants' | 'chores' | 'workout' }   A test idea (SAMPLE_IDEAS): the same, with ready-made answers.
 *   { orderId, action: 'delete_test', confirm }   Delete test order: 200 { deleted: true, cleanup }; 409 not_test, busy;
 *                              502 storage_failed. See deleteTest. cleanup: 'dispatched', 'later' (the hourly job) or 'none'.
 *   { orderId, action: 'path2_start' | 'path2_cancel' }   Plan 4a: the full build's job (path2Action).
 *   { orderId, action: 'path2_halfway', previewUrl, done, left }   The halfway check (0038; see halfway): 400 preview_url,
 *                              done, left.
 *   { orderId, action: 'path2_deliver', appUrl }   The finished app (0038; see deliver): 400 app_url.
 *                              Both answer 409 phone_check until the phone check of the build is done (0049).
 *   { orderId, action: 'phone_check', buildId, ticks }   Keeps the owner's ticks (0049; see phoneCheck).
 * With an order, Plan 4a also answers path2 (the order's job: state, kind, items, hours, claudeCents, hostingCents,
 * totalCents, halfCents, lines, eta, firstPaidAt, secondPaidAt, halfway { previewUrl, done, left, at } or null, appUrl,
 * deliveredAt, stoppedAt, stoppedFrom (where the client stopped: in_progress, awaiting_second or finishing); 0043: alsoBuild
 * (what the full version adds, headStart.ts fullExtras) and headStart (the robot's latest head start: id, status,
 * startedBy, previewUrl, summary, startedAt, finishedAt, count (head starts in all), prefill { previewUrl, done, left } for
 * the halfway check once it is ok, else null; null when none ran); null when none) and path2Settings (rateCents, marginPct,
 * baseCents, baseHours, recBaseCents, recBaseHours, paused, slots, busy: what the brief's quote is priced with, and the
 * slots in use).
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

    if (b.sample !== undefined) {
      if (typeof b.sample !== 'string' || !Object.hasOwn(SAMPLE_IDEAS, b.sample) || b.orderId !== undefined) return bad();
      const d = await testDraft(deps, SAMPLE_IDEAS[b.sample], null);
      return d ? json(d, 200, origin) : json({ error: 'no_token_secret' }, 500, origin);
    }

    if (typeof b.orderId !== 'string' || !UUID.test(b.orderId)) return bad();
    if (b.action === 'reuse') {
      if (b.reveal !== undefined) return bad();
      const o = await deps.db.getOrder(b.orderId);
      if (!o) return json({ error: 'not_found' }, 404, origin);
      if (!o.test) return json({ error: 'not_test' }, 409, origin);
      const d = await testDraft(deps, o.answers ?? {}, o.summary ?? null);
      return d ? json(d, 200, origin) : json({ error: 'no_token_secret' }, 500, origin);
    }
    if (b.action === 'redraft') {
      if (b.reveal !== undefined || typeof b.note !== 'string') return bad();
      return redraft(deps, b.orderId, b.note, origin);
    }
    if (b.action === 'mockup') {
      if (b.reveal !== undefined) return bad();
      return retryMockup(deps, b.orderId, origin);
    }
    if (b.action === 'example') {
      const v = b.briefVersion;
      if (b.reveal !== undefined || typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1 || typeof b.on !== 'boolean') return bad();
      return example(deps, b.orderId, v, b.on, origin);
    }
    if (b.action === 'phone_check') {
      const o = typeof b.orderId === 'string' && UUID.test(b.orderId) ? await deps.db.getOrder(b.orderId) : null;
      if (!o) return json({ error: 'not_found' }, 404, origin);
      return phoneCheck(deps, o, b, origin);
    }
    if (b.action === 'path2_start' || b.action === 'path2_cancel' || b.action === 'path2_halfway' || b.action === 'path2_deliver') {
      if (b.reveal !== undefined) return bad();
      const o = await deps.db.getOrder(b.orderId);
      if (!o) return json({ error: 'not_found' }, 404, origin);
      if (b.action === 'path2_halfway') return halfway(deps, o, b, origin);
      if (b.action === 'path2_deliver') return deliver(deps, o, b, origin);
      return path2Action(deps, o, b.action, origin);
    }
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

    const [photos, briefRows, events, autoBuildHours, roundRows, roundsLeft, keysActive, builds, draftRows, job, busy] = await Promise.all([
      Promise.all(photoPaths(o).map((p) => deps.db.createUploadUrl(p).then((url) => ({ url }), () => null))),
      deps.db.listBriefs(o.id),
      deps.db.listOrderEvents(o.id),
      deps.db.getAutoBuildHours(),
      deps.db.listRounds(o.id),
      deps.db.roundsLeft(o.id),
      deps.db.activeNotesKeys(o.id),
      deps.db.listBuilds(o.id),
      deps.db.latestBriefDrafts(o.id, MAX_DRAFTS),
      deps.db.path2Job(o.id),
      deps.db.path2Busy(),
    ]);
    // the latest build that is not a sketch (sketches have their own list below) or a mockup (shown on its draft, 0040);
    // listBuilds is oldest first
    // or the robot's head start (0043: shown on the Full build panel, with its preview)
    const build = builds.filter((x) => x.kind !== 'sketch' && x.kind !== 'mockup' && !isHeadStart(x)).at(-1) ?? null;
    // the robot's head start on the full version (0043): its latest run, and what the full version adds
    const head = builds.filter(isHeadStart).at(-1) ?? null;
    const scope = job ? await fullScope(deps, o, job) : null;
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
      counted: r.counted, createdAt: r.created_at, draftId: r.draft_id ?? null, example: r.example === true,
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
      // 0049: the owner's phone check of the build that would go to the client next (null when the robot built none)
      phoneCheck: phoneCheckView(o.stage === 'full_build' || o.stage === 'complete' ? buildToCheck(builds, isHeadStart)
        : buildToCheck(builds, (x) => (x.kind === 'build' || x.kind === 'round') && !isHeadStart(x))),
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
      // plan 3a-3: the order's drafts (newest first), the Clickable preview and its $20
      drafts: await Promise.all(draftRows.map(async (d) => ({
        id: d.id, n: d.n, status: d.status, fit: d.fit, fitNote: d.fit_note, title: d.title, brief: d.brief_md, buildPlan: d.build_plan,
        ownerNote: d.owner_note, createdAt: d.created_at, estimateHours: d.estimate_hours ?? null, suggestions: d.suggestions ?? null,
        mockup: await draftMockup(deps, d),
      }))),
      addPreview: o.add_preview === true,
      sketchUrl: o.sketch_url ?? null,
      sketches: builds.filter((x) => x.kind === 'sketch').sort((x, y) => y.id - x.id)
        .map((x) => ({ id: x.id, status: x.status, createdAt: x.started_at })),
      previewRefund: o.preview_refund ?? null,
      // Plan 4a: the full build's job, and what a new quote is priced with
      path2: job && {
        state: job.state, kind: job.quote.kind === 'recommended' ? 'recommended' : 'full',
        items: Array.isArray(job.quote.items) ? job.quote.items.filter((i) => typeof i === 'string') : [],
        hours: job.quote.hours, claudeCents: job.quote.claudeCents, hostingCents: job.quote.hostingCents,
        totalCents: job.quote.totalCents, halfCents: job.quote.halfCents, lines: quoteLines(job.quote), eta: job.eta,
        firstPaidAt: job.firstPaidAt, secondPaidAt: job.secondPaidAt,
        halfway: job.halfway, appUrl: job.appUrl, deliveredAt: job.deliveredAt, stoppedAt: job.stoppedAt,
        stoppedFrom: job.stoppedFrom,
        alsoBuild: scope?.extras ?? [],
        headStart: head && {
          id: head.id, status: head.status, startedBy: head.started_by, previewUrl: head.preview_url, summary: head.summary,
          startedAt: head.started_at, finishedAt: head.finished_at, count: builds.filter((b) => isHeadStart(b) && b.status !== 'failed').length,
          // the robot's full-version report (0044): built, left with why, its halfway note; null from an older robot
          report: head.full_report ?? null,
          // the halfway check filled from an ok head start (the owner edits it before sending)
          prefill: head.status === 'ok' && head.preview_url
            ? { previewUrl: head.preview_url, ...halfwayPrefill(head.summary, scope?.screens ?? [], scope?.extras ?? [], head.full_report ?? null) }
            : null,
        },
      },
      path2Settings: {
        rateCents: settings.path2.rateCents, marginPct: settings.path2.marginPct,
        baseCents: settings.path2.baseCents, baseHours: settings.path2.baseHours,
        recBaseCents: settings.path2.recBaseCents, recBaseHours: settings.path2.recBaseHours,
        paused: settings.path2.paused, slots: settings.path2.slots, busy,
      },
    };
    if (b.reveal === true) body.contact = { email: o.client_email, phone: o.phone ?? null };
    return json(body, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
