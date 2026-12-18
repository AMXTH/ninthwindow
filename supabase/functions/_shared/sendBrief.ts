import type { BriefDraftRow, Deps, OrderRow } from './db.ts';
import { etaDate, priceQuote } from './quote.ts';
import { offerCard, type OfferCard, type Path2Quote, type QuoteKind, START_CREDIT_CENTS } from './offer.ts';
import { briefPdf } from './briefPdf.ts';
import { designedPdf, optionsPage } from './optionsPage.ts';
import { splitShots } from './mockup.ts';
import { offerVars, sendEmail } from './email.ts';
import { sendText, textBody } from './sms.ts';
import { raiseAlert, RESOLVED_BY } from './alerts.ts';
import { hasTokenSecret, orderToken } from './orderToken.ts';
import { dayLine, deadline, orderLink } from './orders.ts';
import { oneLine } from './briefDraft.ts';

/** A quote's items: at most 10 (owner-brief refuses more; the auto-send keeps the first 10 of the draft's). */
export const MAX_QUOTE_ITEMS = 10;

/** The owner's Path 2 quote for a brief (owner-brief checks its shape; the auto-send builds it from the draft). */
export type QuoteBody = { hours: number; claudeCents: number; hostingCents: number; kind?: QuoteKind; items?: string[] };

/** One brief send: the first brief or an update. Exactly one of markdown (made into a PDF here) or uploaded (a PDF's bytes). */
export interface BriefSend {
  orderId: string;
  expectedVersion: number;
  markdown: string | null;
  uploaded?: Uint8Array | null;
  /** Past the 3 changes: send anyway (not counted). */
  force?: boolean;
  /** The draft the brief came from (recorded only for a draft of this order; its fit and suggestions fill in the quote). */
  draftId?: number | null;
  /** Saved with set_build_plan once the send succeeded ('' or blank clears it). */
  buildPlan?: string;
  /** A Clickable preview order with no ok sketch: send without it (the $20 is owed). */
  withoutPreview?: boolean;
  quote?: QuoteBody | null;
  /** The brief auto-send: recorded on the order event, and a quote we would refuse (past our line, or under $2) is
   * dropped, so the brief goes out without the offer, instead of refusing the send. */
  auto?: boolean;
}

export type BriefSendError = 'not_found' | 'stale' | 'wrong_stage' | 'not_paid' | 'no_preview' | 'limit' | 'bad_quote' | 'past_line';
export type BriefSendResult =
  | { ok: false; error: BriefSendError; version?: number }
  | {
    ok: true; outcome: 'sent' | 'updated'; version: number | null; changes: number; emailed: boolean; texted: boolean;
    /** Present when a buildPlan was given: whether it was saved. */
    planSaved?: boolean;
    /** A new quote was priced and sent with this brief (frozen on the job unless the save failed: then `stuck` rang). */
    offered: boolean;
    /** auto only: the quote that was dropped, and why. */
    dropped: 'past_line' | 'bad_quote' | null;
    /** The kind of the quote priced for this send, offered or dropped (null when none was priced). */
    kind: QuoteKind | null;
    /** The brief went as the designed PDF (the robot's pages 1-5 and the options page), not the plain one. */
    designed: boolean;
  };

async function link(deps: Deps, o: OrderRow): Promise<string | null> {
  const secret = deps.env('ORDER_TOKEN_SECRET');
  if (!hasTokenSecret(secret) || !o.stripe_session_id) return null;
  return orderLink(await orderToken(secret, o.stripe_session_id));
}

/** A `stuck` alert for this order (kind, number, plan and the detail only). Never throws. */
const stuck = (deps: Deps, o: OrderRow, dedupeKey: string, extra: string) =>
  raiseAlert(deps, { orderId: o.id, kind: 'stuck', dedupeKey, order: { number: o.number, plan: o.plan }, extra })
    .then(() => {}, () => console.warn('alert_failed', 'stuck'));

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
      await stuck(deps, o, `second_chance_open:${o.id}`, 'second chance not opened');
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
 * the client would read a quote the order page cannot take: the owner gets a `stuck` alert, "quote not saved", or "quote
 * not saved: job already chosen" when offer_path2 refused because the client chose since the send began. Never throws.
 */
