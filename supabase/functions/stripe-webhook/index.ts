import { hashToken, newToken } from '../_shared/tokens.ts';
import { endpoint, json } from '../_shared/http.ts';
import { dbFromEnv, type Db, type Deps, type OrderRow } from '../_shared/db.ts';
import { sendEmail } from '../_shared/email.ts';
import { createStripe, type PaymentIntent, type Stripe, StripeError, verifyStripeSignature } from '../_shared/stripe.ts';
import { isPlan, isTier, orderLink, usd } from '../_shared/orders.ts';

const MAX_BODY = 1024 * 1024;
const HOLD_DAYS = 7;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INT_RE = /^\d{1,9}$/;

type Obj = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : null);
const idOf = (v: unknown) => str(v) ?? str((v as Obj | null)?.id);

interface Paid {
  sessionId: string; draftId: string; plan: string; tier: string; fee: number; total: number; hold: number;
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
  if (s.amount_total !== fee) return { reject: 'amount_total' };
  const email = str((s.customer_details as Obj | null)?.email) ?? str(s.customer_email);
  if (!email || !EMAIL_RE.test(email)) return { reject: 'email' };
  const feeIntent = idOf(s.payment_intent);
  if (!feeIntent || typeof s.id !== 'string') return { reject: 'ids' };
  const firstName = (str(m.firstName) ?? '').slice(0, 60);
  return { sessionId: s.id, draftId: m.draftId, plan: m.plan, tier: m.tier, fee, total, hold, email, firstName, customer: idOf(s.customer), feeIntent };
}

function emailOpts(deps: Deps) {
  return { apiKey: deps.env('RESEND_API_KEY') ?? '', from: deps.env('EMAIL_FROM') ?? '' };
}

/** Places the manual-capture hold once (state guard + Stripe Idempotency-Key hold-<orderId>). */
async function placeHold(deps: Deps, stripe: Stripe, o: OrderRow): Promise<void> {
  if (o.payment_state !== 'fee_paid') return;
  if (!o.stripe_customer || !o.stripe_payment_method) {
    await deps.db.setPaymentState(o.id, ['fee_paid'], 'hold_failed', 'hold_failed', { reason: 'no_saved_card' });
    return;
  }
  let pi: PaymentIntent | undefined;
  let code: string | undefined;
  try {
    pi = await stripe.createPaymentIntent({
      amount: o.hold_cents, currency: 'usd', customer: o.stripe_customer, payment_method: o.stripe_payment_method,
      capture_method: 'manual', off_session: true, confirm: true,
      description: `NinthWindow order #${o.number} — plan balance hold`,
      metadata: { orderId: o.id, kind: 'hold' },
    }, `hold-${o.id}`);
  } catch (e) {
    // 402 = the card was declined or needs authentication: a result, not an outage. Anything else is retried by Stripe.
    if (!(e instanceof StripeError) || e.status !== 402) throw e;
    pi = e.paymentIntent;
    code = e.code;
  }
  if (pi?.status === 'requires_capture') {
    const expires = new Date(deps.now().getTime() + HOLD_DAYS * 86_400_000).toISOString();
    await deps.db.setPaymentState(o.id, ['fee_paid'], 'held', 'hold_placed', { intent: pi.id }, { holdIntent: pi.id, holdExpiresAt: expires });
  } else {
    await deps.db.setPaymentState(o.id, ['fee_paid'], 'hold_failed', 'hold_failed',
      { intent: pi?.id ?? null, status: pi?.status ?? null, code: code ?? pi?.last_payment_error?.code ?? null },
      { holdIntent: pi?.id ?? null });
  }
}

/**
 * Sends order_received (and hold_confirm when the hold failed), each at most once: an
 * email_<template> order_events row is written after a successful send.
 * The raw order token exists only in the run that created the order. On a retry (created=false)
 * it cannot be recovered, so if an email is still owed we rotate to a fresh token first. Its link
 * then works and any link from an earlier email is replaced (documented in decisions.md).
 */
