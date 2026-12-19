import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { MAX_BRIEF_CHARS, parseMarkdown } from '@ninthwindow/shared';
import { Markdown } from '@nw/ui/Markdown.tsx';
import { Key } from '@nw/ui/Key.tsx';
import { Pill } from '@nw/ui/Pill.tsx';
import { safeStorage } from '@nw/lib/storage.ts';
import { ownerFetch, OwnerError, type BriefAnswer, type BriefDraft, type BriefPreviewAnswer, type MockupAnswer, type OwnerOrder, type RedraftAnswer } from '../api.ts';
import { copyForClaude } from '../copyForClaude.ts';
import { failWords, soonStamp } from './parts.tsx';
import { fieldsFrom, foldMode, kindOf, QuoteFold, readFields, type QuoteFields } from './QuoteFold.tsx';

const MAX_PDF = 8 * 1024 * 1024;
/** owner-brief's limit on the build plan sent with a brief. */
const MAX_PLAN = 20_000;
/** owner-order's limit on a Redraft note (trimmed). */
const MAX_NOTE = 500;
/** At most 5 drafts per order (the cost cap); after that only hand edits. */
const MAX_DRAFTS = 5;
/** A JSON body with an 8 MB PDF in it: as long as a FormData upload may take. */
const UPLOAD_TIMEOUT_MS = 120_000;
export const draftKey = (orderId: string) => `nw-floor-brief-${orderId}`;
/** The build-plan box's text on this phone; absent when the owner hasn't touched it (the box shows the saved plan). */
export const planKey = (orderId: string) => `nw-floor-plan-${orderId}`;
/** { from, seen }: the draft the box's text came from, and the newest draft the box has already dealt with. */
const fromKey = (orderId: string) => `nw-floor-brief-from-${orderId}`;
/** localStorage (or memory when it is blocked), read synchronously. */
const store = safeStorage() as Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const STALE = 'This brief changed on another device. Check it and send again.';

const ERROR_WORDS: Record<string, string> = {
  wrong_stage: "This order isn't waiting on a brief.",
  not_paid: "This order isn't paid and held, so a brief can't go yet.",
  not_found: 'This order no longer exists.',
  bad_request: "The brief couldn't be read. Check it and try again.",
  limit: 'All 3 changes are used. Confirm to send it beyond the 3 changes.',
  past_line: 'Past our line: the quote is over $1,000 at the current rate. Lower the hours or costs.',
  bad_quote: "The quote couldn't be used (its total must be more than $0). Check its numbers.",
};
const REDRAFT_WORDS: Record<string, string> = {
  note: `Write what should change, in at most ${MAX_NOTE} characters.`,
  limit: 'All 5 drafts are used. Edit this one by hand, or write it in the Claude app.',
  busy: 'A draft is being written already. Wait for it to finish, then try again.',
  wrong_stage: "This order isn't waiting on a brief.",
  not_found: 'This order no longer exists.',
};

const MOCKUP_WORDS: Record<string, string> = {
  busy: 'Something is already running for this order. Wait for it to finish, then try again.',
  limit: 'All 8 mockups for this order are used.',
  wrong_stage: 'A mockup can only be made before the first brief goes out.',
  no_draft: "The newest draft can't have a mockup. Redraft first.",
  wrong_plan: 'Mockups are only made for $39 orders.',
  not_found: 'This order no longer exists.',
  dispatch_failed: "The robot couldn't be started. Try again in a few minutes.",
  not_building: 'The mockup had already finished.',
};

/**
 * The same text as the server sees it: line endings and the ends trimmed. Mirrors sameText in
 * supabase/functions/_shared/sendBrief.ts (designedBrief): keep the two alike, or the note below will not match what
 * the send does.
 */
export const sameText = (a: string, b: string) => a.replace(/\r\n?/g, '\n').trim() === b.replace(/\r\n?/g, '\n').trim();

/** The PDF's bytes as base64, as owner-brief takes them. */
const toBase64 = (f: File) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
  r.onerror = () => reject(r.error);
  r.readAsDataURL(f);
});

/**
 * Which of Claude's drafts the brief box deals with. Only drafts written after the latest brief was sent count (a
 * send supersedes them, Review Focus 4): `offered` is the newest ready one, `pending` the newest when it is queued or
 * running, `failed` the newest when it failed.
 */
export function pickDraft(v: Pick<OwnerOrder, 'drafts' | 'briefs'>): { offered: BriefDraft | null; pending: BriefDraft | null; failed: BriefDraft | null } {
  const lastSent = v.briefs.length ? Math.max(...v.briefs.map((b) => Date.parse(b.createdAt))) : -Infinity;
  const fresh = [...(v.drafts ?? [])].sort((a, b) => b.n - a.n).filter((d) => Date.parse(d.createdAt) > lastSent);
  const newest = fresh[0];
  return {
    offered: fresh.find((d) => d.status === 'ready' && d.brief) ?? null,
    pending: newest && (newest.status === 'queued' || newest.status === 'running') ? newest : null,
    failed: newest?.status === 'failed' ? newest : null,
  };
}

