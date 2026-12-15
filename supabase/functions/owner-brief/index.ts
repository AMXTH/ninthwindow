import { endpoint, json, readJson } from '../_shared/http.ts';
import { dbFromEnv, type Deps, type OrderRow } from '../_shared/db.ts';
import { etaDate, priceQuote } from '../_shared/quote.ts';
import { offerCard, type OfferCard, type Path2Quote, type QuoteKind, START_CREDIT_CENTS } from '../_shared/offer.ts';
import { requireOwner } from '../_shared/owner.ts';
import { MAX_BRIEF_CHARS } from '../_shared/markdown.ts';
import { briefPdf } from '../_shared/briefPdf.ts';
import { offerVars, sendEmail } from '../_shared/email.ts';
import { sendText, textBody } from '../_shared/sms.ts';
import { raiseAlert, RESOLVED_BY } from '../_shared/alerts.ts';
import { hasTokenSecret, orderToken } from '../_shared/orderToken.ts';
import { dayLine, deadline, orderLink } from '../_shared/orders.ts';
import { MAX_BUILD_PLAN_CHARS, MAX_ESTIMATE_HOURS, MAX_SUGGESTION } from '../_shared/briefDraft.ts';

const MAX_PDF = 8 * 1024 * 1024;
/** An 8 MB PDF as base64, plus room for the rest of the JSON. */
const MAX_REQUEST = 12 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** A quote's Claude use or hosting: whole cents, at most $10,000. */
const MAX_COST_CENTS = 1_000_000;
const MAX_ITEMS = 10;
type QuoteBody = { hours: number; claudeCents: number; hostingCents: number; kind?: QuoteKind; items?: string[] };

/** The owner's quote from the body: hours (more than 0, at most 60), Claude use and hosting in whole cents, an optional kind
 * and items (at most 10, each at most 120 characters; blank ones dropped). Null when anything is off. */
function readQuote(v: unknown): QuoteBody | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { hours, claudeCents, hostingCents, kind, items } = v as Record<string, unknown>;
  const cost = (c: unknown): c is number => typeof c === 'number' && Number.isSafeInteger(c) && c >= 0 && c <= MAX_COST_CENTS;
  if (typeof hours !== 'number' || !Number.isFinite(hours) || hours <= 0 || hours > MAX_ESTIMATE_HOURS) return null;
  if (!cost(claudeCents) || !cost(hostingCents)) return null;
  if (kind !== undefined && kind !== 'full' && kind !== 'recommended') return null;
  if (items !== undefined && (!Array.isArray(items) || items.length > MAX_ITEMS
    || !items.every((i) => typeof i === 'string' && i.trim().length <= MAX_SUGGESTION))) return null;
  return {
    hours, claudeCents, hostingCents, ...(kind ? { kind } : {}),
    ...(items ? { items: (items as string[]).map((i) => i.trim()).filter(Boolean) } : {}),
  };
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

async function link(deps: Deps, o: OrderRow): Promise<string | null> {
  const secret = deps.env('ORDER_TOKEN_SECRET');
  if (!hasTokenSecret(secret) || !o.stripe_session_id) return null;
  return orderLink(await orderToken(secret, o.stripe_session_id));
}

/**
 * Spec §13, stage submitted rule: a hold that ran out before the first brief gets its second chance when the brief is
 * sent (open_second_chance, now that the stage is brief), so the email can offer Confirm your card by its end. An update
 * repeats the offer while that window is open and unused. Returns the window's end, or null when there is none to offer.
 * If the window cannot be opened the order would never close, so the owner gets a `stuck` alert (second chance not opened).
 */
async function secondChance(deps: Deps, o: OrderRow, first: boolean, now: Date): Promise<string | null> {
  if (o.payment_state !== 'hold_expired') return null;
  if (first) {
    const until = await deps.db.openSecondChance(o.id).catch(() => null);
    if (until === null && !o.second_chance_until) {
      // The brief went out but the hold has no window: the hourly job would never close the order. Tell the owner (R20).
      console.error('owner_brief_second_chance_failed');
      await raiseAlert(deps, {
        orderId: o.id, kind: 'stuck', dedupeKey: `second_chance_open:${o.id}`, order: { number: o.number, plan: o.plan },
        extra: 'second chance not opened',
      }).catch(() => console.warn('alert_failed', 'stuck'));
    }
    return until;
  }
  return !o.second_chance_used && o.second_chance_until && new Date(o.second_chance_until) > now ? o.second_chance_until : null;
}

/**
 * The brief went out without the Clickable preview the client paid for: the $20 is owed (set_preview_refund) and the
 * owner gets "Refund the $20 in Stripe: #<n>" (Done records it as refunded, in owner-alerts). Never throws.
 */
async function previewOwed(deps: Deps, o: OrderRow): Promise<void> {
  try {
    if (!(await deps.db.setPreviewRefund(o.id, 'owed'))) return;
    await raiseAlert(deps, {
      orderId: o.id, kind: 'preview_refund', dedupeKey: `preview_refund:${o.id}`, order: { number: o.number, plan: o.plan },
      title: `Refund the $20 in Stripe: #${o.number}`,
    });
  } catch {
    console.error('owner_brief_preview_refund_failed');
  }
}