async function offerPath2(deps: Deps, o: OrderRow, version: number | null, offer: { quote: Path2Quote; eta: string }): Promise<void> {
  const key = `path2_offer:${o.id}:${version ?? 0}`;
  let saved: boolean;
  try {
    const brief = (await deps.db.listBriefs(o.id)).find((x) => x.version === version);
    if (!brief) throw new Error('no_brief');
    saved = await deps.db.offerPath2(o.id, brief.id, offer.quote, offer.eta);
  } catch {
    console.error('send_brief_offer_failed');
    return stuck(deps, o, key, 'quote not saved');
  }
  if (!saved) {
    console.error('send_brief_offer_refused');
    await stuck(deps, o, key, 'quote not saved: job already chosen');
  }
}

/** A brief sent without a quote (or with Path 2 paused) cancels an 'offered' job; a failure rings `stuck`. Never throws. */
async function cancelOffer(deps: Deps, o: OrderRow, version: number | null): Promise<void> {
  try {
    await deps.db.cancelPath2Offer(o.id);
  } catch {
    console.error('send_brief_cancel_offer_failed');
    await stuck(deps, o, `path2_cancel:${o.id}:${version ?? 0}`, 'offer not cancelled');
  }
}

/** Line endings and the ends trimmed, as the owner's composer may send the draft's text (a textarea gives \n). */
const sameText = (a: string, b: string) => a.replace(/\r\n?/g, '\n').trim() === b.replace(/\r\n?/g, '\n').trim();

/**
 * Why a text brief went (or would go) as the plain PDF, as a code (the Floor's preview words it): `old_plan` (not a $39
 * order), `hold` (the hold is not active), `no_draft` (no draft of this order behind the text), `no_mockup` (the draft
 * has no mockup), `mockup_running`, `mockup_failed`, `edited` (the text is not the draft's own), `failed` (the robot's
 * PDF could not be used, or the draft could not be read: logged).
 */
export type PlainWhy = 'old_plan' | 'hold' | 'no_draft' | 'no_mockup' | 'mockup_running' | 'mockup_failed' | 'edited' | 'failed';

/**
 * The designed brief (plan 2026-12-16-brief-mockups): the robot's pages 1-5 (and 6, "The full version", when it drew the
 * quoted version's 2 pictures and a quote goes with this send; otherwise that page and its shots are left out) with "Your options",
 * drawn from this send's card in the mockup's colours, joined on. Only for a $39 order (plan basic: page 6 offers the $39
 * version) whose hold is active (payment_state held: page 6 says "held on your card"; a failed or expired hold goes
 * plain), whose draft's mockup is ready and whose text is the draft's own, unedited (an edited brief would show old
 * words on the designed pages): otherwise `{ why }` (PlainWhy), and the brief goes as the plain PDF. Any failure (the
 * robot's PDF missing or unreadable, not 5 pages, page 6 not fitting one page) logs designed_pdf_failed and is
 * `{ why: 'failed' }` too: a brief is never held back by a mockup. A designed PDF logs its time, designed_pdf_ms <ms>
 * (the number only), to watch Edge CPU.
 */
async function designedBrief(deps: Deps, o: OrderRow, markdown: string, draft: BriefDraftRow | null, card: OfferCard | null):
  Promise<{ pdf: Uint8Array; shots: string[] | null } | { why: PlainWhy }> {
  if (o.plan !== 'basic') return { why: 'old_plan' };
  if (o.payment_state !== 'held') return { why: 'hold' };
  if (!draft) return { why: 'no_draft' };
  if (draft.mockup_status === 'running') return { why: 'mockup_running' };
  if (draft.mockup_status === 'failed') return { why: 'mockup_failed' };
  if (draft.mockup_status !== 'ready' || !draft.mockup_pdf_path || !draft.mockup_theme) return { why: 'no_mockup' };
  if (!sameText(markdown, draft.brief_md ?? '')) return { why: 'edited' };
  try {
    const t0 = performance.now();
    const robot = await deps.db.downloadMockup(draft.mockup_pdf_path);
    const theme = draft.mockup_theme;
    // the bigger version's page and pictures go only with a brief that offers it (card: a quote goes with this send)
    const { pdf, full } = await designedPdf(robot, (n) => optionsPage(card, theme, o.hold_cents ?? START_CREDIT_CENTS, n), card !== null);
    console.log('designed_pdf_ms', Math.round(performance.now() - t0));
    const shots = draft.mockup_shots ? (full ? [...draft.mockup_shots] : splitShots(draft.mockup_shots).own) : null;
    return { pdf, shots };
  } catch {
    console.error('designed_pdf_failed');
    return { why: 'failed' };
  }
}

