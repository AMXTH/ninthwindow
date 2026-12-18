import { hashToken } from '../_shared/tokens.ts';
import { orderToken } from '../_shared/orderToken.ts';
import { endpoint, json } from '../_shared/http.ts';
import { dbFromEnv, type Db, type Deps, type OrderRow } from '../_shared/db.ts';
import { emailCards } from '../_shared/emailCards.ts';
import { sendEmail } from '../_shared/email.ts';
import { captureBefore, createStripe, type PaymentIntent, type Stripe, StripeError, verifyStripeSignature } from '../_shared/stripe.ts';
import { alertForOrder, raiseAlert, RESOLVED_BY } from '../_shared/alerts.ts';
import { deadline, isPlan, isTier, orderLink, usd } from '../_shared/orders.ts';
import { kickInBackground } from '../_shared/briefDraft.ts';
import { sendText, textBody } from '../_shared/sms.ts';
import { startAndDispatch } from '../_shared/studio.ts';

const MAX_BODY = 1024 * 1024;
const HOLD_DAYS = 7;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INT_RE = /^\d{1,9}$/;

type Obj = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : null);
const idOf = (v: unknown) => str(v) ?? str((v as Obj | null)?.id);

interface Paid {
  sessionId: string; draftId: string; plan: string; tier: string; fee: number; total: number; hold: number; preview: number;
  email: string; firstName: string; customer: string | null; feeIntent: string;
}

/** Server-side checks on a completed Checkout Session. Returns the order data, or a reason to reject it. */
export function readSession(s: Obj): Paid | { reject: string } {
  const m = (s.metadata ?? {}) as Record<string, unknown>;
  if (s.mode !== 'payment') return { reject: 'mode' };
  if (s.payment_status !== 'paid') return { reject: 'not_paid' };
  if (s.currency !== 'usd') return { reject: 'currency' };
  if (!isPlan(m.plan)) return { reject: 'plan' };
  if (!isTier(m.tier)) return { reject: 'tier' };
  if (typeof m.draftId !== 'string' || !UUID_RE.test(m.draftId)) return { reject: 'draft_id' };
  if (![m.fee, m.total, m.hold].every((v) => typeof v === 'string' && INT_RE.test(v))) return { reject: 'amounts' };
  const fee = Number(m.fee), total = Number(m.total), hold = Number(m.hold);
  if (hold <= 0 || total !== fee + hold) return { reject: 'amounts' };
  // The Clickable preview (checkout metadata; absent on older sessions) is paid now with the fee and is not credited to
  // the plan: total and hold are unchanged.
  if (m.preview !== undefined && !(typeof m.preview === 'string' && INT_RE.test(m.preview))) return { reject: 'amounts' };
  const preview = m.preview === undefined ? 0 : Number(m.preview);
  if (s.amount_total !== fee + preview) return { reject: 'amount_total' };
  const email = str((s.customer_details as Obj | null)?.email) ?? str(s.customer_email);
  if (!email || !EMAIL_RE.test(email)) return { reject: 'email' };
  const feeIntent = idOf(s.payment_intent);
  if (!feeIntent || typeof s.id !== 'string') return { reject: 'ids' };
  const firstName = (str(m.firstName) ?? '').slice(0, 60);
  return { sessionId: s.id, draftId: m.draftId, plan: m.plan, tier: m.tier, fee, total, hold, preview, email, firstName, customer: idOf(s.customer), feeIntent };
}

function emailOpts(deps: Deps) {
  return { apiKey: deps.env('RESEND_API_KEY') ?? '', from: deps.env('EMAIL_FROM') ?? '' };
}

/**
 * When the hold ends: Stripe's own deadline for the authorization (latest_charge.payment_method_details.card
 * .capture_before, which the card network sets per brand and transaction type). Only when Stripe sends none does it
 * fall back to now + 7 days, and says so in the log (no ids or data).
 */
