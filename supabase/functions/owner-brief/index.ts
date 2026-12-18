import { endpoint, json, readJson } from '../_shared/http.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { requireOwner } from '../_shared/owner.ts';
import { MAX_BRIEF_CHARS } from '../_shared/markdown.ts';
import { MAX_BUILD_PLAN_CHARS, MAX_ESTIMATE_HOURS, MAX_SUGGESTION, oneLine } from '../_shared/briefDraft.ts';
import { MAX_QUOTE_ITEMS as MAX_ITEMS, previewBrief, type QuoteBody, sendBrief } from '../_shared/sendBrief.ts';

const MAX_PDF = 8 * 1024 * 1024;
/** An 8 MB PDF as base64, plus room for the rest of the JSON. */
const MAX_REQUEST = 12 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** A quote's Claude use or hosting: whole cents, at most $10,000. */
const MAX_COST_CENTS = 1_000_000;

/** The owner's quote from the body: hours (more than 0, at most 60), Claude use and hosting in whole cents, an optional kind
 * and items (at most 10, each one line of at most 120 characters once its whitespace and newlines are collapsed to single
 * spaces; blank ones dropped). Null when anything is off. */
function readQuote(v: unknown): QuoteBody | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { hours, claudeCents, hostingCents, kind, items } = v as Record<string, unknown>;
  const cost = (c: unknown): c is number => typeof c === 'number' && Number.isSafeInteger(c) && c >= 0 && c <= MAX_COST_CENTS;
  if (typeof hours !== 'number' || !Number.isFinite(hours) || hours <= 0 || hours > MAX_ESTIMATE_HOURS) return null;
  if (!cost(claudeCents) || !cost(hostingCents)) return null;
  if (kind !== undefined && kind !== 'full' && kind !== 'recommended') return null;
  if (items !== undefined && (!Array.isArray(items) || items.length > MAX_ITEMS
    || !items.every((i) => typeof i === 'string' && oneLine(i).length <= MAX_SUGGESTION))) return null;
  return {
    hours, claudeCents, hostingCents, ...(kind ? { kind } : {}),
    ...(items ? { items: (items as string[]).map(oneLine).filter(Boolean) } : {}),
  };
}