/**
 * The brief is paramount (2026-12-18): an update sent without a draftId (a phone that cleared its box after the last
 * send, another device) follows the draft of the order's latest sent brief, so it still goes designed when its words are
 * that draft's own (designedBrief keeps all its checks), and the quote keeps the draft's fit and suggestions. The newest
 * brief row's draft_id, or null (a first brief, a pasted or uploaded one, or the read failed: logs
 * send_brief_last_draft_failed and the brief goes as before).
 */
async function lastDraftId(deps: Deps, o: OrderRow): Promise<number | null> {
  if ((o.brief_version ?? 0) === 0) return null;
  try {
    const briefs = await deps.db.listBriefs(o.id);
    const newest = briefs.reduce<(typeof briefs)[number] | null>((a, x) => (!a || x.version > a.version ? x : a), null);
    return newest?.draft_id ?? null;
  } catch {
    console.error('send_brief_last_draft_failed');
    return null;
  }
}

/** What buildBrief needs from a send or a preview. */
type BriefInput = Pick<BriefSend, 'markdown' | 'uploaded' | 'draftId' | 'quote' | 'auto'>;

/** The brief's PDF and the quote that goes with it, as buildBrief made them (nothing saved yet). */
type BuiltBrief = {
  pdf: Uint8Array;
  /** The designed PDF's shots, when the PDF is the designed one. */
  designed: { shots: string[] | null } | null;
  /** A text brief that goes plain: why (null for the designed PDF and an uploaded one). */
  plainWhy: PlainWhy | null;
  /** The draft the brief came from (given, else the latest brief's for a text brief). */
  draftId: number | null;
  offer: { quote: Path2Quote; eta: string } | null;
  dropped: 'past_line' | 'bad_quote' | null;
  quoteKind: QuoteKind | null;
  /** The quote card the email and the PDF carry (this send's quote, else the frozen one), or null. */
  card: OfferCard | null;
  /** The job the client already chose (its quote is frozen and shown), else null. */
  frozen: Awaited<ReturnType<Deps['db']['path2Job']>>;
};

/**
 * Builds the brief's PDF, shared by the send and the preview (the brief is paramount, 2026-12-18: the preview is the
 * PDF the send would make). Reads only: the draft (given, else lastDraftId), the job, the settings and the queue ahead;
 * prices the quote (bad_quote / past_line, or dropped with `auto`) and draws the designed PDF (designedBrief, logging
 * designed_pdf_ms) or else the plain one (briefPdf). Writes, sends and uploads nothing.
 */
async function buildBrief(deps: Deps, o: OrderRow, b: BriefInput, now: Date):
  Promise<{ ok: false; error: 'bad_quote' | 'past_line' } | ({ ok: true } & BuiltBrief)> {
  const draftId = b.draftId ?? (b.uploaded ? null : await lastDraftId(deps, o));
  // the draft the brief came from, read once (its fit and suggestions fill in the quote; its mockup makes the designed PDF)
  let draftRead: Promise<BriefDraftRow | null> | null = null;
  const myDraft = () => (draftRead ??= draftId === null ? Promise.resolve(null)
    : deps.db.getBriefDraft(draftId).then((d) => (d && d.order_id === o.id ? d : null)));
  const job = await deps.db.path2Job(o.id);
  const frozen = job && job.state !== 'offered' && job.state !== 'cancelled' ? job : null;
  let offer: { quote: Path2Quote; eta: string } | null = null;
  let dropped: 'past_line' | 'bad_quote' | null = null;
  let quoteKind: QuoteKind | null = null;
  // Path 2 is offered only on the $39 start (plan 'basic'): an order on an old plan gets no quote (an offered one is cancelled).
  if (!frozen && b.quote && o.plan === 'basic') {
    const settings = await deps.db.getOwnerSettings();
    if (!settings.path2.paused) {
      const mine = await myDraft();
      const kind: QuoteKind = b.quote.kind ?? (mine?.fit === 'fits' ? 'recommended' : 'full');
      quoteKind = kind;
      const items = b.quote.items ?? (kind === 'recommended' ? (mine?.suggestions ?? []).map(oneLine).filter(Boolean) : []);
      const p2 = settings.path2;
      const priced = priceQuote({
        claudeCents: b.quote.claudeCents, hostingCents: b.quote.hostingCents, hours: b.quote.hours,
        baseCents: kind === 'recommended' ? p2.recBaseCents : p2.baseCents, baseHours: kind === 'recommended' ? p2.recBaseHours : p2.baseHours,
        rateCents: p2.rateCents, marginPct: p2.marginPct, creditCents: START_CREDIT_CENTS,
      });
      const refused = priced.totalCents < MIN_TOTAL_CENTS ? 'bad_quote' : priced.pastLine ? 'past_line' : null;
      if (refused && !b.auto) return { ok: false, error: refused };
      if (refused) dropped = refused;
      else offer = { quote: { ...priced, kind, items }, eta: etaDate(now, await deps.db.path2HoursAhead(), priced.hours, settings.path2.weeklyHours) };
    }
  }
  const card: OfferCard | null = offer
    ? offerCard(offer.quote, offer.eta)
    : frozen?.eta ? offerCard(frozen.quote, frozen.eta) : null;
  let readFailed = false;
  const made = b.uploaded ? null : await designedBrief(deps, o, b.markdown!, await myDraft().catch(() => {
    console.warn('designed_draft_read_failed'); // the brief goes plain
    readFailed = true;
    return null;
  }), card);
  const designed = made && 'pdf' in made ? made : null;
  const plainWhy = made && 'why' in made ? (readFailed && made.why === 'no_draft' ? 'failed' : made.why) : null;
  const pdf = b.uploaded ?? designed?.pdf ?? await briefPdf(b.markdown!, {
    number: o.number, firstName: o.first_name, date: dayLine(now.toISOString()), offer: card,
  });
  return { ok: true, pdf, designed: designed ? { shots: designed.shots } : null, plainWhy, draftId, offer, dropped, quoteKind, frozen, card };
}