function holdExpiry(deps: Deps, pi: PaymentIntent | undefined): string {
  const t = captureBefore(pi);
  if (t) return t;
  console.warn('hold_expiry_fallback', 'no_capture_before');
  return new Date(deps.now().getTime() + HOLD_DAYS * 86_400_000).toISOString();
}

/** Stripe answers that a retry can change: outages, idempotency conflicts, rate limits. Everything else is a result. */
const retryable = (e: unknown) => !(e instanceof StripeError) || e.status >= 500 || e.status === 409 || e.status === 429;

/**
 * Places the manual-capture hold once (state guard + Stripe Idempotency-Key hold-<orderId>).
 * requires_capture -> held. A failed hold with a PaymentIntent -> hold_failed (the client can finish it via
 * hold-confirm). A failed hold without one (no saved card, or a non-retryable 4xx with no intent) -> hold_failed
 * with a hold_needs_owner event, because there is nothing for the client to confirm.
 */
async function placeHold(deps: Deps, stripe: Stripe, o: OrderRow): Promise<void> {
  if (o.payment_state !== 'fee_paid') return;
  if (!o.stripe_customer || !o.stripe_payment_method) {
    await deps.db.setPaymentState(o.id, ['fee_paid'], 'hold_failed', 'hold_needs_owner', { reason: 'no_saved_card' });
    return;
  }
  let pi: PaymentIntent | undefined;
  let err: StripeError | undefined;
  try {
    pi = await stripe.createPaymentIntent({
      amount: o.hold_cents, currency: 'usd', customer: o.stripe_customer, payment_method: o.stripe_payment_method,
      payment_method_types: ['card'], capture_method: 'manual', off_session: true, confirm: true,
      description: `NinthWindow order #${o.number} — plan balance hold`,
      metadata: { orderId: o.id, kind: 'hold' }, expand: ['latest_charge'],
    }, `hold-${o.id}`);
  } catch (e) {
    if (retryable(e)) throw e; // 500 -> Stripe retries the event
    err = e as StripeError;
    pi = err.paymentIntent;
  }
  let recorded: boolean;
  if (pi?.status === 'requires_capture') {
    recorded = await deps.db.setPaymentState(o.id, ['fee_paid'], 'held', 'hold_placed', { intent: pi.id },
      { holdIntent: pi.id, holdExpiresAt: holdExpiry(deps, pi) });
  } else if (pi?.id) {
    recorded = await deps.db.setPaymentState(o.id, ['fee_paid'], 'hold_failed', 'hold_failed',
      { intent: pi.id, pi_status: pi.status ?? null, code: err?.code ?? pi.last_payment_error?.code ?? null, http_status: err?.status ?? 200 },
      { holdIntent: pi.id });
  } else {
    await deps.db.setPaymentState(o.id, ['fee_paid'], 'hold_failed', 'hold_needs_owner',
      { code: err?.code ?? null, status: err?.status ?? null, type: err?.type ?? null });
    return;
  }
  if (!recorded) await settleUnrecorded(deps, stripe, o.id, pi);
}

/**
 * The order left fee_paid between loading it and recording the intent just created (a concurrent run, or a decline).
 * A concurrent run of this same step got the same intent (same Idempotency-Key) and recorded it: nothing to do.
 * Otherwise the intent belongs to no order: cancel it (key cancel-orphan-<pi>) and write hold_orphaned for the owner,
 * whether or not the cancel worked, so a hold is never left on the card unseen.
 */
async function settleUnrecorded(deps: Deps, stripe: Stripe, orderId: string, pi: PaymentIntent): Promise<void> {
  const now = await deps.db.getOrder(orderId);
  if (now?.hold_intent === pi.id) return;
  let cancelled = pi.status === 'canceled';
  let code: string | null = null;
  if (!cancelled) {
    try {
      await stripe.cancelPaymentIntent(pi.id, {}, `cancel-orphan-${pi.id}`);
      cancelled = true;
    } catch (e) {
      code = e instanceof StripeError ? e.message : 'error';
    }
  }
  await deps.db.addOrderEvent(orderId, 'hold_orphaned',
    { intent: pi.id, pi_status: pi.status ?? null, state: now?.payment_state ?? null, cancelled, ...(code ? { cancel_error: code } : {}) });
  console.warn('hold_orphaned', cancelled ? 'cancelled' : 'cancel_failed');
}