/**
 * Freezes the quote on the order's job, with the brief just sent. A failure never fails the send (the brief is out), but
 * the client would read a quote the order page cannot take: the owner gets a `stuck` alert (quote not saved). Never throws.
 */
async function offerPath2(deps: Deps, o: OrderRow, version: number | null, offer: { quote: Path2Quote; eta: string }): Promise<void> {
  try {
    const brief = (await deps.db.listBriefs(o.id)).find((x) => x.version === version);
    if (!brief) throw new Error('no_brief');
    await deps.db.offerPath2(o.id, brief.id, offer.quote, offer.eta);
  } catch {
    console.error('owner_brief_offer_failed');
    await raiseAlert(deps, {
      orderId: o.id, kind: 'stuck', dedupeKey: `path2_offer:${o.id}:${version ?? 0}`, order: { number: o.number, plan: o.plan },
      extra: 'quote not saved',
    }).catch(() => console.warn('alert_failed', 'stuck'));
  }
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
 * Plan 3a-3: draftId is the draft the brief came from (send_brief records it only for a draft of this order). buildPlan
 * (at most 20,000 characters; blank clears it) is saved with set_build_plan once the send succeeded (R4); planSaved says
 * whether it was. A Clickable preview order with no ok sketch, not yet sent without one, is 409 no_preview unless
 * withoutPreview is true; then it sends, the $20 is owed and "Refund the $20 in Stripe: #<n>" rings. An ok sketch puts
 * "Tap through your preview" in the email. Sending also dismisses the order's draft_ready and draft_failed alerts.
 * Plan 4a: quote { hours, claudeCents, hostingCents, kind?, items? } is the Path 2 quote sent with the brief. With it and
 * Path 2 not paused, it is priced at today's rate and margin less the $24 start (priceQuote), 400 bad_quote when the
 * total is $0 or less and 400 past_line over $1,000 (nothing sent); its finish date counts the hours of the jobs ahead
 * (etaDate). kind defaults from the draft's fit (trimmed: full, fits: recommended), items from the draft's suggestions
 * for a recommended version. Once sent, it is frozen on the order's job (offer_path2: an 'offered' job is replaced, a job
 * past 'offered' never), and the email and a Markdown brief's PDF carry its card (title, items, quote lines, the
 * do-it-yourself comparison, the estimated finish). Without a quote, or paused: no card, and an 'offered' job is
 * cancelled. A job past 'offered' (the client already chose) keeps its quote, and the card shows that frozen quote.
 */
