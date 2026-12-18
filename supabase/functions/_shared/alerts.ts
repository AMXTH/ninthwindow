import type { AlertKind, Deps, OwnerAlertRow } from './db.ts';
import { sendEmail } from './email.ts';

type Priority = -1 | 0 | 1 | 2;

/** Spec section 8 as Pushover sounds and priorities. */
export const ALERT_STYLE: Record<AlertKind, { sound: string; priority: Priority }> = {
  new_order: { sound: 'cashregister', priority: 0 },
  approved: { sound: 'magic', priority: 0 },
  declined: { sound: 'gamelan', priority: 0 },
  brief_due: { sound: 'climb', priority: 1 },
  hold_ending: { sound: 'climb', priority: 1 },
  hold_lapsed: { sound: 'climb', priority: 1 },
  stuck: { sound: 'siren', priority: 2 },
  refund_needed: { sound: 'siren', priority: 2 },
  build_ready: { sound: 'bugle', priority: 0 },
  build_failed: { sound: 'falling', priority: 1 },
  build_auto: { sound: 'tugboat', priority: 0 },
  handover_ready: { sound: 'intermission', priority: 0 },
  round_received: { sound: 'incoming', priority: 0 },
  handover_soon: { sound: 'echo', priority: 0 },
  handover_auto_sent: { sound: 'cosmic', priority: 0 },
  promise_missed: { sound: 'siren', priority: 2 },
  cleanup_failed: { sound: 'falling', priority: 1 },
  client_happy: { sound: 'magic', priority: 0 },
  draft_ready: { sound: 'pianobar', priority: 0 },
  draft_failed: { sound: 'falling', priority: 0 },
  preview_refund: { sound: 'mechanical', priority: 0 },
  brief_auto_soon: { sound: 'echo', priority: 0 },
  brief_auto_sent: { sound: 'cosmic', priority: 0 },
  full_chosen: { sound: 'cashregister', priority: 0 },
  path2_paid: { sound: 'cashregister', priority: 0 },
  path2_stopped: { sound: 'gamelan', priority: 0 },
  ai_limit: { sound: 'siren', priority: 2 },
  ai_spend: { sound: 'climb', priority: 1 },
  test: { sound: 'pushover', priority: 0 },
};

/** Pushover's built-in sounds (what the owner may pick for an alert kind). */
export const PUSHOVER_SOUNDS = [
  'pushover', 'bike', 'bugle', 'cashregister', 'classical', 'cosmic', 'falling', 'gamelan', 'incoming', 'intermission', 'magic',
  'mechanical', 'pianobar', 'siren', 'spacealarm', 'tugboat', 'alien', 'climb', 'persistent', 'echo', 'updown', 'vibrate', 'none',
] as const;

/**
 * Alerts that only ring the phone (spec §3): news, not work. They are never listed under Needs you, so nothing there
 * waits on a Done for them. Everything else (new paid order, brief due, hold ending or lapsed, stuck, refunds) is.
 */
export const PUSH_ONLY: ReadonlySet<AlertKind> = new Set<AlertKind>(['approved', 'declined', 'build_auto', 'handover_soon', 'handover_auto_sent', 'client_happy',
  'brief_auto_soon', 'brief_auto_sent', 'path2_paid', 'test']);

/** Which alerts an order event settles, so the floor can dismiss them. build_started: the owner's Build, a round's
 * build or Deliver (the preview was checked); handover_sent: Send to client. */
export const RESOLVED_BY: Record<'brief_sent' | 'approved' | 'declined' | 'full_chosen' | 'closed' | 'hold_confirmed' | 'build_started' | 'handover_sent', AlertKind[]> = {
  brief_sent: ['new_order', 'brief_due', 'draft_ready', 'draft_failed'],
  approved: ['new_order', 'brief_due', 'hold_ending', 'hold_lapsed'],
  declined: ['new_order', 'brief_due', 'hold_ending', 'hold_lapsed'],
  full_chosen: ['new_order', 'brief_due', 'hold_ending', 'hold_lapsed'],
  closed: ['new_order', 'brief_due', 'hold_ending', 'hold_lapsed'],
  hold_confirmed: ['hold_ending', 'hold_lapsed'],
  build_started: ['build_ready', 'build_failed', 'round_received'],
  handover_sent: ['handover_ready', 'handover_soon', 'build_failed'],
};

const LABEL: Record<AlertKind, string> = {
  new_order: 'New order',
  approved: 'Approved',
  declined: 'Declined',
  brief_due: 'Brief due',
  hold_ending: 'Hold ends in under a day',
  hold_lapsed: 'Hold lapsed',
  stuck: 'Order stuck',
  refund_needed: 'Refund needed',
  build_ready: 'Build ready',
  build_failed: 'Build failed',
  build_auto: 'Build started',
  handover_ready: 'Handover ready',
  round_received: 'Round received',
  handover_soon: 'Handover sends in 1 h',
  handover_auto_sent: 'Handover sent by itself',
  promise_missed: 'Promise missed',
  cleanup_failed: 'Clean-up failed',
  client_happy: 'Client is happy',
  draft_ready: 'Draft brief ready',
  draft_failed: 'Draft failed: write it in the Claude app',
  preview_refund: 'Refund the $20 in Stripe',
  brief_auto_soon: 'Brief goes out soon',
  brief_auto_sent: 'Brief sent by itself',
  full_chosen: 'Full version chosen',
  path2_paid: 'Full build paid',
  path2_stopped: 'Client stopped the build',
  ai_limit: 'AI limit reached',
  ai_spend: 'AI spend warning',
  test: 'Test alert',
};