/**
 * Sends a brief, shared by owner-brief (the owner's Send brief) and the brief auto-send (the hourly function's
 * 10-minute job). Refuses what send_brief would refuse before uploading anything (send_brief stays the authority, under
 * its lock): not_found, stale (with the order's version), wrong_stage, not_paid; then no_preview (a Clickable preview
 * order with no ok sketch, not yet sent without one, unless withoutPreview).
 *
 * The Path 2 quote is only for plan 'basic' (the $39 start): on an old plan the quote is ignored, as if absent.
 * The Path 2 quote: a job the client already chose keeps its frozen quote and the card shows it. Otherwise, with a quote
 * and Path 2 not paused, it is priced at today's base (the full or recommended version's, by kind), rate and margin
 * less the $24 start (priceQuote): bad_quote when the
 * total is under $2, past_line over $1,000 (nothing sent), or with `auto` the quote is dropped (dropped says why) and
 * the brief goes out without it. Its finish date counts the hours of the jobs ahead (etaDate). kind defaults from the
 * draft's fit (trimmed: full, fits: recommended), items from the draft's suggestions for a recommended version. Once
 * sent it is frozen (offer_path2); with no quote priced an 'offered' job is cancelled.
 *
 * A text send with no draftId follows the draft of the order's latest sent brief (lastDraftId) and records it, so a
 * re-send with unchanged words (a new quote, say: the options page is drawn per send) stays designed.
 *
 * The quote and the PDF are buildBrief's, shared with the owner's Preview PDF (previewBrief), so a preview is the PDF this
 * send makes. The PDF: the designed brief (designedBrief: the draft's ready mockup with the options page, for a $39 order on an active
 * hold whose text is the draft's own; send_brief records designed and the draft's shots) or else the plain one (briefPdf).
 * Each attempt's PDF gets its own object, briefs/<orderId>/v<expectedVersion+1>-<uuid>.pdf; one send_brief refuses is
 * deleted. Then: the build plan saved, the preview refund owed, the quote frozen, the client's brief_ready or
 * brief_updated email (PDF attached, the card, the second chance on an expired hold) and text, and the order's
 * brief_sent alerts dismissed. A failed email or text never fails the send (emailed / texted false). Logs reason codes only.
 */
/** A quote total under $2 is bad_quote: too small to offer as two card payments. */
export const MIN_TOTAL_CENTS = 200;