/**
 * Sends one email at most once per order. The email_<template> event is claimed first (unique index), only the
 * winner sends, it then marks the claim sent, and it releases the claim if the send fails. A run that loses the
 * claim while the email is still unsent throws `email_in_flight`: the event stays not-done and Stripe retries,
 * so the event is never marked done before the email went out. A claim left unsent by a crash is taken over
 * after 10 minutes (claim_order_email). The token is derived from the session, so every run sends the same link.
 */
async function sendOnce(deps: Deps, o: OrderRow, template: 'order_received' | 'hold_confirm' | 'hold_lapsed', token: string) {
  if (!o.client_email) return;
  const kind = `email_${template}`;
  if (!(await deps.db.claimOrderEmail(o.id, kind))) {
    if (await deps.db.orderEmailSent(o.id, kind)) return;
    throw new Error('email_in_flight');
  }
  try {
    const vars = {
      link: orderLink(token), name: o.first_name ?? '', number: String(o.number), amount: usd(o.hold_cents ?? 0), ...(o.add_preview ? { preview: '1' } : {}),
      until: deadline(o.second_chance_until), ...(o.plan ? { plan: o.plan } : {}),
    };
    const cards = template === 'order_received' ? emailCards(o.summary, o.answers) : [];
    await sendEmail(o.client_email, template, vars, emailOpts(deps), deps.fetch, cards);
  } catch (e) {
    await deps.db.releaseOrderEmail(o.id, kind).catch(() => {});
    throw e;
  }
  await deps.db.markOrderEmailSent(o.id, kind);
}

const DRAFT_PATH = /^drafts\/[0-9a-f-]{36}\/(\d+)\.jpg$/;

/** Moves draft uploads to orders/<orderId>/; tolerates objects already moved and drops slots never uploaded. */
async function moveUploads(db: Db, o: OrderRow): Promise<void> {
  const list = Array.isArray(o.uploads) ? (o.uploads as { path?: unknown }[]) : [];
  if (!list.some((u) => typeof u?.path === 'string' && u.path.startsWith('drafts/'))) return;
  const next: { path: string }[] = [];
  let dropped = 0;
  for (const u of list) {
    const path = str(u?.path);
    if (path?.startsWith(`orders/${o.id}/`)) {
      next.push({ path });
      continue;
    }
    const m = path ? DRAFT_PATH.exec(path) : null;
    if (!path || !m) {
      dropped++;
      continue;
    }
    const to = `orders/${o.id}/${m[1]}.jpg`;
    const r = await db.moveUpload(path, to);
    if (r === 'missing') dropped++;
    else next.push({ path: to });
  }
  await db.setOrderUploads(o.id, next);
  await db.addOrderEvent(o.id, 'uploads_moved', { moved: next.length, dropped });
}

/**
 * R2: the order's first draft starts once the photos are in place. queue_brief_draft answers 'queued' only for the first
 * automatic call (a second delivery of the event gets 'busy' with the same draft), so exactly one kick goes out. The kick
 * runs after the answer (EdgeRuntime.waitUntil) and never fails the event: a lost kick is re-kicked by the hourly job.
 */
async function startDraft(deps: Deps, orderId: string): Promise<void> {
  try {
    const q = await deps.db.queueBriefDraft(orderId, null);
    if (q.outcome === 'queued' && q.draftId !== null) await kickInBackground(deps, q.draftId);
  } catch {
    console.warn('draft_queue_failed', 'error');
  }
}