/** The two boxes and where their text came from. `plan` null: untouched on this phone, so the saved plan shows. */
type Box = { text: string; plan: string | null; from: number | null; seen: number | null };

function readBox(orderId: string): Box {
  let src: { from?: unknown; seen?: unknown } = {};
  try { src = JSON.parse(store.getItem(fromKey(orderId)) ?? '{}') ?? {}; } catch { /* a bad value: start afresh */ }
  const num = (x: unknown) => (typeof x === 'number' ? x : null);
  return { text: store.getItem(draftKey(orderId)) ?? '', plan: store.getItem(planKey(orderId)), from: num(src.from), seen: num(src.seen) };
}

const fromDraft = (d: BriefDraft): Box => ({ text: d.brief ?? '', plan: d.buildPlan ?? '', from: d.id, seen: d.id });

/**
 * A new ready draft meets the box: it fills both boxes when they are empty, or still hold the earlier draft unedited
 * (a Redraft refreshes the box); when only the plan box was touched, the new draft's words come in and the plan stays. Anything the owner typed or pasted wins and is never overwritten (Review Focus 2):
 * the draft is only marked seen, and "Use draft" offers it.
 */
function meet(b: Box, d: BriefDraft | null, drafts: BriefDraft[], saved: string | null): Box {
  if (!d || d.id === b.seen) return b;
  const src = drafts.find((x) => x.id === b.from);
  // a plan already saved on the server counts as the owner's text: the draft's plan never replaces it
  const empty = b.text.trim() === '' && (b.plan === null || b.plan.trim() === '') && (saved ?? '').trim() === '';
  const textKept = !!src && sameText(b.text, src.brief ?? '');
  const planKept = !!src && (b.plan ?? '') === (src.buildPlan ?? '');
  if (empty || (textKept && planKept)) return fromDraft(d);
  // The brief's words are the earlier draft's own but the plan box was touched (2026-12-19: a Redraft stayed behind this
  // way): the new draft's words come in and the owner's plan stays.
  if (textKept) return { ...fromDraft(d), plan: b.plan };
  return { ...b, seen: d.id };
}

/** 'older': the box holds something other than the newest draft (2026-12-19: an older draft went out by mistake).
 * 'mockup': the brief would go as the plain PDF. `plain` names why when pictures are ready (else the early send). */
type Confirm = { kind: 'limit' | 'preview' | 'mockup' | 'older'; extra: { force?: boolean; withoutPreview?: boolean; plainOk?: boolean }; plain?: string };

/** Why a $39 brief goes as the plain PDF, in the owner's words ("Goes out as:"). */
export const PLAIN_WHY = {
  pdf: 'this is an uploaded PDF',
  hold: "the card hold isn't active",
  pictures: "the pictures aren't ready yet",
  words: "you changed the brief's words (the designed pages would show the old ones)",
} as const;

/** Why the preview went plain (owner-brief's plainWhy), in the owner's words. */
export const PREVIEW_WHY: Record<NonNullable<BriefPreviewAnswer['plainWhy']>, string> = {
  old_plan: "this isn't a $39 order (only those get the designed brief)",
  hold: PLAIN_WHY.hold,
  no_draft: "the text doesn't come from one of Claude's drafts",
  no_mockup: 'the draft has no pictures',
  mockup_running: PLAIN_WHY.pictures,
  mockup_failed: 'the pictures failed',
  edited: PLAIN_WHY.words,
  failed: "the designed pages couldn't be made just now (preview again in a minute)",
};

/** The PDF's bytes from base64, as a PDF Blob. */
const pdfBlob = (b64: string) => new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'application/pdf' });

/** A preview that is ready: its blob URL, what it went as, and the body it was made from (a changed body hides it). */
type Preview = { url: string; designed: boolean; why: string | null; key: string };

