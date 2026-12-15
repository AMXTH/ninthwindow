import { useId } from 'react';
import type { BriefDraft, OwnerPath2, Path2Settings } from '../api.ts';
import { priceQuote, quoteLines, type Quote } from '../quote.ts';

/** The $24 start, credited against a Path 2 quote (offer.ts START_CREDIT_CENTS). */
const START_CREDIT_CENTS = 2400;
/** owner-brief's limits on a quote (readQuote): hours over 0 to 60, costs up to $10,000, at most 10 items of 120 characters. */
const MAX_HOURS = 60;
const MAX_COST_DOLLARS = 10_000;
const MAX_ITEMS = 10;
const MAX_ITEM = 120;
/** owner-brief refuses a total under $2 (sendBrief MIN_TOTAL_CENTS: bad_quote). */
const MIN_TOTAL_CENTS = 200;
/** Hours when the draft gives no estimate. */
const DEFAULT_HOURS = 6;
const DEFAULT_CLAUDE_DOLLARS = 15;

const LATER_RE = /^#{1,6}\s*Later, if you want it\s*$/;
const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * The bullets of a brief's "Later, if you want it" section (up to the next heading), one line each (an indented
 * continuation joins its bullet), as briefDraft.ts laterItems reads them for the auto-send: at most 10, and one past 120
 * characters is cut with an ellipsis so the prefill always passes owner-brief's check. [] when there is none.
 */
export function laterItems(md: string): string[] {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((l) => LATER_RE.test(l));
  if (start < 0) return [];
  const items: string[] = [];
  let open = false;
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line)) break;
    const m = BULLET.exec(line);
    if (m) {
      items.push(m[1]!);
      open = true;
    } else if (open && /^\s+\S/.test(line)) items[items.length - 1] += ` ${line}`;
    else open = false;
  }
  return items.map(oneLine).filter(Boolean).slice(0, MAX_ITEMS)
    .map((x) => (x.length > MAX_ITEM ? `${x.slice(0, MAX_ITEM - 1).trimEnd()}…` : x));
}

/** The fold's fields as typed (dollars and hours as text, the items one per line). */
export type QuoteFields = { hours: string; claude: string; hosting: string; items: string };
/** What owner-brief takes as `quote`. */
export type QuoteBody = { hours: number; claudeCents: number; hostingCents: number; kind: 'full' | 'recommended'; items: string[] };

/** The quote's kind follows the draft's fit, as owner-brief's server default does: 'fits' gets the recommended version, else full. */
export const kindOf = (d: BriefDraft | null | undefined): 'full' | 'recommended' => (d?.fit === 'fits' ? 'recommended' : 'full');

/**
 * The fields prefilled from a draft: its hours estimate (else 6), $15 Claude use, no hosting, and its items by kind. A
 * quote already offered with an earlier brief (same kind) is kept instead, so a brief update sends what the client read.
 */
export function fieldsFrom(d: BriefDraft | null | undefined, offered?: OwnerPath2 | null): QuoteFields {
  if (offered && offered.state === 'offered' && offered.kind === kindOf(d)) {
    return {
      hours: String(offered.hours), claude: String(offered.claudeCents / 100), hosting: String(offered.hostingCents / 100),
      items: offered.items.join('\n'),
    };
  }
  const items = kindOf(d) === 'recommended' ? (d?.suggestions ?? []) : laterItems(d?.brief ?? '');
  return { hours: String(d?.estimateHours ?? DEFAULT_HOURS), claude: String(DEFAULT_CLAUDE_DOLLARS), hosting: '0', items: items.join('\n') };
}

type PriceSettings = Pick<Path2Settings, 'rateCents' | 'marginPct' | 'baseCents' | 'baseHours' | 'recBaseCents' | 'recBaseHours'>;

/** The base price and the hours it covers for a quote of this kind (the full or the recommended version's pair). */
export const baseOf = (kind: 'full' | 'recommended', s: PriceSettings) =>
  kind === 'recommended' ? { baseCents: s.recBaseCents, baseHours: s.recBaseHours } : { baseCents: s.baseCents, baseHours: s.baseHours };

/** "$150 covers the first 5 hours, then $25 an hour; 5% margin, less the $24 start." */
function pricedAt(kind: 'full' | 'recommended', s: PriceSettings): string {
  const { baseCents, baseHours } = baseOf(kind, s);
  const covers = baseHours === 1 ? 'the first hour' : `the first ${baseHours} hours`;
  return `$${baseCents / 100} covers ${covers}, then $${s.rateCents / 100} an hour; ${s.marginPct}% margin, less the $24 start.`;
}

const dollarsToCents = (s: string) => {
  const n = Number(s.trim());
  return s.trim() !== '' && Number.isFinite(n) && n >= 0 && n <= MAX_COST_DOLLARS ? Math.round(n * 100) : null;
};

/**
 * The quote as it stands: the body to send, the priced quote, or why it can't go (`problem`, plain words; `pastLine` is
 * its own case: over $1,000 is refused).
 */
