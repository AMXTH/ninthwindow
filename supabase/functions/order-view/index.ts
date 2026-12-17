import { splitShots } from '../_shared/mockup.ts';
import { endpoint, json } from '../_shared/http.ts';
import { type BriefRow, dbFromEnv, type Deps } from '../_shared/db.ts';
import { orderFromRequest } from '../_shared/orderAccess.ts';
import { parseMarkdown } from '../_shared/markdown.ts';
import { MAX_REF_LINKS, MAX_REF_NOTE, normaliseRefUrl, type RefLink } from '../_shared/refs.ts';
import { diyLines, quoteLines } from '../_shared/quote.ts';
import { createStripe } from '../_shared/stripe.ts';

/** The stored summary's cards, field by field (never answersHash or anything else stored beside them). */
function cards(summary: unknown) {
  const list = (summary as { cards?: unknown } | null)?.cards;
  if (!Array.isArray(list)) return [];
  return list.filter((c) => c && typeof c === 'object').map((c) => ({
    key: String(c.key ?? ''), title: String(c.title ?? ''), text: String(c.text ?? ''), flagged: c.flagged === true,
    note: typeof c.note === 'string' ? c.note : '',
  }));
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The client's link references (answers.ref_links): https links only, as the URL parser stores them, at most 10. */
function refLinks(answers: unknown): RefLink[] {
  const list = isObj(answers) && Array.isArray(answers.ref_links) ? answers.ref_links : [];
  const out: RefLink[] = [];
  for (const l of list) {
    if (out.length >= MAX_REF_LINKS) break;
    if (!isObj(l) || typeof l.url !== 'string') continue;
    const url = normaliseRefUrl(l.url);
    if (url) out.push({ url, note: typeof l.note === 'string' ? l.note.slice(0, MAX_REF_NOTE) : '' });
  }
  return out;
}

/** How many photos the order has (never their storage paths). */
const photoCount = (uploads: unknown) =>
  Array.isArray(uploads) ? uploads.filter((u) => isObj(u) && typeof u.path === 'string').length : 0;

const GIST_MAX = 200;

/** The first paragraph of a brief's Markdown as plain text, cut at 200 code points with "…"; null when there is none. */
function gistOf(markdown: string | null | undefined): string | null {
  const p = parseMarkdown(markdown ?? '').find((b) => b.t === 'p');
  const text = p && p.t === 'p'
    ? p.inl.map((i) => i.text).join('')
      .replace(/\[([^\]]*)\]\([^)\s]*\)/g, '$1') // [t](u) -> t
      .replace(/<(https?:\/\/[^>\s]+)>/g, '$1') // <url> -> url
      .replace(/\s+/g, ' ').trim()
    : '';
  if (!text) return null;
  const chars = Array.from(text); // code points, so a cut never splits a surrogate pair
  return chars.length > GIST_MAX ? `${chars.slice(0, GIST_MAX - 1).join('').trimEnd()}…` : text;
}

/**
 * True when a brief_sent or brief_updated event comes at or after the first sketch_ok (events in id order), so the
 * owner's tap carried the sketch. A sketch made after the send stays hidden until the next send. One fixed address
 * serves every remake of a sketch, so a sketch remade after a send shows at that address (known limit). A read
 * failure hides the link only.
 */
async function sketchSent(deps: Deps, orderId: string): Promise<boolean> {
  const events = await deps.db.listOrderEvents(orderId).catch(() => {
    console.warn('sketch_events_failed');
    return [];
  });
  const first = events.findIndex((e) => e.kind === 'sketch_ok');
  return first >= 0 && events.slice(first).some((e) => e.kind === 'brief_sent' || e.kind === 'brief_updated');
}

/** The Clickable preview's charged amount in cents, from the order's order_created event; null when unreadable. */
async function previewPaid(deps: Deps, orderId: string): Promise<number | null> {
  const events = await deps.db.listOrderEvents(orderId).catch(() => {
    console.warn('preview_events_failed');
    return [];
  });
  const c = events.find((e) => e.kind === 'order_created')?.detail?.preview_cents;
  return typeof c === 'number' && Number.isInteger(c) && c > 0 ? c : null;
}

/**
 * The brief's quoted option (Plan 4a): the quote frozen on the order's path2_jobs row, as the page shows it. Null when
 * there is no job or it was cancelled. payUrl: the half now due, while its Checkout session is open (awaiting_first:
 * the first; awaiting_second: the second); null otherwise or when Stripe cannot be read (only the button hides).
 * halfway (0038): the owner's halfway check { previewUrl, done, left } from awaiting_second on (awaiting_second,
 * finishing, complete, stopped), null before it or when none was stored; appUrl: the finished app's link, once complete.
 * stoppedFrom: where the client stopped the build (in_progress, awaiting_second or finishing), once stopped; else null.
 */
/** The job states that show the halfway check to the client. */
const HALFWAY_SHOWN = ['awaiting_second', 'finishing', 'complete', 'stopped'];