export async function sendBrief(deps: Deps, b: BriefSend): Promise<BriefSendResult> {
  const o = await deps.db.getOrder(b.orderId);
  if (!o) return { ok: false, error: 'not_found' };
  if ((o.brief_version ?? 0) !== b.expectedVersion) return { ok: false, error: 'stale', version: o.brief_version ?? 0 };
  if (!['submitted', 'brief'].includes(o.stage)) return { ok: false, error: 'wrong_stage' };
  if (!['held', 'hold_failed', 'hold_expired'].includes(o.payment_state ?? '')) return { ok: false, error: 'not_paid' };
  // The Clickable preview (plan 3a-3 §5): bought, no ok sketch, and the owner has not chosen yet -> "Send without the preview?"
  const noSketch = o.add_preview === true && !o.sketch_url && !o.preview_refund;
  if (noSketch && b.withoutPreview !== true) return { ok: false, error: 'no_preview' };

  const now = deps.now();
  const built = await buildBrief(deps, o, b, now);
  if (!built.ok) return built;
  const { pdf, designed, draftId, offer, dropped, quoteKind, frozen, card } = built;
  // Each attempt has its own object, so a losing attempt can never replace the winner's PDF.
  const pdfPath = `${o.id}/v${b.expectedVersion + 1}-${crypto.randomUUID()}.pdf`;
  await deps.db.uploadBriefPdf(pdfPath, pdf);

  const r = await deps.db.sendBrief({
    orderId: o.id, expectedVersion: b.expectedVersion, markdown: b.uploaded ? null : b.markdown, pdfPath, force: b.force === true,
    draftId, auto: b.auto === true, ...(designed ? { designed: true, mockupShots: designed.shots } : {}),
  });
  if (r.outcome !== 'sent' && r.outcome !== 'updated') {
    await deps.db.deleteBriefObject(pdfPath).catch(() => console.error('owner_brief_cleanup_failed'));
    if (r.outcome === 'stale') return { ok: false, error: 'stale', version: r.version ?? 0 };
    return { ok: false, error: r.outcome };
  }
  const changes = r.changes ?? 0;
  // R4: the build plan box is saved with the send, so the Build panel starts filled. A failure never fails the send.
  let planSaved: boolean | undefined;
  if (typeof b.buildPlan === 'string') {
    planSaved = await deps.db.setBuildPlan(o.id, b.buildPlan.trim() === '' ? null : b.buildPlan).catch(() => false);
    if (!planSaved) console.error('owner_brief_plan_failed');
  }
  if (noSketch) await previewOwed(deps, o);
  if (offer) await offerPath2(deps, o, r.version, offer);
  else if (!frozen) await cancelOffer(deps, o, r.version);

  const url = await link(deps, o);
  if (!url) console.error('owner_brief_no_link');
  // The approve-by date is the hold's end, shown only while the hold is active.
  const holdActive = o.payment_state === 'held' && !!o.hold_expires_at && new Date(o.hold_expires_at) > now;
  const until = await secondChance(deps, o, r.outcome === 'sent', now);
  let emailed = false;
  // 10 s, as the alert emails: a hung Resend must not hold the send (a timeout is emailed:false).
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

  return {
    ok: true, outcome: r.outcome, version: r.version, changes, emailed, texted, ...(planSaved === undefined ? {} : { planSaved }),
    offered: offer !== null, dropped, kind: quoteKind, designed: designed !== null,
  };
}

export type BriefPreviewError = 'not_found' | 'wrong_stage' | 'not_paid' | 'bad_quote' | 'past_line';
export type BriefPreviewResult =
  | { ok: false; error: BriefPreviewError }
  | { ok: true; pdf: Uint8Array; designed: boolean; plainWhy: PlainWhy | null };

/**
 * The owner's Preview PDF (the brief is paramount, 2026-12-18): the PDF a text send with this body would make now
 * (buildBrief: the same draft fallback, quote, card and designed-or-plain choice), and why it would go plain. Refuses
 * what a send refuses before its PDF (not_found, wrong_stage, not_paid; bad_quote and past_line from the quote) but not
 * stale (the owner previews whatever the order is at) and not no_preview (the Clickable preview question is the send's).
 * Saves nothing, uploads nothing, sends no email or text, uses none of the 3 changes. Logs reason codes only
 * (designed_pdf_ms as a send does).
 */
export async function previewBrief(deps: Deps, b: { orderId: string; markdown: string; draftId?: number | null; quote?: QuoteBody | null }):
  Promise<BriefPreviewResult> {
  const o = await deps.db.getOrder(b.orderId);
  if (!o) return { ok: false, error: 'not_found' };
  if (!['submitted', 'brief'].includes(o.stage)) return { ok: false, error: 'wrong_stage' };
  if (!['held', 'hold_failed', 'hold_expired'].includes(o.payment_state ?? '')) return { ok: false, error: 'not_paid' };
  const built = await buildBrief(deps, o, { markdown: b.markdown, uploaded: null, draftId: b.draftId ?? null, quote: b.quote ?? null }, deps.now());
  if (!built.ok) return built;
  return { ok: true, pdf: built.pdf, designed: built.designed !== null, plainWhy: built.plainWhy };
}
