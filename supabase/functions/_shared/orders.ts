import { quote, type PlanId, type PriceSettings } from './pricing.ts';
import type { Db } from './db.ts';

export const PLANS: readonly PlanId[] = ['starter', 'two_weeks', 'thirty_days'];
export const TIERS = ['founding', 'standard'] as const;
export const isPlan = (v: unknown): v is PlanId => typeof v === 'string' && (PLANS as readonly string[]).includes(v);
export const isTier = (v: unknown): v is (typeof TIERS)[number] => v === 'founding' || v === 'standard';

export const SITE = 'https://ninthwindow.app';
export const orderLink = (token: string) => `${SITE}/#order-${token}`;
/** The draft resume link (draft_saved email and the day-5 draft_reminder). */
export const resumeLink = (token: string) => `${SITE}/#resume-${token}`;
export const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
/** A short date for client emails, 'Thu 10 Dec' (UTC). Empty for no date. */
export function shortDate(iso: string | null | undefined): string {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  const part = (o: Intl.DateTimeFormatOptions) => d.toLocaleDateString('en-US', { timeZone: 'UTC', ...o });
  return `${part({ weekday: 'short' })} ${part({ day: 'numeric' })} ${part({ month: 'short' })}`;
}

const cents = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** Validates the settings.prices jsonb (owner-editable). Null when any amount is missing or not whole cents. */
export function readPrices(raw: unknown, foundingLimit: number): PriceSettings | null {
  const p = raw as Record<string, { fee?: unknown; plans?: Record<string, unknown> }> | null;
  if (!p || typeof p !== 'object') return null;
  for (const tier of TIERS) {
    const t = p[tier];
    if (!t || !cents(t.fee) || !t.plans) return null;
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
