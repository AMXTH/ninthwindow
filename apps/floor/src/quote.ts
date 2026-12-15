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
  rateCents: number;
  marginPct: number;
  creditCents: number;
};
export type Quote = QuoteInput & {
  laborCents: number;
  subtotalCents: number;
  marginCents: number;
  totalCents: number;
  halfCents: number;
  pastLine: boolean;
};

/** Quotes over this many cents are refused by the Floor ("past our line"). */
export const PAST_LINE_CENTS = 100000;

/** Path 2 price: (Claude use + hosting + hours x rate) x (1 + margin), less the start credit; total to the nearest dollar, first half up to the dollar. */
export function priceQuote(i: QuoteInput): Quote {
  const laborCents = Math.round(i.hours * i.rateCents);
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

/** The quote's line items, in order, as the client reads them. */
export function quoteLines(q: Quote): string[] {
  return [
    `Claude build work: ${usd(q.claudeCents)}`,
    ...(q.hostingCents > 0 ? [`Hosting: ${usd(q.hostingCents)}`] : []),
    `Review and setup, ${q.hours} hours: ${usd(q.laborCents)}`,
    `Margin (${q.marginPct}%): ${usd(q.marginCents)}`,
    `Your ${usd(q.creditCents).replace('.00', '')} start, credited: −${usd(q.creditCents)}`,
    `Total: ${usd(q.totalCents)} (half to start, half when you're happy)`,
  ];
}

/** The comparison shown under each quote. */
export const diyLine = (hours: number): string =>
  `Doing it yourself: an AI plan at about $20 a month, plus an estimated ${hours * 3}–${hours * 5} hours of your own time.`;