async function sendEmails(deps: Deps, o: OrderRow, token: string | null): Promise<void> {
  const sent = new Set(await deps.db.orderEventKinds(o.id));
  const owed: ('order_received' | 'hold_confirm')[] = [];
  if (!sent.has('email_order_received')) owed.push('order_received');
  if (o.payment_state === 'hold_failed' && !sent.has('email_hold_confirm')) owed.push('hold_confirm');
  if (owed.length === 0 || !o.client_email) return;
  if (!token) {
    token = newToken();
    await deps.db.rotateOrderToken(o.id, await hashToken(token));
    await deps.db.addOrderEvent(o.id, 'token_rotated', { reason: 'email_retry' });
  }
  const vars = { link: orderLink(token), name: o.first_name ?? '', number: String(o.number), amount: usd(o.hold_cents ?? 0) };
  for (const t of owed) {
    await sendEmail(o.client_email, t, vars, emailOpts(deps), deps.fetch);
    await deps.db.addOrderEvent(o.id, `email_${t}`, {});
  }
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

async function onCheckoutCompleted(deps: Deps, eventId: string, s: Obj): Promise<void> {
  const paid = readSession(s);
  if ('reject' in paid) {
    // The fee may have been taken: keep the session id so the owner can refund or follow up.
    await deps.db.addOrderEvent(null, 'checkout_rejected', { session: str(s.id), reason: paid.reject, stripe_event: eventId });
    console.warn('checkout_rejected', paid.reject);
    return;
  }
  const stripe = createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', deps.fetch);
  const feePi = await stripe.retrievePaymentIntent(paid.feeIntent);
  const token = newToken();
  const { orderId, created } = await deps.db.createOrderFromCheckout({
    eventId, ...paid, tokenHash: await hashToken(token),
    customer: paid.customer ?? idOf(feePi.customer), paymentMethod: idOf(feePi.payment_method),
  });
  const load = async () => {
    const o = await deps.db.getOrder(orderId);
    if (!o) throw new Error('order_missing');
    return o;
  };
  await placeHold(deps, stripe, await load());
  await sendEmails(deps, await load(), created ? token : null);
  await moveUploads(deps.db, await load());
}

async function onPaymentIntentCanceled(deps: Deps, pi: Obj): Promise<void> {
  const id = str(pi.id);
  const o = id ? await deps.db.findOrderByHoldIntent(id) : null;
  if (!o || o.stage === 'declined') return; // not a hold, or the owner declined (release in progress)
  // released/captured/hold_expired are not in `from`, so a hold we released ourselves is left alone
  await deps.db.setPaymentState(o.id, ['fee_paid', 'hold_pending', 'held', 'hold_failed'], 'hold_expired', 'hold_expired',
    { intent: id, reason: str(pi.cancellation_reason) });
}

export function makeHandler(deps: Deps) {
  return endpoint('stripe-webhook', async (req) => {
    const raw = await req.text();
    if (raw.length > MAX_BODY) return json({ error: 'too_large' }, 413);
    const ok = await verifyStripeSignature(raw, req.headers.get('stripe-signature'), deps.env('STRIPE_WEBHOOK_SECRET') ?? '',
      Math.floor(deps.now().getTime() / 1000));
    if (!ok) return json({ error: 'bad_signature' }, 400);
    let ev: { id?: unknown; type?: unknown; data?: { object?: unknown } };
    try {
      ev = JSON.parse(raw);
    } catch {
      return json({ error: 'bad_request' }, 400);
    }
    const id = str(ev.id), type = str(ev.type), obj = ev.data?.object as Obj | undefined;
    if (!id || !type || !obj || typeof obj !== 'object') return json({ error: 'bad_request' }, 400);
    if (await deps.db.stripeEventDone(id)) return json({ received: true, duplicate: true });

    if (type === 'checkout.session.completed') await onCheckoutCompleted(deps, id, obj);
    else if (type === 'payment_intent.canceled') await onPaymentIntentCanceled(deps, obj);
    // Marked only after every step succeeded; an exception above returns 500 and Stripe retries.
    await deps.db.markStripeEventDone(id, type);
    return json({ received: true });
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