/** Bytes as base64, in chunks (a designed PDF runs to megabytes: one spread call would overflow the stack). */
function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** The uploaded PDF's bytes, or null when it is not base64, over 8 MB, or does not start with %PDF-. */
function decodePdf(s: string): Uint8Array | null {
  if (s.length % 4 !== 0 || s.length > Math.ceil(MAX_PDF / 3) * 4 || !BASE64.test(s)) return null;
  let bin: string;
  try {
    bin = atob(s);
  } catch {
    return null;
  }
  if (bin.length > MAX_PDF || !bin.startsWith('%PDF-')) return null;
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/**
 * POST { orderId, expectedVersion, markdown? | pdfBase64?, force?, draftId?, buildPlan?, withoutPreview?, quote? }
 *   -> { outcome, version, changes, emailed, texted, planSaved? }.
 * The owner sends the first brief or an update. Exactly one of markdown (pasted, made into a PDF here) or pdfBase64
 * (an uploaded PDF, stored and attached as it is). Each attempt's PDF gets its own object,
 * briefs/<orderId>/v<expectedVersion+1>-<uuid>.pdf; send_brief then counts the version once (Review Focus 2) and an
 * attempt it refuses has its object deleted, so brief_path always holds the PDF that was emailed:
 *   400 bad_request   a body that is not exactly that
 *   404 not_found     no such order
 *   409 stale         the order is past expectedVersion ({ version } is where it is): sent from another tap or device
 *   409 limit         all 3 changes used: the owner may confirm and send again with force (not counted)
 *   409 wrong_stage / not_paid
 * Then the client gets brief_ready or brief_updated with the PDF attached, a text when they opted in, and the
 * order's new-order and brief-due alerts are dismissed. On an expired hold the email offers the second chance (above). A failed email or text never fails the call: emailed or
 * texted is false. Never charges or touches the hold. Logs reason codes only.
 * Plan 3a-3: draftId is the draft the brief came from (send_brief records it only for a draft of this order); a text
 * send without one follows the draft of the order's latest brief (sendBrief, 2026-12-18), so an update stays designed. buildPlan
 * (at most 20,000 characters; blank clears it) is saved with set_build_plan once the send succeeded (R4); planSaved says
 * whether it was. A Clickable preview order with no ok sketch, not yet sent without one, is 409 no_preview unless
 * withoutPreview is true; then it sends, the $20 is owed and "Refund the $20 in Stripe: #<n>" rings. An ok sketch puts
 * "Tap through your preview" in the email. Sending also dismisses the order's draft_ready and draft_failed alerts.
 * Plan 4a: quote { hours, claudeCents, hostingCents, kind?, items? } is the Path 2 quote sent with the brief, for plan
 * 'basic' only (on an old plan it is ignored: no card, and an 'offered' job is cancelled). With it and
 * Path 2 not paused, it is priced at today's rate and margin less the $24 start (priceQuote), 400 bad_quote when the
 * total is under $2 and 400 past_line over $1,000 (nothing sent); its finish date counts the hours of the jobs ahead
 * (etaDate). kind defaults from the draft's fit (trimmed: full, fits: recommended), items from the draft's suggestions
 * for a recommended version. Once sent, it is frozen on the order's job (offer_path2: an 'offered' job is replaced, a job
 * past 'offered' never), and the email and a Markdown brief's PDF carry its card (title, items, quote lines, the
 * do-it-yourself comparison, the estimated finish). An uploaded PDF is attached as it is, so it carries no quote card
 * (the email still does). Without a quote, or paused: no card, and an 'offered' job is cancelled. A job past 'offered'
 * (the client already chose) keeps its quote, and the card shows that frozen quote. Quote items are one line each:
 * whitespace and newlines inside an item collapse to single spaces before the 120-character check.
 * A failed quote save or cancel never fails the send: the owner gets a `stuck` alert ("quote not saved", "quote not
 * saved: job already chosen" or "offer not cancelled").
 * Plan 4a Task 6b: the send itself is _shared/sendBrief.ts, shared with the brief auto-send (hourly, job brief-auto).
 * Preview PDF (the brief is paramount, 2026-12-18): `preview: true` with markdown (the same body as a text send; a
 * pdfBase64 is 400 bad_request: an uploaded PDF is the owner's own file) -> 200 { pdfBase64, designed, plainWhy? }:
 * the PDF this send would make now (previewBrief: the same draft fallback, quote card and designed-or-plain choice;
 * plainWhy is the PlainWhy code when it would go plain). It saves, uploads and sends nothing and uses none of the 3
 * changes; expectedVersion may be left out and is never stale; force and withoutPreview are checked but play no part
 * (no no_preview). Errors as a send: 404 not_found, 409 wrong_stage / not_paid, 400 bad_quote / past_line.
 */
export function makeHandler(deps: Deps) {
  return endpoint('owner-brief', async (req, origin) => {
    const owner = await requireOwner(deps, req, origin);
    if (owner instanceof Response) return owner;

    const bad = () => json({ error: 'bad_request' }, 400, origin);
    const b = await readJson(req, MAX_REQUEST);
    if (!b || typeof b.orderId !== 'string' || !UUID.test(b.orderId)) return bad();
    const { orderId, expectedVersion, markdown, pdfBase64, force, draftId, buildPlan, withoutPreview, preview } = b;
    if (preview !== undefined && typeof preview !== 'boolean') return bad();
    const previewing = preview === true;
    if (!(previewing && expectedVersion === undefined)
      && (typeof expectedVersion !== 'number' || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0)) return bad();
    if (previewing && pdfBase64 !== undefined) return bad();
    if (force !== undefined && typeof force !== 'boolean') return bad();
    if (draftId !== undefined && (typeof draftId !== 'number' || !Number.isSafeInteger(draftId) || draftId < 1)) return bad();
    if (buildPlan !== undefined && (typeof buildPlan !== 'string' || buildPlan.length > MAX_BUILD_PLAN_CHARS)) return bad();
    if (withoutPreview !== undefined && typeof withoutPreview !== 'boolean') return bad();
    const quoteBody = b.quote === undefined ? null : readQuote(b.quote);
    if (b.quote !== undefined && !quoteBody) return bad();
    if ((markdown === undefined) === (pdfBase64 === undefined)) return bad();
    let md: string | null = null;
    let uploaded: Uint8Array | null = null;
    if (markdown !== undefined) {
      if (typeof markdown !== 'string' || markdown.trim() === '' || markdown.length > MAX_BRIEF_CHARS) return bad();
      md = markdown;
    } else {
      uploaded = typeof pdfBase64 === 'string' ? decodePdf(pdfBase64) : null;
      if (!uploaded) return bad();
    }

    if (previewing) {
      const p = await previewBrief(deps, { orderId, markdown: md!, draftId: (draftId as number | undefined) ?? null, quote: quoteBody });
      if (!p.ok) {
        if (p.error === 'not_found') return json({ error: 'not_found' }, 404, origin);
        return json({ error: p.error }, p.error === 'bad_quote' || p.error === 'past_line' ? 400 : 409, origin);
      }
      return json({ pdfBase64: toBase64(p.pdf), designed: p.designed, ...(p.plainWhy ? { plainWhy: p.plainWhy } : {}) }, 200, origin);
    }
    const r = await sendBrief(deps, {
      orderId, expectedVersion: expectedVersion as number, markdown: md, uploaded, force: force === true, draftId: (draftId as number | undefined) ?? null,
      ...(typeof buildPlan === 'string' ? { buildPlan } : {}), withoutPreview: withoutPreview === true, quote: quoteBody,
    });
    if (!r.ok) {
      if (r.error === 'stale') return json({ error: 'stale', version: r.version }, 409, origin);
      if (r.error === 'not_found') return json({ error: 'not_found' }, 404, origin);
      return json({ error: r.error }, r.error === 'bad_quote' || r.error === 'past_line' ? 400 : 409, origin);
    }
    return json({
      outcome: r.outcome, version: r.version, changes: r.changes, emailed: r.emailed, texted: r.texted,
      ...(r.planSaved === undefined ? {} : { planSaved: r.planSaved }),
    }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
