import { dayLine } from './orders.ts';
import { diyLines, type Quote, quoteLines } from './quote.ts';

/** Which quoted option a brief offers: the client's whole idea (a trimmed idea) or the brief plus our suggestions (an idea that fits). */
export type QuoteKind = 'full' | 'recommended';
/** The quote frozen on a path2_jobs row: the price, plus its kind and the items it lists (headline features or suggestions). */
export type Path2Quote = Quote & { kind: QuoteKind; items: string[] };
/** The $24 start, credited against a Path 2 quote. */
export const START_CREDIT_CENTS = 2400;

/** What a brief's Path 2 card shows (email and PDF): the title per kind, the items, then the quote lines, the do-it-yourself comparison and the finish date. */
export type OfferCard = { title: string; items: string[]; lines: string[] };

/** The card for a quote and its estimated finish (YYYY-MM-DD, an Eastern date). */
export function offerCard(q: Path2Quote, eta: string): OfferCard {
  return {
    title: q.kind === 'recommended' ? 'The recommended version' : 'The full version',
    items: q.items,
    // noon UTC is the same day in Eastern time, so the date reads as stored
    lines: [...quoteLines(q), 'Doing it yourself:', ...diyLines(q.hours), `Estimated finish: ${dayLine(`${eta}T12:00:00Z`)}`],
  };
}