export function makeHandler(deps: Deps) {
  return endpoint('owner-brief', async (req, origin) => {
    const owner = await requireOwner(deps, req, origin);
    if (owner instanceof Response) return owner;

    const bad = () => json({ error: 'bad_request' }, 400, origin);
    const b = await readJson(req, MAX_REQUEST);
    if (!b || typeof b.orderId !== 'string' || !UUID.test(b.orderId)) return bad();
    const { orderId, expectedVersion, markdown, pdfBase64, force, draftId, buildPlan, withoutPreview } = b;
    if (typeof expectedVersion !== 'number' || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0) return bad();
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

    const o = await deps.db.getOrder(orderId);
    if (!o) return json({ error: 'not_found' }, 404, origin);
    // Refuse what send_brief would refuse before uploading anything (send_brief stays the authority, under its lock).
    if ((o.brief_version ?? 0) !== expectedVersion) return json({ error: 'stale', version: o.brief_version ?? 0 }, 409, origin);
    if (!['submitted', 'brief'].includes(o.stage)) return json({ error: 'wrong_stage' }, 409, origin);
    if (!['held', 'hold_failed', 'hold_expired'].includes(o.payment_state ?? '')) return json({ error: 'not_paid' }, 409, origin);
    // The Clickable preview (plan 3a-3 §5): bought, no ok sketch, and the owner has not chosen yet -> "Send without the preview?"
    const noSketch = o.add_preview === true && !o.sketch_url && !o.preview_refund;
    if (noSketch && withoutPreview !== true) return json({ error: 'no_preview' }, 409, origin);

    const now = deps.now();
    // The Path 2 quote: a job the client already chose keeps its frozen quote; otherwise price the owner's quote now.
    const job = await deps.db.path2Job(o.id);
    const frozen = job && job.state !== 'offered' && job.state !== 'cancelled' ? job : null;
    let offer: { quote: Path2Quote; eta: string } | null = null;
    if (!frozen && quoteBody) {
      const settings = await deps.db.getOwnerSettings();
      if (!settings.path2.paused) {
        const draft = typeof draftId === 'number' ? await deps.db.getBriefDraft(draftId) : null;
        const mine = draft && draft.order_id === o.id ? draft : null;
        const kind: QuoteKind = quoteBody.kind ?? (mine?.fit === 'fits' ? 'recommended' : 'full');
        const items = quoteBody.items ?? (kind === 'recommended' ? mine?.suggestions ?? [] : []);
        const priced = priceQuote({
          claudeCents: quoteBody.claudeCents, hostingCents: quoteBody.hostingCents, hours: quoteBody.hours,
          rateCents: settings.path2.rateCents, marginPct: settings.path2.marginPct, creditCents: START_CREDIT_CENTS,
        });
        if (priced.totalCents <= 0) return json({ error: 'bad_quote' }, 400, origin);
        if (priced.pastLine) return json({ error: 'past_line' }, 400, origin);
        const eta = etaDate(now, await deps.db.path2HoursAhead(), priced.hours, settings.path2.weeklyHours);
        offer = { quote: { ...priced, kind, items }, eta };
      }
    }
    const card: OfferCard | null = offer
      ? offerCard(offer.quote, offer.eta)
      : frozen?.eta ? offerCard(frozen.quote, frozen.eta) : null;
    const pdf = uploaded ?? await briefPdf(md!, {
      number: o.number, firstName: o.first_name, date: dayLine(now.toISOString()), offer: card,
    });
    // Each attempt has its own object, so a losing attempt can never replace the winner's PDF.
    const pdfPath = `${o.id}/v${expectedVersion + 1}-${crypto.randomUUID()}.pdf`;
    await deps.db.uploadBriefPdf(pdfPath, pdf);

    const r = await deps.db.sendBrief({
      orderId: o.id, expectedVersion, markdown: md, pdfPath, force: force === true, draftId: (draftId as number | undefined) ?? null,
    });
    if (r.outcome !== 'sent' && r.outcome !== 'updated') {
      await deps.db.deleteBriefObject(pdfPath).catch(() => console.error('owner_brief_cleanup_failed'));
    }
    if (r.outcome === 'stale') return json({ error: 'stale', version: r.version }, 409, origin);
    if (r.outcome === 'not_found') return json({ error: 'not_found' }, 404, origin);
    if (r.outcome !== 'sent' && r.outcome !== 'updated') return json({ error: r.outcome }, 409, origin);
    const changes = r.changes ?? 0;
    // R4: the build plan box is saved with the send, so the Build panel starts filled. A failure never fails the send.
    let planSaved: boolean | undefined;
    if (typeof buildPlan === 'string') {
      planSaved = await deps.db.setBuildPlan(o.id, buildPlan.trim() === '' ? null : buildPlan).catch(() => false);
      if (!planSaved) console.error('owner_brief_plan_failed');
    }
    if (noSketch) await previewOwed(deps, o);
    if (offer) await offerPath2(deps, o, r.version, offer);
    else if (!frozen) await deps.db.cancelPath2Offer(o.id).catch(() => console.error('owner_brief_cancel_offer_failed'));

    const url = await link(deps, o);
    if (!url) console.error('owner_brief_no_link');
    // The approve-by date is the hold's end, shown only while the hold is active.
    const holdActive = o.payment_state === 'held' && !!o.hold_expires_at && new Date(o.hold_expires_at) > now;
    const until = await secondChance(deps, o, r.outcome === 'sent', now);
    let emailed = false;
    // 10 s, as the alert emails: a hung Resend must not hold the owner's send (a timeout is emailed:false).
    const timed = ((u: string, i: RequestInit = {}) => deps.fetch(u, { ...i, signal: AbortSignal.timeout(10_000) })) as typeof fetch;
    if (o.client_email) {
      try {
        await sendEmail(o.client_email, r.outcome === 'sent' ? 'brief_ready' : 'brief_updated', {
          link: url ?? '', number: String(o.number), date: holdActive ? deadline(o.hold_expires_at) : '', left: String(Math.max(0, 3 - changes)),
          final: changes >= 3 ? '1' : '', hold_expired: until ? '1' : '', until: deadline(until),
          sketch: o.add_preview && o.sketch_url?.startsWith('https://') ? o.sketch_url : '', ...offerVars(card),
        }, {
          apiKey: deps.env('RESEND_API_KEY') ?? '', from: deps.env('EMAIL_FROM') ?? '',
          attachments: [{ filename: `NinthWindow-brief-${o.number}.pdf`, content: pdf }],
        }, timed);
        emailed = true;
      } catch (e) {
        console.error('owner_brief_email_failed', e instanceof Error && /^email_failed_\d+$/.test(e.message) ? e.message : 'error');
      }
    }
    const texted = url
      ? await sendText(deps, { orderId: o.id, phone: o.phone ?? null, consentAt: o.sms_consent_at ?? null, optedOutAt: o.sms_opted_out_at ?? null },
        textBody(r.outcome === 'sent' ? 'brief_ready' : 'brief_updated', url)) === 'sent'
      : false;
    await deps.db.dismissAlerts(o.id, RESOLVED_BY.brief_sent).catch(() => console.error('owner_brief_dismiss_failed'));

    return json({ outcome: r.outcome, version: r.version, changes, emailed, texted, ...(planSaved === undefined ? {} : { planSaved }) }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
