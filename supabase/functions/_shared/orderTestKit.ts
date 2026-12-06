// Test-only helpers for the order page functions (order-view, order-approve, order-decline). Not imported by handlers.
import { createFakeDb, type OrderRow } from './db.ts';
import { hashToken } from './tokens.ts';

export const T0 = new Date('2026-12-06T10:00:00Z');
export const TOKEN = 'order-token-abcdefghijklmnopqrstuvwxyz0123456';

export interface StripeReply { status: number; body: unknown }
export interface StripeCall { method: string; path: string; key?: string }

/**
 * Fake Stripe for capture / cancel / retrieve on payment intents. Every reply, 5xx included, is cached per
 * Idempotency-Key and replayed for that key, as Stripe does for 24 h.
 */
export function setupOrder(opts: {
  capture?: () => StripeReply | Promise<StripeReply>;
  cancel?: () => StripeReply;
  retrieve?: () => StripeReply | Promise<StripeReply>;
} = {}) {
  const db = createFakeDb(() => T0);
  const calls: StripeCall[] = [];
  const byKey = new Map<string, StripeReply>();
  const capture = opts.capture ?? (() => ({ status: 200, body: { id: 'pi_hold_1', status: 'succeeded' } }));
  const cancel = opts.cancel ?? (() => ({ status: 200, body: { id: 'pi_hold_1', status: 'canceled' } }));
  const retrieve = opts.retrieve ?? (() => ({ status: 200, body: { id: 'pi_hold_1', status: 'requires_capture' } }));
  const f = (async (url: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    const path = url.replace('https://api.stripe.com/v1', '');
    if (!url.startsWith('https://api.stripe.com/v1/')) throw new Error(`unexpected ${url}`);
    const key = headers['idempotency-key'];
    calls.push({ method: init.method ?? 'GET', path, key });
    const cached = key ? byKey.get(key) : undefined;
    let r: StripeReply;
    if (cached) r = cached;
    else if (path === '/payment_intents/pi_hold_1/capture') r = await capture();
    else if (path === '/payment_intents/pi_hold_1/cancel') r = cancel();
    else if (path === '/payment_intents/pi_hold_1' && (init.method ?? 'GET') === 'GET') r = await retrieve();
    else r = { status: 404, body: { error: { type: 'invalid_request_error', code: 'resource_missing' } } };
    if (key) byKey.set(key, r);
    return Response.json(r.body, { status: r.status });
  }) as unknown as typeof fetch;
  const env = (k: string) => ({ STRIPE_SECRET_KEY: 'sk_test_123' } as Record<string, string>)[k];
  return { db, calls, deps: { db, fetch: f, now: () => T0, env } };
}

export async function seedOrder(db: ReturnType<typeof createFakeDb>, over: Partial<OrderRow> = {}): Promise<OrderRow> {
  const o: OrderRow = {
    id: crypto.randomUUID(), number: 1001, token_hash: await hashToken(TOKEN), client_email: 'ann@example.com', first_name: 'Ann',
    plan: 'two_weeks', tier: 'founding', fee_cents: 1500, total_cents: 9900, hold_cents: 8400, stage: 'brief',
    payment_state: 'held', stripe_customer: 'cus_1', stripe_payment_method: 'pm_1', fee_intent: 'pi_fee_1',
    hold_intent: 'pi_hold_1', hold_expires_at: '2026-12-10T10:00:00.000Z', stripe_session_id: 'cs_1', draft_id: null,
    source: null, summary: { cards: [{ key: 'purpose', title: 'P', text: 'T', flagged: false, note: '' }], answersHash: 'h' },
    uploads: [], brief_path: null, created_at: T0.toISOString(), ...over,
  };
  db.orders.push(o);
  return o;
}

export const post = (body: unknown) =>
  new Request('https://x/fn', { method: 'POST', headers: { origin: 'https://ninthwindow.app' }, body: JSON.stringify(body) });

export async function captureLogs(fn: () => Promise<void>): Promise<string> {
  const logs: string[] = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = (...a: unknown[]) => void logs.push(a.map(String).join(' '));
  try {
    await fn();
  } finally {
    Object.assign(console, orig);
  }
  return logs.join('\n');
}
