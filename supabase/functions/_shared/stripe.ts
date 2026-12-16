// Minimal fetch-based Stripe client (no SDK) and webhook signature check with Web Crypto.
// Never logs keys, bodies or card details; errors carry only status and Stripe's error code.

const API = 'https://api.stripe.com/v1';
/** Pinned so response shapes do not change with the account default (decisions.md). Set the webhook endpoint to the same version. */
export const STRIPE_API_VERSION = '2025-03-31.basil';
const ID_RE = /^[A-Za-z0-9_]{3,255}$/;

export interface PaymentIntent {
  id: string;
  status: string;
  client_secret?: string | null;
  payment_method?: string | { id: string } | null;
  customer?: string | { id: string } | null;
  last_payment_error?: { code?: string; decline_code?: string } | null;
  /** An id unless the request expanded it (`expand: ['latest_charge']`). */
  latest_charge?: string | Charge | null;
}

export interface Charge {
  id: string;
  /** card.capture_before: Unix seconds by which an authorized (uncaptured) charge must be captured. */
  payment_method_details?: { card?: { capture_before?: number | null } | null } | null;
}

/** The hold's real authorization deadline, as ISO, from an intent retrieved or created with expand latest_charge. */
export function captureBefore(pi: PaymentIntent | undefined): string | null {
  const c = pi?.latest_charge;
  const t = c && typeof c === 'object' ? c.payment_method_details?.card?.capture_before : null;
  return typeof t === 'number' && Number.isFinite(t) && t > 0 ? new Date(t * 1000).toISOString() : null;
}

/** A refund (POST /v1/refunds). `already_refunded` stands for Stripe's `charge_already_refunded`: nothing was left to refund. */
export interface Refund {
  id: string | null;
  status: 'pending' | 'succeeded' | 'failed' | 'canceled' | 'requires_action' | 'already_refunded' | string;
  amount?: number;
}

export class StripeError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
    readonly type?: string,
    readonly paymentIntent?: PaymentIntent,
  ) {
    super(`stripe_${status}${code ? `_${code}` : ''}`);
  }
}

type Param = string | number | boolean | null | undefined | Param[] | { [k: string]: Param };

