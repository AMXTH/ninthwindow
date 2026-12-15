import { quote, type PlanId, type PriceSettings } from './pricing.ts';
import type { Db } from './db.ts';

export const PLANS: readonly PlanId[] = ['basic', 'starter', 'two_weeks', 'thirty_days'];
/** The plans checkout sells. The old plans stay valid (PLANS) so existing orders keep working. */
export const SELLING_PLANS: readonly PlanId[] = ['basic'];
export const isSellingPlan = (v: unknown): v is PlanId => typeof v === 'string' && (SELLING_PLANS as readonly string[]).includes(v);
export const TIERS = ['founding', 'standard'] as const;
export const isPlan = (v: unknown): v is PlanId => typeof v === 'string' && (PLANS as readonly string[]).includes(v);
export const isTier = (v: unknown): v is (typeof TIERS)[number] => v === 'founding' || v === 'standard';

export const SITE = 'https://ninthwindow.app';
export const orderLink = (token: string) => `${SITE}/#order-${token}`;
/** The order page opening on How it works (the talk-through tutorial cards): the delivery email's second link. */
export const orderHowLink = (token: string) => `${SITE}/?how=1#order-${token}`;
/** The draft resume link (draft_saved email and the day-5 draft_reminder). */
export const resumeLink = (token: string) => `${SITE}/#resume-${token}`;
export const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
/** The business's time zone (the owner is on the East Coast). Every date and time a person reads is in it, labelled ET. */
export const TIME_ZONE = 'America/New_York';
const etParts = (d: Date, o: Intl.DateTimeFormatOptions) =>
  Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, ...o }).formatToParts(d).map((x) => [x.type, x.value]));
const valid = (iso: string | null | undefined) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

/** A day with its year, 'Thu 10 Dec 2026' (Eastern), for the brief PDF's date line. Client deadlines use `deadline`. Empty for no date. */
export function dayLine(iso: string | null | undefined): string {
  const d = valid(iso);
  if (!d) return '';
  const p = etParts(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  return `${p.weekday} ${p.day} ${p.month} ${p.year}`;
}

/** Today's date in Eastern time, YYYY-MM-DD (the owner's "today", e.g. for key dates). */
export function etToday(now: Date): string {
  const p = etParts(now, { year: 'numeric', month: '2-digit', day: '2-digit' });
  return `${p.year}-${p.month}-${p.day}`;
}

/**
 * A client's deadline (approve by, confirm your card by) for emails and texts: 'Wed 9 Dec, 9:00 pm ET'. Eastern time,
 * labelled, with the hour, so the client knows exactly when and sees the same time the owner sees on the Floor (UTC
 * would read a day late for US clients between 00:00 and 05:00 UTC). Empty for no date.
 */
export function deadline(iso: string | null | undefined): string {
  const d = valid(iso);
  if (!d) return '';
  const p = etParts(d, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
  return `${p.weekday} ${p.day} ${p.month}, ${p.hour}:${p.minute} ${String(p.dayPeriod).toLowerCase()} ET`;
}

const cents = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** Validates the settings.prices jsonb (owner-editable). Null when any amount is missing or not whole cents. */
export function readPrices(raw: unknown, foundingLimit: number): PriceSettings | null {
  const p = raw as Record<string, { fee?: unknown; preview?: unknown; plans?: Record<string, unknown> }> | null;
  if (!p || typeof p !== 'object') return null;
  for (const tier of TIERS) {
    const t = p[tier];
    if (!t || !cents(t.fee) || !cents(t.preview) || !t.plans) return null;
    for (const plan of PLANS) {
      const v = t.plans[plan];
      if (!cents(v) || v <= (t.fee as number)) return null;
    }
  }
  return { founding: p.founding as PriceSettings['founding'], standard: p.standard as PriceSettings['standard'], foundingLimit };
}

/**
 * The price of `plan` right now: one read of the settings row (owner-edited prices, founding limit, paid-order count)
 * through the shared `quote()`, the same rule as SQL next_tier() (founding while paid_orders_count < founding_limit).
 * checkout charges this and `prices` shows it, so the client always sees what it will be charged. Throws on bad settings.
 */
export async function quoteNow(db: Db): Promise<(plan: PlanId) => ReturnType<typeof quote>> {
  const pricing = await db.getPricing();
  const prices = readPrices(pricing.prices, pricing.foundingLimit);
  if (!prices) throw new Error('bad_prices');
  return (plan) => quote(plan, pricing.paidOrdersCount, prices);
}