/**
 * Plan 4a Path 2: a half of the full build was paid (a Checkout session from _shared/path2Pay.ts, metadata.kind
 * path2_half). path2_paid (SQL, row lock) records it only when the job waits on that half and the amount is the half on
 * the row: first -> in_progress, second -> finishing (0038: the stage stays full_build until the owner delivers), each with
 * a path2_paid alert ("First half paid: #n", "Second half paid: #n — finish the build"). A wrong amount
 * (path2_amount_mismatch) or a payment the job does not wait on (path2_paid_unexpected, e.g. a cancelled job, or one the
 * client stopped at the halfway check) changes nothing and rings refund_needed for the owner to look at. A
 * retried event is 'already': nothing. A session that is not paid, or names no order, is a checkout_rejected event. A
 * paid session for an order with no job (path2_paid no_job or bad_half) is a checkout_rejected event and rings
 * refund_needed too (on the order when it exists; deduped per session).
 * The first half paid starts the robot's head start on the full version (0043, headStart below).
 * Alerts never fail the event.
 */
async function onPath2Half(deps: Deps, eventId: string, s: Obj): Promise<void> {
  const m = (s.metadata ?? {}) as Record<string, unknown>;
  const reject = (reason: string) => {
    console.warn('checkout_rejected', reason);
    return deps.db.addOrderEvent(null, 'checkout_rejected', { session: str(s.id), reason, stripe_event: eventId });
  };
  if (s.mode !== 'payment' || s.payment_status !== 'paid' || s.currency !== 'usd') return reject('path2_not_paid');
  if (typeof m.orderId !== 'string' || !UUID_RE.test(m.orderId)) return reject('path2_order');
  const half = m.half;
  if (half !== 'first' && half !== 'second') return reject('path2_half');
  if (typeof s.id !== 'string' || typeof s.amount_total !== 'number' || !Number.isSafeInteger(s.amount_total)) return reject('path2_amount');
  const orderId = m.orderId;
  const out = await deps.db.path2Paid(orderId, half, s.amount_total, s.id);
  if (out === 'already') return;
  if (out === 'no_job' || out === 'bad_half') await reject(`path2_${out}`);
  try {
    const o = await deps.db.getOrder(orderId);
    const order = o ? { number: o.number, plan: o.plan } : null;
    if (out === 'no_job' || out === 'bad_half') {
      // the client paid (payment_status 'paid' was checked above) for a job that is not there: the owner refunds it
      await raiseAlert(deps, {
        orderId: o ? orderId : null, kind: 'refund_needed', dedupeKey: `path2_check:${s.id}`, order,
        extra: 'full build payment with no job',
      });
    } else if (out === 'paid') {
      const n = o?.number ?? '?';
      const title = half === 'first' ? `First half paid: #${n}` : `Second half paid: #${n} — finish the build`;
      await raiseAlert(deps, { orderId, kind: 'path2_paid', dedupeKey: `path2_paid:${half}:${orderId}`, order, title });
    } else {
      await raiseAlert(deps, {
        orderId, kind: 'refund_needed', dedupeKey: `path2_check:${s.id}`, order,
        extra: out === 'mismatch' ? 'full build payment: wrong amount' : 'full build payment not expected',
      });
    }
  } catch {
    console.warn('alert_failed', out === 'paid' ? 'path2_paid' : 'refund_needed');
  }
  if (out === 'paid' && half === 'first') await headStart(deps, orderId);
}

/**
 * The robot's head start (owner, 2026-12-18; migration 0043): once the client pays the first half, work begins at once.
 * A robot build of the full version starts by 'auto' (start_build at stage full_build: one by auto, ever, so a retried
 * event starts nothing more). The owner reviews it ("Full build head start ready: #n") before the halfway check; nothing
 * goes to the client by itself. A refusal (no_plan, busy, limit, ...) is logged as a reason code and the Floor offers
 * Robot head start; a refused dispatch rings build_failed (startAndDispatch). Never throws: the payment is recorded already.
 */