/** Kind, order number and plan only: never a name, email, phone or answer. */
export function alertTitle(kind: AlertKind, o: { number: number; plan: string | null } | null, extra?: string): string {
  const head = !o ? LABEL[kind] : kind === 'client_happy' || kind === 'full_chosen' ? `${LABEL[kind]}: #${o.number}` : kind === 'new_order' ? `${LABEL[kind]} #${o.number}` : `${LABEL[kind]} · #${o.number}`;
  return [head, ...(o?.plan ? [o.plan] : []), ...(extra ? [extra] : [])].join(' · ');
}

const PUSHOVER_URL = 'https://api.pushover.net/1/messages.json';
const FLOOR = 'https://ninthwindow.app/floor/';

async function viaPushover(deps: Deps, row: OwnerAlertRow, sound: string): Promise<boolean> {
  const token = deps.env('PUSHOVER_APP_TOKEN');
  const user = deps.env('PUSHOVER_USER_KEY');
  if (!token || !user) return false;
  const form = new URLSearchParams({
    token, user, title: 'NinthWindow', message: row.title, sound, priority: String(row.priority),
    url: `${FLOOR}#${row.order_id ? `order-${row.order_id}` : 'floor'}`, url_title: 'Open',
  });
  if (row.priority === 2) {
    form.set('retry', '60');
    form.set('expire', '3600');
  }
  try {
    const res = await deps.fetch(PUSHOVER_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: AbortSignal.timeout(10_000), // a hung Pushover must not hold the function; a timeout is a failure (email next)
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function viaEmail(deps: Deps, row: OwnerAlertRow): Promise<boolean> {
  const to = deps.env('OWNER_EMAIL');
  if (!to) return false;
  try {
    // Same 10 s limit as Pushover: a hung Resend must not stall the hourly run.
    const timed = ((u: string, i: RequestInit = {}) => deps.fetch(u, { ...i, signal: AbortSignal.timeout(10_000) })) as typeof fetch;
    await sendEmail(to, 'owner_alert_one', { title: row.title },
      { apiKey: deps.env('RESEND_API_KEY') ?? '', from: deps.env('EMAIL_FROM') ?? '' }, timed);
    return true;
  } catch {
    return false;
  }
}

/** Pushover first, then email to OWNER_EMAIL. Records the outcome on the alert row. `soundKind`: use that kind's sound (a test alert). */
export async function deliverAlert(
  deps: Deps, row: OwnerAlertRow, soundKind: AlertKind = row.kind,
): Promise<'sent' | 'emailed' | 'failed'> {
  const settings = await deps.db.getOwnerSettings();
  const sound = settings.alertSounds[soundKind] ?? ALERT_STYLE[soundKind].sound;
  if (await viaPushover(deps, row, sound)) {
    await deps.db.markAlertSent(row.id);
    return 'sent';
  }
  if (await viaEmail(deps, row)) {
    await deps.db.markAlertSent(row.id);
    return 'emailed';
  }
  await deps.db.noteAlertAttempt(row.id);
  return 'failed';
}

export async function raiseAlert(
  deps: Deps,
  a: {
    orderId: string | null; kind: AlertKind; dedupeKey: string; order: { number: number; plan: string | null } | null; extra?: string;
    /** A whole title instead of the generated one, and the kind whose sound to play (the owner's test alerts). */
    title?: string; soundKind?: AlertKind;
  },
): Promise<'sent' | 'emailed' | 'duplicate' | 'failed'> {
  const title = a.title ?? alertTitle(a.kind, a.order, a.extra);
  const priority = ALERT_STYLE[a.kind].priority;
  const id = await deps.db.addOwnerAlert({ orderId: a.orderId, kind: a.kind, dedupeKey: a.dedupeKey, priority, title });
  if (id === null) return 'duplicate';
  return deliverAlert(deps, {
    id, order_id: a.orderId, kind: a.kind, dedupe_key: a.dedupeKey, priority, title,
    created_at: deps.now().toISOString(), sent_at: null, send_attempts: 0, dismissed_at: null,
  }, a.soundKind);
}

/**
 * Raises an alert for an order that is already stored (number and plan read from it). An alert must never change a
 * function's answer: any failure is logged as `alert_failed` (a reason code only) and swallowed.
 * `dismiss` lists the kinds this event settles (RESOLVED_BY).
 */
export async function alertForOrder(deps: Deps, orderId: string, kind: AlertKind, dismiss: AlertKind[] = []): Promise<void> {
  try {
    const o = await deps.db.getOrder(orderId);
    if (o) await raiseAlert(deps, { orderId, kind, dedupeKey: `${kind}:${orderId}`, order: { number: o.number, plan: o.plan } });
  } catch {
    console.warn('alert_failed', kind);
  }
  // Its own guard: a failed raise must not leave the order's old alerts open (nothing else retries the dismiss).
  try {
    if (dismiss.length) await deps.db.dismissAlerts(orderId, dismiss);
  } catch {
    console.warn('alert_dismiss_failed', kind);
  }
}