async function path2View(deps: Deps, orderId: string) {
  const job = await deps.db.path2Job(orderId).catch(() => {
    console.warn('path2_job_failed');
    return null;
  });
  if (!job || job.state === 'cancelled') return null;
  const q = job.quote;
  const session = job.state === 'awaiting_first' ? job.firstSession : job.state === 'awaiting_second' ? job.secondSession : null;
  const payUrl = session
    ? await createStripe(deps.env('STRIPE_SECRET_KEY') ?? '', deps.fetch).retrieveCheckoutSession(session)
      .then((s) => (s.status === 'open' && typeof s.url === 'string' && s.url.startsWith('https://') ? s.url : null))
      .catch(() => {
        console.warn('path2_session_failed');
        return null;
      })
    : null;
  return {
    kind: q.kind === 'recommended' ? 'recommended' : 'full', state: job.state, totalCents: q.totalCents, halfCents: q.halfCents,
    items: Array.isArray(q.items) ? q.items.filter((i) => typeof i === 'string') : [], lines: quoteLines(q), diy: diyLines(q.hours),
    eta: job.eta, payUrl,
    halfway: HALFWAY_SHOWN.includes(job.state) && job.halfway
      ? { previewUrl: job.halfway.previewUrl, done: job.halfway.done, left: job.halfway.left } : null,
    appUrl: job.state === 'complete' ? job.appUrl : null,
    stoppedFrom: job.state === 'stopped' ? job.stoppedFrom : null,
  };
}

/**
 * The brief's pictures (brief mockups, M7): for a designed brief, 10-minute signed URLs of its shots with the deck's screen
 * names as alt text (the same order), and the deck's headline for the hero; fullMockups the quoted bigger version's 2
 * pictures (both or none), named from deck.full.screens. A shot that cannot be signed is dropped; any
 * failure gives no pictures (a plain brief, an unreadable draft or a signing hiccup never breaks the page).
 */
async function mockupsOf(deps: Deps, row: BriefRow | undefined): Promise<{
  mockups: { url: string; alt: string }[]; headline: string | null; fullMockups: { url: string; alt: string }[];
}> {
  const none = { mockups: [], headline: null, fullMockups: [] };
  if (!row?.designed || !row.mockup_shots?.length) return none;
  const draft = row.draft_id != null ? await deps.db.getBriefDraft(row.draft_id).catch(() => null) : null;
  const sign = (paths: string[], names: unknown[]) => Promise.all(paths.map(async (path, i) => {
    const url = await deps.db.signMockupUrl(path).catch(() => {
      console.warn('mockup_url_failed');
      return null;
    });
    const name = typeof names[i] === 'string' && names[i] ? names[i] as string : '';
    return url ? { url, alt: name || `Screen ${i + 1}` } : null;
  })).then((xs) => xs.filter((m): m is { url: string; alt: string } => m !== null));
  const { own, full } = splitShots(row.mockup_shots);
  const mockups = await sign(own, Array.isArray(draft?.deck?.screens) ? draft.deck.screens : []);
  // the quoted bigger version's 2 pictures (owner 2026-12-17): shown by its choice on the order page, both or none
  const fullSigned = full.length === 2 ? await sign(full, Array.isArray(draft?.deck?.full?.screens) ? draft.deck.full.screens : []) : [];
  const headline = typeof draft?.deck?.headline === 'string' ? draft.deck.headline : null;
  return mockups.length ? { mockups, headline, fullMockups: fullSigned.length === 2 ? fullSigned : [] } : none;
}

/**
 * POST { orderToken } -> the order page's view of one order. Nothing else: no email, Stripe ids, token hash or
 * other orders. confirmable: the order has a hold intent (Confirm your card can work) and, for a second-chance hold, its window has not passed. secondChanceUntil (spec §13):
 * the second chance is open until then (Confirm your card places a new hold); closedBriefOnly: closed as brief-only. createdAt (ISO) lets the page say when the brief is due (created + 24 h). briefUrl is a 10-minute signed URL into the private `briefs` bucket, present only once a brief exists.
 * The order path (Plan 3a-2), past Approved: appUrl (delivered or complete); roundsLeft, roundsMax and perDay (delivered,
 * from SQL rounds_left; null before); planEndsAt; paused (the plan's clock waits while rounds are with us); closing (the
 * job is closing: no more rounds, no Connect); rounds [{ number, status, dueAt }] (never the notes); hostedUntil; and
 * downloadUrl, a 10-minute signed URL for the handover zip, only when complete and before hostedUntil.
 * sketchUrl (plan 3a-3): the Clickable preview's address, while the sketch is ok and only after a Send brief that came after the first ok sketch,
 * and never once the order is declined, closed or being cancelled (refunding or refunded); else null.
 * previewCents: the Clickable preview's charged amount when the order bought it (else null), and previewRefund: owed or
 * refunded when that $20 is being or has been refunded (else null).
 * path2 (Plan 4a): the brief's quoted full or recommended version and its payment state (path2View), or null.
 */