async function headStart(deps: Deps, orderId: string): Promise<void> {
  try {
    const r = await startAndDispatch(deps, orderId, 'build', 'auto', null);
    if (r.outcome !== 'dispatched' && r.outcome !== 'dispatch_failed') console.warn('head_start_skipped', r.outcome);
  } catch {
    console.warn('head_start_failed', 'error');
  }
}

async function onCheckoutCompleted(deps: Deps, eventId: string, s: Obj, livemode: unknown): Promise<void> {
  if (((s.metadata ?? {}) as Record<string, unknown>).kind === 'path2_half') return onPath2Half(deps, eventId, s);
  const secret = deps.env('ORDER_TOKEN_SECRET');
  if (!secret || secret.length < 32) throw new Error('no_token_secret'); // fail closed before anything is written
  const paid = readSession(s);
  if ('reject' in paid) {
    // The fee may have been taken: keep the session id so the owner can refund or follow up.
    await deps.db.addOrderEvent(null, 'checkout_rejected', { session: str(s.id), reason: paid.reject, stripe_event: eventId });
    console.warn('checkout_rejected', paid.reject);
    return;
  }
  const stripe = createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', deps.fetch);
  const feePi = await stripe.retrievePaymentIntent(paid.feeIntent);
  const token = await orderToken(secret, paid.sessionId);
  const { orderId, outcome } = await deps.db.createOrderFromCheckout({
    eventId, ...paid, tokenHash: await hashToken(token),
    customer: paid.customer ?? idOf(feePi.customer), paymentMethod: idOf(feePi.payment_method),
  });
  if (outcome === 'duplicate' || outcome === 'rejected' || !orderId) {
    // duplicate_payment / checkout_rejected was written in the transaction; the owner refunds by hand
    console.warn('checkout_not_ordered', outcome);
    return;
  }
  // A Stripe test-mode order (spec §7: Delete test order is offered only for these). Only an explicit livemode false
  // marks it; a missing flag stays live. Runs on a retry too ('existing'), so a crash before this line is made good.
  if (livemode === false) await deps.db.markTestOrder(orderId);
  const load = async () => {
    const o = await deps.db.getOrder(orderId);
    if (!o) throw new Error('order_missing');
    return o;
  };
  // The funnel's last step, once per order (a retry sees 'existing'). A counter never fails the event.
  if (outcome === 'created') await deps.db.insertVisit('paid', (await load()).source).catch(() => {});
  // The owner's phone: once per order (the dedupe key also covers a retry of this event). Never fails the event.
  if (outcome === 'created') await alertForOrder(deps, orderId, 'new_order');
  // Each step runs even when an email before it failed: a lasting Resend problem must never leave the order in
  // fee_paid with no hold. The first email error is rethrown at the end, so the event stays open and Stripe retries;
  // every step is idempotent (state guards, email claims, the hold-<orderId> Idempotency-Key).
  let mailError: unknown = null;
  const mail = async (o: OrderRow, template: 'order_received' | 'hold_confirm') => {
    try {
      await sendOnce(deps, o, template, token);
    } catch (e) {
      mailError ??= e;
    }
  };
  // The order link goes out first, so the client has it whatever happens to the hold.
  await mail(await load(), 'order_received');
  await placeHold(deps, stripe, await load());
  const o = await load();
  if (o.payment_state === 'hold_failed' && o.hold_intent) await mail(o, 'hold_confirm');
  await moveUploads(deps.db, await load());
  await startDraft(deps, orderId);
  if (mailError) throw mailError;
}