/**
 * Writes and sends the brief (owner-brief), with Claude's drafts (plan 3a-3 §1). The newest ready draft fills the brief
 * box and the Build plan box when this phone holds nothing for them; otherwise the owner's text stays and "Use draft"
 * offers the draft. "Redraft…" asks Claude again with a short note (owner-order redraft) and shows "Redrafting…" until
 * the new draft lands (the order screen looks again every 10 s meanwhile). Or paste the Markdown written in the Claude
 * app (Copy for Claude is here too), with a live preview of what the client will see, or upload a PDF (at most 8 MB).
 * Both boxes are kept on this phone (`nw-floor-brief-<orderId>`, `nw-floor-plan-<orderId>`). After a send the brief box
 * keeps the sent text and the draft it came from (the brief is paramount, 2026-12-18): an update (new hours, say) starts
 * from it and carries the draftId, so it can go designed again; the plan box goes back to the saved plan.
 * The first send is "Send brief"; each later one uses one of the client's 3 changes. Past the third it asks first and
 * sends with force. The send carries the draft the text came from (draftId) and the build plan when it was touched here;
 * a Clickable preview order with no sketch answers no_preview, which asks "Send without the preview?" first. After a
 * send `onSent` runs (the order screen reloads and returns to the top); a brief sent meanwhile from another device
 * answers stale: `onStale` reloads the order to check, and the screen stays where it is.
 * Plan 4a: beside the draft, the "Full version quote" fold (QuoteFold): prefilled from the draft the box came from (else
 * the newest ready one), its total live at today's rate and margin; it goes with Send brief as `quote`, and Send is off
 * while it can't go ("Past our line" over $1,000). Paused, or a job the client already chose: no quote is sent.
 * Brief mockups: the offered draft's mockup (MockupView) under its line. Right above Send, a $39 order whose draft (the
 * box's, else the offered one) has a mockup says "Goes out as:": "Designed brief ✓" when the client-side check holds
 * (`designed`: hold active, the box's draft's mockup ready, the text its own by sameText, as the server compares), else
 * "PLAIN PDF" and why (PLAIN_WHY). When it would go plain though pictures are ready, Send asks first (the 'mockup'
 * confirm with `plain`; past the 3 changes, after that question). An unedited first send before the mockup is ready
 * asks too (the 'mockup' confirm without `plain`).
 * Preview PDF (the brief is paramount, 2026-12-18): beside Send on the text tab, on the same terms as Send. It asks
 * owner-brief with `preview: true` and the body Send would send, and gets back the PDF the send would make now (nothing
 * saved or sent). It then says "Preview: designed ✓" or "Preview: PLAIN PDF, because …" (PREVIEW_WHY) and shows an
 * "Open preview PDF" link (a blob URL, target _blank) and "Save it" (the same blob, downloaded). A link the owner taps,
 * not a window opened after the await: iPhone Safari blocks a window.open that follows an await. Changing the text,
 * the plan, the quote or the draft hides the preview (it would no longer be what goes out).
 * The mockup card shows for the box's draft too (the one the sent brief came from), so after a send the pictures and
 * "Open designed PDF" stay; Try the mockup again is left out once a brief is sent (owner-order refuses it, wrong_stage).
 * Draft safety (2026-12-19, an older draft went out though the owner wanted the newer one): with more than one draft the
 * card says whose pictures it shows ("Pictures for draft N"); Send asks first when the box holds anything but the newest
 * ready draft ("Use draft N" or Send anyway); and "All drafts" lists every other ready draft with its pictures and
 * "Use draft N", before and after a send, so a draft left behind can still go out (an update, designed when unedited).
 */