export function makeHandler(deps: Deps) {
  return endpoint('order-view', async (req, origin) => {
    const o = await orderFromRequest(deps, req, origin);
    if (o instanceof Response) return o;
    const body: Record<string, unknown> = {
      number: o.number, firstName: o.first_name ?? '', stage: o.stage, paymentState: o.payment_state, plan: o.plan,
      feeCents: o.fee_cents, holdCents: o.hold_cents, holdExpiresAt: o.hold_expires_at, createdAt: o.created_at ?? null,
      summary: cards(o.summary),
      // a failed hold the client can finish with Confirm your card (hold-confirm needs the intent); never the id itself.
      // A second-chance hold (second_chance_used) only while its window is open, as hold-confirm decides.
      confirmable: o.hold_intent != null
        && !(o.second_chance_used && !(o.second_chance_until && new Date(o.second_chance_until) > deps.now())),
      // what the client asked for, beside the summary: their links and how many photos they added
      refLinks: refLinks(o.answers),
      photos: photoCount(o.uploads),
      briefGist: null as string | null, // the first paragraph of the owner's brief, filled in below
      briefChanges: o.brief_changes ?? 0,
      briefChangesMax: 3,
      // spec §13: the end of the window to confirm the card again, only while it is open and unused
      secondChanceUntil: o.stage === 'brief' && o.payment_state === 'hold_expired' && !o.second_chance_used && o.second_chance_until
          && new Date(o.second_chance_until) > deps.now() ? o.second_chance_until : null,
      // the order closed brief-only (the chance passed, or the owner closed it): the page says so
      closedBriefOnly: o.stage === 'declined'
        && (await deps.db.listOrderEvents(o.id).catch(() => [])).some((e) => e.kind === 'brief_only'),
    };
    const past = o.stage === 'delivered' || o.stage === 'complete';
    // a failure here hides these parts only, never the whole page
    const left = o.stage === 'delivered'
      ? await deps.db.roundsLeft(o.id).catch(() => {
        console.warn('rounds_left_failed');
        return null;
      })
      : null;
    const rounds = past
      ? await deps.db.listRounds(o.id).then((rs) => rs.map((r) => ({ number: r.number, status: r.status, dueAt: r.due_at }))).catch(() => {
        console.warn('rounds_list_failed');
        return [];
      })
      : [];
    const hostedUntil = o.hosted_until ?? null;
    Object.assign(body, {
      appUrl: past ? o.app_url ?? null : null,
      roundsLeft: left ? left.left : null,
      roundsMax: left ? (left.perDay ? o.rounds_per_day : o.rounds_max) ?? null : null,
      perDay: left ? left.perDay : null,
      planEndsAt: o.plan_ends_at ?? null,
      paused: !!o.paused_at,
      closing: !!(o.closing_at || o.handover_ready_at),
      rounds,
      hostedUntil,
      // a storage hiccup hides only the download button
      downloadUrl: o.stage === 'complete' && o.handover_zip_path && hostedUntil && new Date(hostedUntil) > deps.now()
        ? await deps.db.createHandoverUrl(o.handover_zip_path).catch(() => {
          console.warn('handover_url_failed');
          return null;
        })
        : null,
      // the Clickable preview (plan 3a-3 §5): an ok sketch, and only after a send that carried it (see sketchSent); never
      // once the order is declined or closed, or being cancelled (its project is cleaned up)
      // the Clickable preview add-on as paid (its order_created event holds the amount charged): the page itemizes it.
      // previewRefund: owed (being refunded) or refunded; null otherwise. A read failure hides the line only.
      previewCents: o.add_preview ? await previewPaid(deps, o.id) : null,
      previewRefund: o.add_preview ? o.preview_refund ?? null : null,
      sketchUrl: o.sketch_url && o.stage !== 'declined' && o.payment_state !== 'refunding' && o.payment_state !== 'refunded'
          && await sketchSent(deps, o.id) ? o.sketch_url : null,
      path2: await path2View(deps, o.id),
    });
    if (o.brief_path) {
      // the current version's text; a PDF-only brief (or an order from before versions) has none
      const version = o.brief_version ?? 0;
      const row = version > 0 ? (await deps.db.listBriefs(o.id).catch(() => {
        console.warn('brief_text_failed'); // the page still shows the brief's PDF link
        return [];
      })).find((r) => r.version === version) : undefined;
      body.briefGist = gistOf(row?.markdown); // from the text alone: a failed signed URL does not hide it
      // a storage hiccup must not hide the order: the page shows it without the download link
      const url = await deps.db.createBriefUrl(o.brief_path).catch(() => null);
      if (url) {
        body.briefUrl = url; // kept for one release: pages cached before `brief` read it
        body.brief = { markdown: row?.markdown ?? null, pdfUrl: url, ...(await mockupsOf(deps, row)) };
      } else console.warn('brief_url_failed');
    }
    return json(body, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