/** Stripe's form encoding: a[b][0][c]=v. Undefined and null are skipped. */
export function formEncode(obj: Record<string, Param>, out = new URLSearchParams(), prefix = ''): URLSearchParams {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}[${k}]` : k;
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) formEncode(Object.fromEntries(v.map((x, i) => [String(i), x])), out, key);
    else if (typeof v === 'object') formEncode(v, out, key);
    else out.append(key, String(v));
  }
  return out;
}

export function createStripe(secretKey: string, fetchFn: typeof fetch = fetch) {
  async function call<T>(method: 'GET' | 'POST', path: string, params?: Record<string, Param>, idempotencyKey?: string): Promise<T> {
    const headers: Record<string, string> = { authorization: `Bearer ${secretKey}`, 'stripe-version': STRIPE_API_VERSION };
    if (params) headers['content-type'] = 'application/x-www-form-urlencoded';
    if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
    const res = await fetchFn(`${API}${path}`, { method, headers, body: params ? formEncode(params).toString() : undefined });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const e = body?.error ?? {};
      throw new StripeError(res.status, typeof e.code === 'string' ? e.code : undefined, typeof e.type === 'string' ? e.type : undefined,
        e.payment_intent && typeof e.payment_intent.id === 'string' ? e.payment_intent : undefined);
    }
    return body as T;
  }
  const checkId = (id: string) => {
    if (!ID_RE.test(id)) throw new Error('stripe_bad_id');
    return id;
  };
  return {
    createCheckoutSession: (p: Record<string, Param>, idempotencyKey?: string) =>
      call<{ id: string; url: string }>('POST', '/checkout/sessions', p, idempotencyKey),
    /** A Checkout Session's state: url is set only while it is open (null once complete or expired); payment_status
     * 'paid' once the money is in. */
    retrieveCheckoutSession: (id: string) =>
      call<{ id: string; url: string | null; status: 'open' | 'complete' | 'expired' | null; payment_status?: 'paid' | 'unpaid' | 'no_payment_required' | null }>(
        'GET', `/checkout/sessions/${checkId(id)}`),
    /** Expires an open Checkout Session, so it can no longer be paid (a cancelled Path 2 job). */
    expireCheckoutSession: (id: string) =>
      call<{ id: string; status: string | null }>('POST', `/checkout/sessions/${checkId(id)}/expire`, {}),
    /** `expand` (e.g. ['latest_charge']) goes in the query string as expand[]=…. */
    retrievePaymentIntent: async (id: string, expand: string[] = []) => await call<PaymentIntent>('GET',
      `/payment_intents/${checkId(id)}${expand.map((e, i) => `${i ? '&' : '?'}expand[]=${encodeURIComponent(e)}`).join('')}`),
    createPaymentIntent: (p: Record<string, Param>, idempotencyKey: string) =>
      call<PaymentIntent>('POST', '/payment_intents', p, idempotencyKey),
    /** Captures a manual-capture hold in full. */
    capturePaymentIntent: (id: string, idempotencyKey: string) =>
      call<PaymentIntent>('POST', `/payment_intents/${checkId(id)}/capture`, {}, idempotencyKey),
    cancelPaymentIntent: (id: string, p: Record<string, Param>, idempotencyKey: string) =>
      call<PaymentIntent>('POST', `/payment_intents/${checkId(id)}/cancel`, p, idempotencyKey),
    /**
     * Refunds a captured PaymentIntent: `amount` cents, or what is left of it when omitted. An intent already refunded in
     * full (`charge_already_refunded`, e.g. by hand in the dashboard, or by an earlier try) answers status
     * 'already_refunded' instead of throwing. Any other failure throws StripeError.
     */
    /**
     * The intent's refunds (GET /v1/refunds?payment_intent=…), newest first, up to 100 (an intent never has that many:
     * Cancel and refund makes one per try at most, plus any made by hand in the dashboard).
     */
    listRefunds: async (paymentIntent: string): Promise<Refund[]> =>
      (await call<{ data?: Refund[] }>('GET', `/refunds?payment_intent=${encodeURIComponent(checkId(paymentIntent))}&limit=100`)).data ?? [],
    refund: async (paymentIntent: string, amount?: number, idempotencyKey?: string): Promise<Refund> => {
      if (amount !== undefined && !(Number.isSafeInteger(amount) && amount > 0)) throw new Error('stripe_bad_amount');
      try {
        return await call<Refund>('POST', '/refunds', { payment_intent: checkId(paymentIntent), amount }, idempotencyKey);
      } catch (e) {
        if (e instanceof StripeError && e.code === 'charge_already_refunded') return { id: null, status: 'already_refunded' };
        throw e;
      }
    },
  };
}
export type Stripe = ReturnType<typeof createStripe>;

const enc = new TextEncoder();

async function hmacHex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(payload)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time for equal lengths (the length of a hex SHA-256 is public). */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Verifies a `Stripe-Signature` header: HMAC-SHA256 of `${t}.${rawBody}` with the endpoint secret,
 * any v1 entry may match, and t must be within `toleranceSec` of now (either side).
 */
export async function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secret: string,
  nowSec: number,
  toleranceSec = 300,
): Promise<boolean> {
  if (!header || !secret) return false;
  let t: number | null = null;
  const v1: string[] = [];
  for (const part of header.split(',')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === 't' && /^\d+$/.test(v)) t = Number(v);
    else if (k === 'v1') v1.push(v);
  }
  if (t === null || v1.length === 0 || Math.abs(nowSec - t) > toleranceSec) return false;
  const expected = await hmacHex(secret, `${t}.${rawBody}`);
  let ok = false;
  for (const s of v1) ok = safeEqual(s, expected) || ok; // check every entry, no early exit
  return ok;
}

/** Test helper: signs a payload exactly as Stripe does (used for fixture events). */
export async function signStripePayload(rawBody: string, secret: string, t: number): Promise<string> {
  return `t=${t},v1=${await hmacHex(secret, `${t}.${rawBody}`)}`;
}
