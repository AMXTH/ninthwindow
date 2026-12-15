export type PlanId = 'basic' | 'starter' | 'two_weeks' | 'thirty_days';
/** Each plan's name as the client and the owner read it. */
export const PLAN_NAME: Record<PlanId, string> = { basic: 'The $39 version', starter: 'Starter', two_weeks: '2 weeks', thirty_days: '30 days' };
/** All amounts in cents. */
export type PriceTable = { fee: number; /** The Clickable preview add-on, the same in both tiers. */ preview: number; plans: Record<PlanId, number> };
export type PriceSettings = { founding: PriceTable; standard: PriceTable; foundingLimit: number };

export const DEFAULT_PRICES: PriceSettings = {
  founding: { fee: 1500, preview: 2000, plans: { basic: 3900, starter: 4900, two_weeks: 9900, thirty_days: 14900 } },
  standard: { fee: 1500, preview: 2000, plans: { basic: 3900, starter: 7900, two_weeks: 14900, thirty_days: 19900 } },
  foundingLimit: 20,
};

/** Founding prices apply while paid orders so far < foundingLimit (the 20th paid order is the last). */
export function quote(
  plan: PlanId,
  paidOrdersCount: number,
  s: PriceSettings,
): { tier: 'founding' | 'standard'; fee: number; total: number; hold: number; preview: number } {
  const tier = paidOrdersCount < s.foundingLimit ? 'founding' : 'standard';
  const table = s[tier];
  const total = table.plans[plan];
  return { tier, fee: table.fee, total, hold: total - table.fee, preview: table.preview };
}
