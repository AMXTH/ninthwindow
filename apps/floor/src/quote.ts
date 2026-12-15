// Copy of supabase/functions/_shared/quote.ts (the Floor can't import Deno code); quote.test.ts fails if they drift.
// Only the lines between the LOCAL markers differ: the Deno file imports these two helpers from orders.ts.
// --- LOCAL ---
const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const etToday = (now: Date): string => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}`;
};
// --- END LOCAL ---

export type QuoteInput = {
  claudeCents: number;
  hostingCents: number;
  hours: number;
  /** The base price, covering the first baseHours hours of the build (the full or the recommended version's pair). */
  baseCents: number;
  baseHours: number;
  rateCents: number;
  marginPct: number;
  creditCents: number;
};
/**
 * A priced quote. baseCents and baseHours are optional only because quotes frozen before the base price (Plan 4a's
 * first formula, hours x rate) have none; priceQuote always sets them.
 */
export type Quote = Omit<QuoteInput, 'baseCents' | 'baseHours'> & Partial<Pick<QuoteInput, 'baseCents' | 'baseHours'>> & {
  laborCents: number;
  subtotalCents: number;
  marginCents: number;
  totalCents: number;
  halfCents: number;
  pastLine: boolean;
};

/** Quotes over this many cents are refused by the Floor ("past our line"). */
export const PAST_LINE_CENTS = 100000;

/**
 * Path 2 price: (base + the hours past the base's hours x rate + Claude use + hosting) x (1 + margin), less the start
 * credit; total to the nearest dollar, first half up to the dollar.
 */
export function priceQuote(i: QuoteInput): Quote {
  const laborCents = i.baseCents + Math.round(Math.max(0, i.hours - i.baseHours) * i.rateCents);
  const subtotalCents = i.claudeCents + i.hostingCents + laborCents;
  const marginCents = Math.round((subtotalCents * i.marginPct) / 100);
  const totalCents = Math.round((subtotalCents + marginCents - i.creditCents) / 100) * 100;
  const halfCents = Math.ceil(totalCents / 2 / 100) * 100;
  return { ...i, laborCents, subtotalCents, marginCents, totalCents, halfCents, pastLine: totalCents > PAST_LINE_CENTS };
}

/** The Eastern date (YYYY-MM-DD) the job should finish: the queue ahead plus this job, at the owner's weekly hours. Never before tomorrow. */
export function etaDate(now: Date, hoursAhead: number, jobHours: number, weeklyHours: number): string {
  const days = Math.max(1, Math.ceil(((hoursAhead + jobHours) / weeklyHours) * 7));
  const [y, m, d] = etToday(now).split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** An hourly rate as the lines say it: whole dollars when whole ($25), else with cents ($25.50). */
const perHour = (cents: number) => (cents % 100 === 0 ? `$${cents / 100}` : usd(cents));

/** A quote frozen before the base price (no baseCents or baseHours). */
const isOld = (q: Quote) => typeof q.baseCents !== 'number' || typeof q.baseHours !== 'number';

/** The build lines: the base, then the hours past it (none within the base; "1 extra hour" for one). */
function buildLines(q: Quote & QuoteInput): string[] {
  const extra = Math.max(0, q.hours - q.baseHours);
  const extraCents = usd(q.laborCents - q.baseCents);
  return [
    `Build, ${q.baseHours === 1 ? 'first hour' : `first ${q.baseHours} hours`}: ${usd(q.baseCents)}`,
    ...(extra === 1 ? [`1 extra hour at ${perHour(q.rateCents)}: ${extraCents}`] : []),
    ...(extra > 0 && extra !== 1 ? [`Extra hours, ${extra} at ${perHour(q.rateCents)}: ${extraCents}`] : []),
  ];
}

/**
 * The quote's line items, in order, as the client reads them. A quote frozen before the base price keeps the wording
 * it was offered with (Claude build work, hosting, review and setup).
 */
export function quoteLines(q: Quote): string[] {
  const hosting = q.hostingCents > 0 ? [`Hosting: ${usd(q.hostingCents)}`] : [];
  const items = isOld(q)
    ? [`Claude build work: ${usd(q.claudeCents)}`, ...hosting, `Review and setup, ${q.hours} hours: ${usd(q.laborCents)}`]
    : [...buildLines(q as Quote & QuoteInput), `AI use: ${usd(q.claudeCents)}`, ...hosting];
  return [
    ...items,
    `Margin (${q.marginPct}%): ${usd(q.marginCents)}`,
    `Your ${usd(q.creditCents).replace('.00', '')} start, credited: −${usd(q.creditCents)}`,
    `Total: ${usd(q.totalCents)} (half to start, half at the halfway check)`,
  ];
}

/**
 * The do-it-yourself comparison under each quote, for a job of this many hours: an AI plan, the extra AI use a long
 * build can need ($2 to $5 an hour of our time), the client's own time (3 to 5 times our hours) and the sum.
 */
export function diyLines(hours: number): string[] {
  const lo = Math.round(hours * 2);
  const hi = Math.round(hours * 5);
  return [
    'AI plan: about $20 a month',
    `Extra AI usage when a build runs past a plan's limits: about $${lo}–$${hi}`,
    `Your time: about ${hours * 3}–${hours * 5} hours, more if you're new to this`,
    `About $${20 + lo}–$${20 + hi}, plus your time. The brief and the plan are yours either way.`,
  ];
}