async function onPaymentIntentCanceled(deps: Deps, pi: Obj): Promise<void> {
  const id = str(pi.id);
  const o = id ? await deps.db.findOrderByHoldIntent(id) : null;
  if (!o) return; // not one of our holds
  if (o.stage === 'declined') {
    // order-decline claimed declined/releasing before cancelling: this is our own release (or Stripe's expiry of a hold
    // whose cancel failed). Finish it; any other state is left alone.
    await deps.db.setPaymentState(o.id, ['releasing'], 'released', 'hold_released', { intent: id, via: 'webhook' });
    return;
  }
  if (o.stage === 'full_build') {
    // the client chose the full version (order-full), which lets the hold go: a cancelled hold is released, never expired
    await deps.db.setPaymentState(o.id, ['releasing', 'fee_paid', 'hold_pending', 'held', 'hold_failed'], 'released', 'hold_released',
      { intent: id, via: 'webhook' });
    return;
  }
  // released/captured/hold_expired are not in `from`, so a hold we released ourselves is left alone. 'capturing' is:
  // a cancelled intent was never captured, so an approval left capturing (unknown outcome) ends as hold_expired with
  // stage 'brief' kept; an approve still in flight then finds the order no longer capturing and answers hold_not_active.
  const expired = await deps.db.setPaymentState(o.id, ['fee_paid', 'hold_pending', 'held', 'hold_failed', 'capturing'], 'hold_expired',
    'hold_expired', { intent: id, reason: str(pi.cancellation_reason) });
  await offerSecondChance(deps, o.id, expired);
}

/**
 * Spec §13: a hold that ran out at stage brief gets one second chance. open_second_chance opens the 3-day window once
 * (never for a second hold that also ran out: R16, the hourly job closes that one brief-only); the run that opened it
 * alerts the owner (hold_lapsed:<orderId>) and texts the client. The hold_lapsed email goes while the window is open and
 * unused, at most once (the email_hold_lapsed claim), so a failed send is retried with the event and a replay sends
 * nothing. At stage submitted nothing opens (the brief send opens it, owner-brief) but the owner is alerted.
 */
async function offerSecondChance(deps: Deps, orderId: string, expired: boolean): Promise<void> {
  const o = await deps.db.getOrder(orderId);
  if (!o || o.payment_state !== 'hold_expired') return;
  if (o.stage === 'submitted') {
    if (expired) await alertForOrder(deps, o.id, 'hold_lapsed');
    return;
  }
  if (o.stage !== 'brief') return;
  const opened = await deps.db.openSecondChance(o.id);
  const now = opened ? { ...o, second_chance_until: opened } : o;
  if (!now.second_chance_until || now.second_chance_used || new Date(now.second_chance_until) <= deps.now()) return;
  const secret = deps.env('ORDER_TOKEN_SECRET');
  const token = secret && secret.length >= 32 && o.stripe_session_id ? await orderToken(secret, o.stripe_session_id) : null;
  if (opened) {
    await alertForOrder(deps, o.id, 'hold_lapsed');
    if (token) {
      await sendText(deps, { orderId: o.id, phone: o.phone ?? null, consentAt: o.sms_consent_at ?? null, optedOutAt: o.sms_opted_out_at ?? null },
        textBody('hold_lapsed', orderLink(token)));
    }
  }
  if (token) await sendOnce(deps, now, 'hold_lapsed', token);
  else console.error('hold_lapsed_no_link');
}

/** The client finished a failed hold with Stripe.js (3-D Secure or another card): hold_failed -> held. */
async function onAmountCapturableUpdated(deps: Deps, pi: Obj): Promise<void> {
  const id = str(pi.id);
  if (!id || pi.status !== 'requires_capture') return;
  const o = await deps.db.findOrderByHoldIntent(id);
  if (!o || o.stage === 'declined' || !['fee_paid', 'hold_failed'].includes(o.payment_state ?? '')) return;
  // The event carries latest_charge as an id: read the intent again, expanded, for capture_before. An outage is
  // retried (500); any other answer falls back to 7 days (logged).
  let full: PaymentIntent | undefined;
  try {
    full = await createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', deps.fetch).retrievePaymentIntent(id, ['latest_charge']);
  } catch (e) {
    if (retryable(e)) throw e;
  }
  // released / captured / hold_expired / held / capturing / releasing are not in `from`: ignored; a repeat is a no-op.
  // A second-chance hold (spec §13) ends here the same way; its new end is the approve-by date. The card the client
  // confirmed with is kept as the order's payment method, so a later hold (a second chance) never uses a stale card.
  if (await deps.db.setPaymentState(o.id, ['fee_paid', 'hold_failed'], 'held', 'hold_confirmed', { intent: id },
    { holdExpiresAt: holdExpiry(deps, full), paymentMethod: idOf(pi.payment_method) ?? idOf(full?.payment_method) ?? null })) {
    await deps.db.dismissAlerts(o.id, RESOLVED_BY.hold_confirmed).catch(() => console.warn('alert_dismiss_failed', 'hold_confirmed'));
  }
}