export function readFields(f: QuoteFields, kind: 'full' | 'recommended', s: PriceSettings):
  { body: QuoteBody | null; priced: Quote | null; problem: string | null } {
  const hours = Number(f.hours.trim());
  const claudeCents = dollarsToCents(f.claude);
  const hostingCents = dollarsToCents(f.hosting);
  const items = f.items.split('\n').map(oneLine).filter(Boolean);
  if (f.hours.trim() === '' || !Number.isFinite(hours) || hours <= 0 || hours > MAX_HOURS) {
    return { body: null, priced: null, problem: `Hours: more than 0, at most ${MAX_HOURS}.` };
  }
  if (claudeCents === null || hostingCents === null) return { body: null, priced: null, problem: 'Costs: dollars from 0 to 10,000.' };
  const priced = priceQuote({
    claudeCents, hostingCents, hours, ...baseOf(kind, s), rateCents: s.rateCents, marginPct: s.marginPct, creditCents: START_CREDIT_CENTS,
  });
  if (items.length > MAX_ITEMS) return { body: null, priced, problem: `Items: at most ${MAX_ITEMS} lines (you have ${items.length}).` };
  const long = items.findIndex((i) => i.length > MAX_ITEM);
  if (long >= 0) {
    return { body: null, priced, problem: `Items: line ${long + 1} is ${items[long]!.length} characters; shorten it to ${MAX_ITEM}.` };
  }
  if (priced.totalCents < MIN_TOTAL_CENTS) return { body: null, priced, problem: 'The total must be at least $2.' };
  if (priced.pastLine) return { body: null, priced, problem: 'Past our line' };
  return { body: { hours, claudeCents, hostingCents, kind, items }, priced, problem: null };
}

/**
 * Which way the fold goes: priced and sent, paused, or kept (the client already chose; its quote is frozen). 'none' (no
 * fold, no quote sent) without settings or for an order on an old plan: Path 2 is only for plan 'basic', the $39 start.
 */
export type FoldMode = 'quote' | 'paused' | 'kept' | 'none';
export const foldMode = (settings: Path2Settings | undefined, job: OwnerPath2 | null | undefined, plan: string): FoldMode =>
  !settings || plan !== 'basic' ? 'none'
    : job && job.state !== 'offered' && job.state !== 'cancelled' ? 'kept' : settings.paused ? 'paused' : 'quote';

/**
 * The brief composer's "Full version quote" fold (or "Recommended version quote" for an idea that fits): hours, Claude
 * use and hosting in dollars, the items one per line, and the live total at today's base (by kind), rate and margin
 * (priceQuote). Past
 * $1,000 it says "Past our line" (the composer turns Send off). Paused: "Full-version offers are paused", nothing to fill
 * in. A job the client already chose keeps its frozen quote.
 */
export function QuoteFold({ mode, kind, fields, onFields, settings }: {
  mode: FoldMode; kind: 'full' | 'recommended'; fields: QuoteFields; onFields: (f: QuoteFields) => void;
  settings: Path2Settings | undefined;
}) {
  const ids = { hours: useId(), claude: useId(), hosting: useId(), items: useId() };
  if (mode === 'none' || !settings) return null;
  const title = kind === 'recommended' ? 'Recommended version quote' : 'Full version quote';
  const read = readFields(fields, kind, settings);
  const set = (k: keyof QuoteFields) => (e: { target: { value: string } }) => onFields({ ...fields, [k]: e.target.value });
  return (
    <details className="fl-quote" open>
      <summary className="nw-label">{title}</summary>
      {mode === 'paused' && <p className="nw-sm">Full-version offers are paused (Settings). The brief goes without a quote.</p>}
      {mode === 'kept' && <p className="nw-sm">The client chose the full version: its quote is kept as it was sent.</p>}
      {mode === 'quote' && (
        <>
              <div className="fl-quote__row">
                <div>
                  <label className="nw-label" htmlFor={ids.hours}>Hours</label>
                  <input id={ids.hours} className="nw-field fl-hours" type="number" inputMode="decimal" min={0.5} max={MAX_HOURS} step={0.5}
                    value={fields.hours} onChange={set('hours')} />
                </div>
                <div>
                  <label className="nw-label" htmlFor={ids.claude}>Claude use ($)</label>
                  <input id={ids.claude} className="nw-field fl-hours" type="number" inputMode="decimal" min={0} step={1}
                    value={fields.claude} onChange={set('claude')} />
                </div>
                <div>
                  <label className="nw-label" htmlFor={ids.hosting}>Hosting ($)</label>
                  <input id={ids.hosting} className="nw-field fl-hours" type="number" inputMode="decimal" min={0} step={1}
                    value={fields.hosting} onChange={set('hosting')} />
                </div>
              </div>
              <label className="nw-label" htmlFor={ids.items}>Items (one per line: what the client gets)</label>
              <textarea id={ids.items} className="nw-field fl-quote__items" value={fields.items} onChange={set('items')} />
              {read.priced && (
                <ul className="fl-plain fl-quote__lines" aria-label="The quote">
                  {quoteLines(read.priced).map((l) => <li key={l} className={l.startsWith('Total:') ? 'fl-quote__total' : undefined}>{l}</li>)}
                </ul>
              )}
              <p className="nw-sm">{pricedAt(kind, settings)}</p>
              {read.problem && <p className="nw-error" role="alert">{read.problem}</p>}
        </>
      )}
    </details>
  );
}