export function BriefComposer({ view, onSent, onStale, onChanged, onPlan }: {
  view: OwnerOrder; onSent: () => void; onStale: () => void; onChanged: () => void | Promise<void>;
  /** The build plan the box shows now (this phone's copy, else the saved one), for Make preview. */
  onPlan?: (plan: string) => void;
}) {
  const order = view.order;
  const drafts = view.drafts ?? [];
  const { offered, pending, failed } = pickDraft(view);
  const [tab, setTab] = useState<'text' | 'pdf'>('text');
  const [box, setBox] = useState<Box>(() => meet(readBox(order.id), offered, drafts, view.buildPlan));
  const [pdf, setPdf] = useState<File | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [ask, setAsk] = useState('');
  const [askBusy, setAskBusy] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [retryBusy, setRetryBusy] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  /** The live blob URL, revoked when a new preview replaces it and when the screen goes. */
  const previewUrl = useRef<string | null>(null);
  useEffect(() => () => { if (previewUrl.current) URL.revokeObjectURL(previewUrl.current); }, []);
  /** The Redraft just asked for, until the order shows it written (or failed). */
  const [waiting, setWaiting] = useState<number | null>(null);
  const ids = { tabs: useId(), text: useId(), count: useId(), file: useId(), plan: useId(), ask: useId() };
  /** The draft the quote follows: the one the box's text came from, else the newest ready one. */
  const src = drafts.find((d) => d.id === box.from) ?? offered;
  const [qFields, setQFields] = useState<QuoteFields>(() => fieldsFrom(src, view.path2));
  useEffect(() => { setQFields(fieldsFrom(src, view.path2)); }, [src?.id]); // a new draft brings its own hours and items
  const qMode = foldMode(view.path2Settings, view.path2, order.plan);
  const qKind = kindOf(src);
  const quote = qMode === 'quote' && view.path2Settings ? readFields(qFields, qKind, view.path2Settings) : null;

  // A draft that lands while the screen is open (the 10 s look-again) meets the box as on arrival.
  useEffect(() => {
    setBox((b) => meet(b, offered, drafts, view.buildPlan));
  }, [offered?.id]); // only when the offered draft changes: the box's own edits must not re-run it

  useEffect(() => {
    if (box.text) store.setItem(draftKey(order.id), box.text);
    else store.removeItem(draftKey(order.id));
    if (box.plan !== null) store.setItem(planKey(order.id), box.plan);
    else store.removeItem(planKey(order.id));
    if (box.from !== null || box.seen !== null) store.setItem(fromKey(order.id), JSON.stringify({ from: box.from, seen: box.seen }));
    else store.removeItem(fromKey(order.id));
  }, [box, order.id]);

  const text = box.text;
  const planShown = box.plan ?? view.buildPlan ?? '';
  useEffect(() => { onPlan?.(planShown); }, [planShown, onPlan]);
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  const beyond = order.briefChanges >= 3;
  const label = order.briefVersion === 0 ? 'Send brief'
    : beyond ? 'Send updated brief (beyond the 3 changes)' : 'Send updated brief (uses 1 of 3)';
  const tooLong = text.length > MAX_BRIEF_CHARS;
  const planTooLong = planShown.length > MAX_PLAN;
  const ready = (tab === 'text' ? text.trim() !== '' && !tooLong : pdf !== null) && !planTooLong && !(quote && !quote.body);
  const landed = waiting !== null && drafts.some((d) => d.id === waiting && (d.status === 'ready' || d.status === 'failed'));
  const redrafting = pending !== null || (waiting !== null && !landed);
  const canRedraft = drafts.some((d) => d.status === 'ready') && drafts.length < MAX_DRAFTS && !redrafting;
  // The send goes as the designed PDF only with the text of the draft it came from, unedited, and that draft's mockup
  // ready (sendBrief's designedBrief); otherwise plain. Said before the send when the offered draft has a mockup ready.
  // Mockups are only made for $39 orders (plan basic): any other order shows no mockup and no note.
  const basic = order.plan === 'basic';
  const mockup = basic ? offered?.mockup ?? null : null;
  const sentFrom = drafts.find((d) => d.id === box.from);
  // The mockup card: the offered draft's, else the box's draft's (the one the sent brief came from), so the pictures and
  // "Open designed PDF" stay after a send. Once a brief is sent, Try the mockup again would be refused (wrong_stage).
  const shownMockup = basic ? mockup ?? sentFrom?.mockup ?? null : null;
  const canRetry = !redrafting && order.briefVersion === 0;
  const held = order.paymentState === 'held';
  const designed = basic && held && tab === 'text' && sentFrom?.mockup?.status === 'ready' && sameText(text, sentFrom.brief ?? '');
  // "Goes out as:" (the brief is paramount, 2026-12-18): for a $39 order whose draft (the box's, else the offered one) has
  // a mockup, said right above Send. The box keeps the sent text and its draft, so an update says it too.
  const ref = sentFrom ?? offered;
  const goesOut = basic && !!ref?.mockup && ready;
  const why = designed ? null
    : tab === 'pdf' ? PLAIN_WHY.pdf
    : !held ? PLAIN_WHY.hold
    : ref?.mockup?.status !== 'ready' ? PLAIN_WHY.pictures
    : PLAIN_WHY.words;
  // It would go plain though pictures are ready (the box's draft or the offered one): Send asks first.
  const askPlain = goesOut && !designed && [sentFrom, offered].some((d) => d?.mockup?.status === 'ready') ? why : null;
  // The first send of a $39 order's unedited draft while its mockup is not ready yet: the brief would go plain for good
  // (a later send is plain too), so Send asks first. A draft with no mockup field comes from an older server: no question.
  const early = basic && order.briefVersion === 0 && tab === 'text' && offered !== null && box.from === offered.id
    && offered.mockup !== undefined && (mockup === null || mockup.status === 'running') && sameText(text, offered.brief ?? '');
  // The box holds an older draft (or the owner's own text) while a newer draft is ready: Send asks first, so the newest
  // draft never stays behind unnoticed (2026-12-19: draft 1 went out though draft 2 was the one the owner wanted).
  const older = tab === 'text' && offered !== null && box.from !== offered.id;
  // Every ready draft but the box's own, newest first: "All drafts" (look at each one's pictures, put any back in the box).
  // It stays after a send, so a draft left behind can still go out as an update.
  const others = [...drafts].filter((d) => d.status === 'ready' && d.brief && d.id !== box.from).sort((a, b) => b.n - a.n);
  // which draft the pictures on the card belong to
  const shownFrom = mockup ? offered : sentFrom;
  const nextStep = (extra: Confirm['extra']) => (beyond ? setConfirm({ kind: 'limit', extra })
    : early ? setConfirm({ kind: 'mockup', extra })
    : askPlain ? setConfirm({ kind: 'mockup', extra, plain: askPlain }) : void send(extra));

  const pick = (f: File | undefined) => {
    setPdfError(null);
    setPdf(null);
    if (!f) return;
    if (f.type !== 'application/pdf') return setPdfError('Choose a PDF file.');
    if (f.size > MAX_PDF) return setPdfError('That PDF is over 8 MB. Make it smaller and try again.');
    setPdf(f);
  };

  const send = async (extra: Confirm['extra']) => {
    if (busy || !ready) return;
    setBusy(true);
    setError(null);
    setDone(null);
    setNote(null);
    try {
      const content = tab === 'text' ? { markdown: text } : { pdfBase64: await toBase64(pdf!) };
      const r = await ownerFetch<BriefAnswer>('owner-brief', {
        body: JSON.stringify({
          orderId: order.id, expectedVersion: order.briefVersion, ...content, ...common(),
          ...(extra.force ? { force: true } : {}),
          ...(extra.withoutPreview ? { withoutPreview: true } : {}),
        }),
        ...(tab === 'pdf' ? { timeoutMs: UPLOAD_TIMEOUT_MS } : {}),
      });
      setConfirm(null);
      // The sent text and its draft stay in the box (and on this phone): the next update starts from them and carries the
      // draftId, so it can go designed again. The plan box goes back to the saved plan once it was saved.
      setBox((b) => ({ ...b, plan: r.planSaved === false ? b.plan : null }));
      if (tab === 'pdf') setPdf(null);
      setDone(`Sent. Emailed ${r.emailed ? '✓' : '—'} · Texted ${r.texted ? '✓' : '—'}`
        + (r.planSaved === false ? ". The build plan wasn't saved. It's still in the box; send again or try later." : ''));
      onSent();
    } catch (e) {
      if (e instanceof OwnerError && e.code === 'stale') {
        setConfirm(null);
        setError(STALE);
        onStale();
      } else if (e instanceof OwnerError && e.code === 'limit') {
        setConfirm({ kind: 'limit', extra });
        setError(ERROR_WORDS.limit!);
      } else if (e instanceof OwnerError && e.code === 'no_preview') {
        setConfirm({ kind: 'preview', extra });
      } else {
        setError(e instanceof OwnerError && ERROR_WORDS[e.code] ? ERROR_WORDS[e.code]! : failWords(e));
      }
    } finally {
      setBusy(false);
    }
  };

  /** What a send and a preview of the text both carry beside the text. */
  function common() {
    return {
      ...(tab === 'text' && box.from !== null ? { draftId: box.from } : {}),
      ...(box.plan !== null ? { buildPlan: box.plan } : {}),
      ...(quote?.body ? { quote: quote.body } : {}),
    };
  }
  // the preview's body: when it changes, the preview shown is no longer what Send would send
  const previewKey = JSON.stringify({ text, v: order.briefVersion, held, ...common() });
  const canPreview = tab === 'text' && ready;

  const makePreview = async () => {
    if (previewBusy || !canPreview) return;
    setPreviewBusy(true);
    setPreviewError(null);
    const key = previewKey;
    try {
      const r = await ownerFetch<BriefPreviewAnswer>('owner-brief', {
        body: JSON.stringify({ orderId: order.id, expectedVersion: order.briefVersion, markdown: text, ...common(), preview: true }),
        timeoutMs: UPLOAD_TIMEOUT_MS,
      });
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
      const url = URL.createObjectURL(pdfBlob(r.pdfBase64));
      previewUrl.current = url;
      setPreview({ url, designed: r.designed, why: r.designed ? null : PREVIEW_WHY[r.plainWhy ?? 'failed'] ?? PREVIEW_WHY.failed, key });
    } catch (e) {
      setPreview(null);
      setPreviewError(e instanceof OwnerError && ERROR_WORDS[e.code] ? ERROR_WORDS[e.code]! : failWords(e));
    } finally {
      setPreviewBusy(false);
    }
  };
  const shownPreview = preview && preview.key === previewKey && tab === 'text' ? preview : null;

  const redraft = async () => {
    if (askBusy) return;
    const trimmed = ask.trim();
    if (!trimmed) return setAskError(REDRAFT_WORDS.note!);
    setAskBusy(true);
    setAskError(null);
    try {
      const r = await ownerFetch<RedraftAnswer>('owner-order', { body: JSON.stringify({ orderId: order.id, action: 'redraft', note: trimmed }) });
      setWaiting(r.draftId);
      setAsking(false);
      setAsk('');
      void onChanged();
    } catch (e) {
      setAskError(e instanceof OwnerError && REDRAFT_WORDS[e.code] ? REDRAFT_WORDS[e.code]! : failWords(e));
    } finally {
      setAskBusy(false);
    }
  };

  const retryMockup = async () => {
    if (retryBusy) return;
    setRetryBusy(true);
    setRetryError(null);
    try {
      await ownerFetch<MockupAnswer>('owner-order', { body: JSON.stringify({ orderId: order.id, action: 'mockup' }) });
      await onChanged();
    } catch (e) {
      setRetryError(e instanceof OwnerError && MOCKUP_WORDS[e.code] ? MOCKUP_WORDS[e.code]! : failWords(e));
      if (e instanceof OwnerError && e.code === 'dispatch_failed') void onChanged();
    } finally {
      setRetryBusy(false);
    }
  };

  /** Stop the mockup: owner-build's Stop (stop_build stops the order's open run, here the mockup; its draft fails). */
  const stopMockup = async () => {
    if (retryBusy) return;
    setRetryBusy(true);
    setRetryError(null);
    try {
      await ownerFetch<{ stage: string | null; cancelled: boolean }>('owner-build', { body: JSON.stringify({ orderId: order.id, action: 'stop' }) });
      await onChanged();
    } catch (e) {
      setRetryError(e instanceof OwnerError && MOCKUP_WORDS[e.code] ? MOCKUP_WORDS[e.code]! : failWords(e));
      if (e instanceof OwnerError && e.code === 'not_building') void onChanged();
    } finally {
      setRetryBusy(false);
    }
  };

  const copy = async () => {
    setNote(null);
    try {
      await navigator.clipboard.writeText(copyForClaude(view));
      setNote('Copied. Paste it into the Claude app.');
    } catch {
      setNote("Couldn't copy. Try again.");
    }
  };

  const sentLine = order.briefVersion === 0
    ? (offered || pending || failed ? null : 'Not sent yet.')
    : `Version ${order.briefVersion} sent · ${order.briefChanges} of 3 changes used${beyond ? ' (final)' : ''}.`;

  return (
    <section className="nw-card fl-brief" aria-labelledby={`${ids.tabs}-h`}>
      <h2 id={`${ids.tabs}-h`}>The brief</h2>
      {sentLine && <p className="nw-sm">{sentLine}</p>}
      {offered && (
        <p className="nw-sm fl-draft__meta">
          Draft {offered.n}{offered.fit === 'fits' ? ' · Fits' : ''} · written {soonStamp(offered.createdAt)}
          {offered.ownerNote ? ` · from your note “${offered.ownerNote}”` : ''}
        </p>
      )}
      {offered?.fit === 'trimmed' && (
        <p className="fl-trim"><span aria-hidden="true">✂</span><span><b>Trimmed:</b> {offered.fitNote}</span></p>
      )}
      {shownMockup && (
        <MockupView mockup={shownMockup} label={drafts.length > 1 && shownFrom ? `Pictures for draft ${shownFrom.n}` : null} retry={canRetry} busy={retryBusy} error={retryError} onRetry={() => void retryMockup()}
          onStop={() => void stopMockup()} />
      )}
      {redrafting && <p className="nw-sm fl-drafting" role="status">{waiting !== null || (pending?.n ?? 1) > 1 ? 'Redrafting…' : 'Drafting the brief…'}</p>}
      {failed && !redrafting && <p className="nw-error">Draft failed: write it in the Claude app</p>}
      {offered && box.from !== offered.id && (
        <div className="fl-usedraft">
          <p className="nw-sm">Your own text is in the box, so draft {offered.n} didn't replace it.</p>
          <Key onPress={() => { setBox(fromDraft(offered)); setDone(null); }}>Use draft</Key>
        </div>
      )}
      {others.length > 0 && (
        <details className="fl-alldrafts">
          <summary>All drafts ({others.length} not in the box)</summary>
          {others.map((d) => (
            <div key={d.id} className="fl-alldrafts__one">
              <p className="nw-sm fl-draft__meta">
                Draft {d.n} · written {soonStamp(d.createdAt)}{d.ownerNote ? ` · from your note “${d.ownerNote}”` : ''}
              </p>
              {basic && d.mockup?.status === 'ready' && (
                <MockupView mockup={d.mockup} label={null} retry={false} busy={false} error={null} onRetry={() => {}} onStop={() => {}} />
              )}
              <Key onPress={() => { setBox(fromDraft(d)); setConfirm(null); setDone(null); }}>{`Use draft ${d.n}`}</Key>
            </div>
          ))}
        </details>
      )}
      <div className="fl-tabs" role="tablist" aria-label="Brief as">
        <Key role="tab" aria-selected={tab === 'text'} tone={tab === 'text' ? 'dark' : 'light'} onPress={() => setTab('text')}>Paste text</Key>
        <Key role="tab" aria-selected={tab === 'pdf'} tone={tab === 'pdf' ? 'dark' : 'light'} onPress={() => setTab('pdf')}>Upload PDF</Key>
      </div>

      {tab === 'text' ? (
        <div className="fl-brief__pane" role="tabpanel" aria-label="Paste text">
          <label className="nw-label" htmlFor={ids.text}>Brief text (what the client reads)</label>
          <textarea id={ids.text} className="nw-field fl-brief__text" value={text} aria-describedby={ids.count}
            onChange={(e) => { const t = e.target.value; setBox((b) => ({ ...b, text: t, from: t === '' ? null : b.from })); setDone(null); }} />
          <p id={ids.count} className={tooLong ? 'nw-error' : 'nw-sm'}>
            {text.length.toLocaleString('en-US')} / {MAX_BRIEF_CHARS.toLocaleString('en-US')} characters{tooLong ? ': too long to send' : ''}
          </p>
          {text.trim() && (
            <div className="fl-preview" aria-label="Preview" role="region">
              <p className="nw-label">Preview: what the client sees</p>
              <Markdown blocks={blocks} />
            </div>
          )}
        </div>
      ) : (
        <div className="fl-brief__pane" role="tabpanel" aria-label="Upload PDF">
          <label className="nw-label" htmlFor={ids.file}>The brief as a PDF (at most 8 MB)</label>
          <input id={ids.file} type="file" accept="application/pdf" className="fl-file" onChange={(e) => pick(e.target.files?.[0])} />
          {pdf && <p className="nw-sm">{pdf.name} · {(pdf.size / 1024 / 1024).toFixed(1)} MB</p>}
          {pdfError && <p className="nw-error" role="alert">{pdfError}</p>}
        </div>
      )}

      <div className="fl-brief__pane">
        <label className="nw-label" htmlFor={ids.plan}>Build plan (only you and the robot see this)</label>
        <textarea id={ids.plan} className="nw-field fl-brief__text fl-brief__plan" value={planShown} maxLength={MAX_PLAN}
          onChange={(e) => { const p = e.target.value; setBox((b) => ({ ...b, plan: p })); setDone(null); }} />
      </div>

      <QuoteFold mode={qMode} kind={qKind} fields={qFields} onFields={setQFields}
        settings={view.path2Settings} />

      <div className="fl-keys">
        {canRedraft && !asking && <Key onPress={() => { setAsking(true); setAskError(null); }}>Redraft…</Key>}
        <Key onPress={() => void copy()}>Copy for Claude</Key>
      </div>
      {note && <p className="fl-ok" role="status">{note}</p>}
      {asking && (
        <div className="fl-redraft">
          <label className="nw-label" htmlFor={ids.ask}>What should change? (at most {MAX_NOTE} characters)</label>
          <textarea id={ids.ask} className="nw-field fl-redraft__note" value={ask} maxLength={MAX_NOTE} placeholder="simpler, 3 screens"
            onChange={(e) => setAsk(e.target.value)} />
          {askError && <p className="nw-error" role="alert">{askError}</p>}
          <div className="nw-row">
            <Pill tone="dark" className="nw-grow" disabled={askBusy} onPress={() => void redraft()}>{askBusy ? 'Asking…' : 'Redraft'}</Pill>
            <Key disabled={askBusy} onPress={() => { setAsking(false); setAskError(null); }}>Cancel</Key>
          </div>
        </div>
      )}

      {error && <p className="nw-error" role="alert">{error}</p>}
      {done && <p className="fl-ok" role="status">{done}</p>}
      {canPreview && (
        <div className="fl-keys">
          <Key disabled={previewBusy || busy} onPress={() => void makePreview()}>{previewBusy ? 'Making the preview…' : 'Preview PDF'}</Key>
        </div>
      )}
      {previewError && tab === 'text' && <p className="nw-error" role="alert">{previewError}</p>}
      {shownPreview && (
        <div className="fl-previewpdf" role="status">
          <p className={shownPreview.designed ? 'fl-ok' : 'nw-error'}>
            Preview: {shownPreview.designed ? 'designed ✓' : <><b>PLAIN PDF</b>, because {shownPreview.why}</>}
          </p>
          <div className="fl-keys">
            <a className="nw-key" href={shownPreview.url} target="_blank" rel="noopener">Open preview PDF</a>
            <a className="nw-key" href={shownPreview.url} download={`NinthWindow-brief-${order.number}-preview.pdf`}>Save it</a>
          </div>
        </div>
      )}
      {goesOut && (
        <p className={designed ? 'fl-ok fl-goesout' : 'nw-error fl-goesout'}>
          Goes out as: {designed ? 'Designed brief ✓' : <><b>PLAIN PDF</b>, because {why}</>}
        </p>
      )}
      {confirm ? (
        <div className="fl-confirm" role="group" aria-label="Confirm">
          {confirm.kind === 'older' ? (
            <>
              <p>{sentFrom ? `The box holds draft ${sentFrom.n}` : 'The box holds your own text'}, not the newest draft ({offered?.n}). Send it anyway?</p>
              <p className="nw-sm">To send draft {offered?.n}, tap Use draft {offered?.n}, then Send.</p>
            </>
          ) : confirm.kind === 'mockup' && confirm.plain ? (
            <>
              <p>This brief will go as the plain PDF, without the pictures. Send it plain?</p>
              <p className="nw-sm">It goes plain because {confirm.plain}.</p>
            </>
          ) : confirm.kind === 'mockup' ? (
            <>
              <p>The mockup isn't ready yet. Send the plain brief?</p>
              <p className="nw-sm">{mockup?.status === 'running'
                ? 'The robot is still making the pictures (10 to 20 minutes). '
                : 'The pictures have not been started yet. '}
                If you send now, this order's brief goes as the plain PDF, without the designed pages, and stays plain.</p>
            </>
          ) : confirm.kind === 'preview' ? (
            <>
              <p>Send without the preview?</p>
              <p className="nw-sm">The client added the Clickable preview and no sketch is ready. If you send now, refund the $20 in Stripe.</p>
            </>
          ) : <p>This is beyond the 3 changes. The client's count stays at final. Send it anyway?</p>}
          <div className="nw-row">
            <Pill tone="dark" className="nw-grow" disabled={busy || !ready}
              onPress={() => {
                if (confirm.kind === 'older') return nextStep(confirm.extra);
                if (confirm.kind === 'mockup') return void send({ ...confirm.extra, plainOk: true });
                if (confirm.kind === 'preview') return void send({ ...confirm.extra, withoutPreview: true });
                // past the 3 changes: still asked about the plain PDF before it goes
                const extra = { ...confirm.extra, force: true };
                return askPlain && !extra.plainOk ? setConfirm({ kind: 'mockup', extra, plain: askPlain }) : void send(extra);
              }}>
              {confirm.kind === 'mockup' ? 'Send plain now' : 'Send anyway'}
            </Pill>
            {confirm.kind === 'older' && offered && (
              <Key disabled={busy} onPress={() => { setBox(fromDraft(offered)); setConfirm(null); setDone(null); }}>{`Use draft ${offered.n}`}</Key>
            )}
            <Key disabled={busy} onPress={() => { setConfirm(null); setError(null); }}>{confirm.kind === 'mockup' && !confirm.plain ? 'Wait for it' : 'Cancel'}</Key>
          </div>
        </div>
      ) : (
        <Pill tone="dark" wide disabled={busy || !ready} onPress={() => (older ? setConfirm({ kind: 'older', extra: {} }) : nextStep({}))}>
          {busy ? 'Sending…' : label}
        </Pill>
      )}
    </section>
  );
}

/**
 * The offered draft's mockup (plan 2026-12-16-brief-mockups): "Making the mockup…" while the robot works; "Mockup
 * ready" with the phone shots as small lazy thumbnails (each opens the full picture in a new tab; alt text from the
 * deck's screen names) and "Open designed PDF" (the robot's pages 1-5); "Mockup failed" with "Try the mockup again"
 * (owner-order mockup, for the newest draft; not while a Redraft is under way, which brings its own mockup). A running
 * mockup has "Stop the mockup" (owner-build stop): the run is cancelled and the mockup reads failed.
 */
function MockupView({ mockup, label, retry, busy, error, onRetry, onStop }: {
  mockup: NonNullable<BriefDraft['mockup']>; label: string | null; retry: boolean; busy: boolean; error: string | null; onRetry: () => void; onStop: () => void;
}) {
  return (
    <div className="fl-mockup">
      {label && <p className="nw-sm fl-mockup__for">{label}</p>}
      {mockup.status === 'running' && (
        <>
          <p className="nw-sm fl-drafting" role="status">Making the mockup…</p>
          <Key disabled={busy} onPress={onStop}>{busy ? 'Stopping…' : 'Stop the mockup'}</Key>
        </>
      )}
      {mockup.status === 'ready' && (
        <>
          <p className="fl-ok" role="status">Mockup ready</p>
          {mockup.shots.length > 0 && (
            <ul className="fl-mockup__shots" aria-label="Mockup screens">
              {mockup.shots.map((url, i) => (
                <li key={url}>
                  <a className="fl-mockup__shot" href={url} target="_blank" rel="noopener noreferrer">
                    <img src={url} alt={mockup.screens[i] || `Screen ${i + 1}`} loading="lazy" decoding="async" width={96} height={208} />
                  </a>
                </li>
              ))}
            </ul>
          )}
          {(mockup.fullShots?.length ?? 0) > 0 && (
            <>
              <p className="nw-sm">Full version preview</p>
              <ul className="fl-mockup__shots" aria-label="Full version screens">
                {mockup.fullShots!.map((url, i) => (
                  <li key={url}>
                    <a className="fl-mockup__shot" href={url} target="_blank" rel="noopener noreferrer">
                      <img src={url} alt={mockup.fullScreens?.[i] || `Full version screen ${i + 1}`} loading="lazy" decoding="async" width={96} height={208} />
                    </a>
                  </li>
                ))}
              </ul>
            </>
          )}
          {mockup.pdfUrl && (
            <a className="nw-key fl-mockup__pdf" href={mockup.pdfUrl} target="_blank" rel="noopener noreferrer">Open designed PDF</a>
          )}
        </>
      )}
      {mockup.status === 'failed' && (
        <>
          <p className="nw-error">Mockup failed</p>
          {retry && <Key disabled={busy} onPress={onRetry}>{busy ? 'Starting…' : 'Try the mockup again'}</Key>}
        </>
      )}
      {error && <p className="nw-error" role="alert">{error}</p>}
    </div>
  );
}