/**
 * A hold was captured. order-approve normally finishes the approval itself; this settles one whose capture answer was
 * lost (order left 'capturing', or reverted to 'held' at stage 'brief' after the client started an approval):
 * complete_approve -> approved / captured / approved_at. A capture the client never started (e.g. in the Stripe
 * dashboard) is not an approval: complete_approve refuses and the owner gets capture_unexpected, stage unchanged.
 * Idempotent: an approved order is left alone. Only hold intents are looked up, so the brief-fee
 * PaymentIntent (orders.fee_intent) never matches. A capture of an order in any other state (declined, not yet briefed)
 * is surfaced to the owner as capture_unexpected.
 */
async function onPaymentIntentSucceeded(deps: Deps, pi: Obj): Promise<void> {
  const id = str(pi.id);
  const o = id ? await deps.db.findOrderByHoldIntent(id) : null;
  if (!o || o.payment_state === 'captured') return;
  if (await deps.db.completeApprove(o.id, { intent: id, via: 'webhook' })) {
    await alertForOrder(deps, o.id, 'approved', RESOLVED_BY.approved);
    return;
  }
  await deps.db.addOrderEvent(o.id, o.stage === 'declined' ? 'release_failed_captured' : 'capture_unexpected',
    { intent: id, stage: o.stage, payment_state: o.payment_state, via: 'webhook' });
}

/** A content-free reason for logs: Stripe status/code, email_failed_<status>, or a known code. Never data. */
function reason(e: unknown): string {
  if (e instanceof StripeError) return e.message;
  const m = e instanceof Error ? e.message : '';
  return /^[a-z0-9_]{1,64}$/.test(m) ? m : 'error';
}

export function makeHandler(deps: Deps) {
  return endpoint('stripe-webhook', async (req) => {
    const raw = await req.text();
    if (raw.length > MAX_BODY) return json({ error: 'too_large' }, 413);
    const ok = await verifyStripeSignature(raw, req.headers.get('stripe-signature'), deps.env('STRIPE_WEBHOOK_SECRET') ?? '',
      Math.floor(deps.now().getTime() / 1000));
    if (!ok) return json({ error: 'bad_signature' }, 400);
    let ev: { id?: unknown; type?: unknown; livemode?: unknown; data?: { object?: unknown } };
    try {
      ev = JSON.parse(raw);
    } catch {
      return json({ error: 'bad_request' }, 400);
    }
    const id = str(ev.id), type = str(ev.type), obj = ev.data?.object as Obj | undefined;
    if (!id || !type || !obj || typeof obj !== 'object') return json({ error: 'bad_request' }, 400);
    if (await deps.db.stripeEventDone(id)) return json({ received: true, duplicate: true });

    try {
      if (type === 'checkout.session.completed') await onCheckoutCompleted(deps, id, obj, ev.livemode);
      else if (type === 'payment_intent.canceled') await onPaymentIntentCanceled(deps, obj);
      else if (type === 'payment_intent.amount_capturable_updated') await onAmountCapturableUpdated(deps, obj);
      else if (type === 'payment_intent.succeeded') await onPaymentIntentSucceeded(deps, obj);
    } catch (e) {
      console.error('webhook_failed', reason(e));
      throw e;
    }
    // Marked only after every step succeeded; an exception above returns 500 and Stripe retries.
    await deps.db.markStripeEventDone(id, type);
    return json({ received: true });
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
