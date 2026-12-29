import { createClient } from 'npm:@supabase/supabase-js@2.120.0';
import { DEFAULT_PRICES } from './pricing.ts';
import type { Path2Quote } from './offer.ts';
import type { MockupTheme } from './mockup.ts';

export interface DraftRow {
  id: string;
  resume_hash: string;
  email: string | null;
  answers: unknown;
  uploads: unknown;
  summary: unknown;
  rewrite_rounds: number;
  plan: string | null;
  source: string | null;
  expires_at: string; // ISO
  created_at?: string; // ISO (database default)
  /** Set when the day-5 reminder is claimed (daily job); null again if the send failed. */
  reminded_at?: string | null;
  /** Set with the consent when the client opts in to order-update texts at checkout (0015); cleared when they do not. */
  phone?: string | null;
  sms_consent_at?: string | null; // ISO
  sms_consent_version?: string | null;
}

export interface OrderRow {
  id: string;
  number: number;
  token_hash: string | null;
  client_email: string | null;
  first_name: string | null;
  plan: string | null;
  tier: string | null;
  fee_cents: number | null;
  total_cents: number | null;
  hold_cents: number | null;
  stage: string;
  payment_state: string | null;
  stripe_customer: string | null;
  stripe_payment_method: string | null;
  fee_intent: string | null;
  hold_intent: string | null;
  hold_expires_at: string | null; // ISO
  stripe_session_id: string | null;
  draft_id: string | null;
  source: string | null;
  summary: unknown;
  uploads: unknown;
  /** The client's answers, copied from the draft (0008); answers.ref_links are their link references. */
  answers?: unknown;
  /** Object path in the private `briefs` bucket (set by the owner, Plan 2). */
  brief_path?: string | null;
  approved_at?: string | null; // ISO
  created_at?: string; // ISO (database default)
  /** Order-update texts (0015): E.164 phone and the consent, copied from the draft; set once the client has replied STOP. */
  phone?: string | null;
  sms_consent_at?: string | null; // ISO
  sms_consent_version?: string | null;
  sms_opted_out_at?: string | null; // ISO
  /** Briefs (0016): the current version (0 before the first brief) and the client's changes used (0..3). */
  brief_version?: number;
  brief_changes?: number;
  /** The second chance (0018): the end of the 3-day window to confirm the card again (null until it opens), and
   * whether the client started the one new hold. */
  second_chance_until?: string | null; // ISO
  second_chance_used?: boolean;
  /** Build robot (0021): the app's studio slug (nw- and 10 letters), the build plan text, the latest preview and live URLs, and the 48 h delivery promise. */
  app_slug?: string | null;
  build_plan?: string | null;
  preview_url?: string | null;
  app_url?: string | null;
  build_due_at?: string | null; // ISO
  /** The order path (0023): first delivery, the plan's end (moved later by paused time) and round limits, the clock's
   * pause, closing and the checked handover, and the end of hosting. */
  delivered_at?: string | null; // ISO
  plan_ends_at?: string | null; // ISO
  rounds_max?: number | null;
  rounds_per_day?: number | null;
  paused_at?: string | null; // ISO
  closing_at?: string | null; // ISO
  handover_ready_at?: string | null; // ISO
  handover_sent_at?: string | null; // ISO
  handover_zip_path?: string | null;
  hosted_until?: string | null; // ISO
  /** A Stripe test-mode order (0025): the webhook records `not livemode`; older orders stay false. */
  test?: boolean;
  /** The Clickable preview (0029): bought at checkout, the latest ok sketch, and the $20 refund when the brief went out
   * without one ('owed', then 'refunded' by hand in Stripe). */
  add_preview?: boolean;
  sketch_url?: string | null;
  preview_refund?: PreviewRefund | null;
}

export type BuildStatus = 'starting' | 'running' | 'ok' | 'failed' | 'stopped';
/** 'mockup' (0040): the robot's still screens and designed brief for one draft; like a sketch, not a build. */
export type BuildKind = 'sketch' | 'build' | 'round' | 'handover' | 'deliver' | 'mockup';
/** What a deliver build is for (0023): the first delivery, rounds in testing, or the final (handover) version. */
export type DeliverPurpose = 'first' | 'rounds' | 'handover' | 'final';
/** The robot's full-version report (0044): what it built, what it left and why, and its halfway note. */
export type FullReport = { built: string[]; left: string[]; note: string | null };
/** The studio's quality report (0049): whether a separate tester used the app, in how many rounds, what it tried, the faults
 * still there, and what only a real phone can answer. */
export type Quality = {
  tested: boolean; rounds: number; tried: string[]; phone: string[];
  faults: { severity: 'serious' | 'minor'; where: string; what: string }[];
};
export interface BuildRow {
  id: number; order_id: string; kind: BuildKind; from_stage: string; started_by: 'owner' | 'auto';
  status: BuildStatus; run_id: number | null; note: string | null; preview_url: string | null; commit_sha: string | null;
  summary: string | null; started_at: string; finished_at: string | null;
  /** The rounds a round or deliver build covers (0023), oldest first. */
  round_ids: number[];
  purpose: DeliverPurpose | null;
  /** The draft a mockup is for (0040); null for every other kind. */
  draft_id: number | null;
  /** The robot's full-version report on a head start (0044), else null (absent on rows made before). */
  full_report?: FullReport | null;
  /** What the studio's quality checks found (0049), else null. */
  quality?: Quality | null;
  /** The ids of the phone-check items the owner ticked (0049, _shared/phoneCheck.ts). */
  phone_check?: string[];
}
export type StartOutcome = 'started' | 'not_found' | 'wrong_stage' | 'no_plan' | 'busy' | 'no_rounds' | 'rounds_open' | 'nothing_to_deliver'
  | 'no_preview' | 'limit' | 'no_draft' | 'wrong_plan';
export type FinishOutcome = 'testing' | 'round_testing' | 'delivered' | 'round_delivered' | 'handover_ready' | 'complete' | 'reverted' | 'already'
  | 'sketch_ready' | 'mockup_ready' | 'full_ready';
/** The robot's head start on the full version (0043): a build of kind 'build' started at stage full_build. */
export const isHeadStart = (b: Pick<BuildRow, 'kind' | 'from_stage'>) => b.kind === 'build' && b.from_stage === 'full_build';
/** What a mockup run reports when it finished ok (0040): paths in the private `brief-mockups` bucket, and the checked theme. */
export interface MockupResult { pdf: string; shots: string[]; theme: MockupTheme }
export type RoundStatus = 'queued' | 'building' | 'testing' | 'delivered' | 'returned';
/** One round of changes a client sent (0023). raw_words is for the owner only, never the robot. */
export interface RoundRow {
  id: number; order_id: string; number: number; status: RoundStatus; sent_at: string; due_at: string | null;
  delivered_at: string | null; counted: boolean; raw_words: string | null;
}
export type NoteKind = 'change' | 'question';
export type NoteTag = 'style' | 'layout' | 'wording' | 'feature' | 'bug' | 'praise' | 'complaint' | 'other';
export type NoteRuling = 'struck' | 'let_through';
/** One line a client sends in a round (submit_round's items, 0024). photo_path is an object in the private
 * `note-photos` bucket, always under '<order id>/'. */
export interface NoteItem {
  text: string; kind: NoteKind; tag: NoteTag | null; flagged: boolean; flag_reason: string | null; photo_path?: string | null;
}
/** One stored line of a round (0024), in the order sent (position from 1). ruling is the owner's call on a line. */
export interface NoteRow {
  id: number; round_id: number; order_id: string; position: number; text: string; kind: NoteKind; tag: NoteTag | null;
  flagged: boolean; flag_reason: string | null; ruling: NoteRuling | null; ruling_reason: string | null; photo_path: string | null;
}
/** SQL rounds_left (0024): lifetime, or per ET day when perDay; open is false with the first reason that applies. */
export interface RoundsLeft { left: number; perDay: boolean; open: boolean; reason: 'closing' | 'ended' | 'not_delivered' | 'none_left' | null }
/** SQL key_order (0024): the order behind an active notes key. slug is the app's (orders.app_slug). */
export interface KeyOrder {
  orderId: string; slug: string | null; plan: string | null; stage: string; closingAt: string | null; planEndsAt: string | null;
  pausedAt: string | null; roundsLeft: RoundsLeft;
}
export type RedeemOutcome = 'ok' | 'bad_code' | 'expired' | 'used';
export type SubmitOutcome = 'sent' | 'closed' | 'none_left' | 'too_many' | 'bad';
/** A paired device's notes key (0024), stored as its hash. */
export interface NotesKeyRow {
  id: number; order_id: string; key_hash: string; created_at: string; last_used_at: string | null; revoked_at: string | null; last_check: unknown;
}
export interface PairCodeRow { code_hash: string; order_id: string; expires_at: string; used_at: string | null }
/** One row of SQL search_clients (0046): an order, or an unpaid draft (number, name, stage and payment state null). */
export interface ClientHit {
  kind: 'order' | 'draft'; id: string; number: number | null; first_name: string | null; email: string | null; phone: string | null;
  stage: string | null; payment_state: string | null; created_at: string; erased: boolean;
}
export type EraseOutcome = 'erased' | 'not_found' | 'open' | 'busy';
/** The Floor's Plan tab (0047). `doc` is the owner's plan as owner-plan checked it. */
export interface PlanNoteRow {
  id: string; win: string | null; pri: number; raw: string; title: string | null; points: string[]; asks: string[];
  sent_at: string | null; created_at: string; updated_at: string;
}
export type PlanState = 'd' | 'p' | 'o' | 'l';
export interface PlanAll {
  doc: Record<string, unknown> | null; updatedAt: string | null;
  ticks: { item: string; state: PlanState; at: string }[];
  notes: PlanNoteRow[];
  dates: { id: string; title: string; on_date: string }[];
}
/** SQL claim_cancel_refund (0025). */
export type CancelOutcome = 'claimed' | 'wrong_stage' | 'busy' | 'not_paid';
export type CleanupReason = 'deleted' | 'refunded' | 'expired' | 'declined';
export type CleanupStatus = 'pending' | 'running' | 'done' | 'failed';
/** A Cloudflare project the studio `cleanup` job removes (0025), by slug; no order link (the order may be gone). */
export interface CleanupRow {
  id: number; slug: string; reason: CleanupReason; status: CleanupStatus; attempts: number; created_at: string; tried_at: string | null;
}
/** An order the hourly job acts on (handover candidates, reminders, auto-sends). */
export interface OrderDue { orderId: string; number: number; plan: string | null }
/** SQL missed_promises (0027): a first build (roundId null) or a round past its due time and not delivered. */
export interface MissedPromise { orderId: string; number: number; plan: string | null; roundId: number | null; roundNumber: number | null }
/** The handover zip's path in the private `handovers` bucket, as finish_build (0023) records it. */
export const handoverZipPath = (slug: string, buildId: number) => `${slug}/handover-b${buildId}.zip`;
/** The plan rules (0023 finish_build): plan length and round limits from the first delivery. Unknown plans get Starter's. */
export const PLAN_RULES: Record<string, { hours: number; roundsMax: number | null; roundsPerDay: number | null }> = {
  basic: { hours: 7 * 24, roundsMax: 1, roundsPerDay: null },
  starter: { hours: 72, roundsMax: 3, roundsPerDay: null },
  two_weeks: { hours: 14 * 24, roundsMax: 14, roundsPerDay: null },
  thirty_days: { hours: 30 * 24, roundsMax: null, roundsPerDay: 3 },
};

/** One version of an order's brief (0016). markdown is null for an uploaded PDF. draft_id: the draft it came from (0029,
 * null when pasted or typed); example: the owner's "Use as example". */
export interface BriefRow {
  id: number; version: number; markdown: string | null; pdf_path: string; counted: boolean; created_at: string;
  draft_id: number | null; example: boolean;
  /** Brief mockups (0040): sent as the designed PDF (the robot's pages 1-5 and the options page), with the draft's shots
   * (paths in the private `brief-mockups` bucket; null for a plain PDF). */
  designed: boolean; mockup_shots: string[] | null;
}
/** An example brief for the draft writer: its Markdown, its order's build plan, and that client's first name (never sent:
 * buildDraftRequest strips it from the example). */
export type ExampleBrief = { markdown: string; build_plan: string; first_name: string | null };

/** SQL send_brief's outcomes; version and changes are the order's afterwards (null only for not_found). */
export type BriefOutcome = 'sent' | 'updated' | 'stale' | 'limit' | 'wrong_stage' | 'not_paid' | 'not_found';
/** draftId: the draft the brief came from (0029; recorded only when it is a draft of the same order). */
export interface SendBrief {
  orderId: string; expectedVersion: number; markdown: string | null; pdfPath: string; force: boolean; draftId?: number | null;
  /** Plan 4a (0031): the brief auto-send, recorded as auto: true on the brief_sent / brief_updated event. */
  auto?: boolean;
  /** Brief mockups (0040): the PDF is the designed one, and the draft's shots shown with it (stored on the brief row). */
  designed?: boolean;
  mockupShots?: string[] | null;
}

/** The Clickable preview's $20 (0029): owed when the brief went out without a sketch, refunded once done by hand. */
export type PreviewRefund = 'owed' | 'refunded';
export type DraftStatus = 'queued' | 'running' | 'ready' | 'failed';
/** One Claude draft of an order's brief and build plan (0029). n counts the order's drafts (1 = automatic, at most 5). */
export interface BriefDraftRow {
  id: number; order_id: string; n: number; status: DraftStatus; brief_md: string | null; build_plan: string | null;
  fit: 'fits' | 'trimmed' | null; fit_note: string | null; title: string | null; owner_note: string | null; model: string | null;
  error_code: string | null; attempts: number; created_at: string; started_at: string | null; finished_at: string | null;
  /** Plan 4a (0032): the hours estimate for the quoted job and the suggestions (null on drafts made before). */
  estimate_hours: number | null; suggestions: string[] | null;
  /** Brief mockups (0040): the brief cut into pieces for the designed PDF (null on drafts made before). */
  deck: BriefDeck | null;
  /** The draft's mockup (0040): its latest run and, once ready, the designed PDF (pages 1-5), the shots and the theme,
   * as paths in the private `brief-mockups` bucket. */
  mockup_status: MockupStatus; mockup_build_id: number | null; mockup_pdf_path: string | null; mockup_shots: string[] | null;
  mockup_theme: MockupTheme | null;
}
export type MockupStatus = 'none' | 'running' | 'ready' | 'failed';
/** The brief cut into short pieces for the designed PDF (checked by checkDeck in briefDraft.ts). */
export interface BriefDeck {
  headline: string; pitch: string; why: string; success: string[]; goals: string[]; notNow: string[]; failure: string[];
  steps: { title: string; text: string }[]; screens: string[];
  /** The quoted bigger version's 2 preview screens (owner 2026-12-17); absent on older decks or when Claude's was off. */
  full?: DeckFull;
}
/** kind: 'full' for a trimmed idea's full version, 'recommended' for an idea that fits (set by cleanDraft from the fit). */
export interface DeckFull { kind?: 'full' | 'recommended'; screens: string[]; adds: string[] }
/** A checked draft from Claude, ready to store. */
export interface DraftResult {
  brief: string; buildPlan: string; fit: 'fits' | 'trimmed'; fitNote: string; title: string; model: string;
  estimateHours: number; suggestions: string[]; deck: BriefDeck | null;
}
/** SQL queue_brief_draft (0029). draftId: the new draft (queued), or the open one / draft 1 (busy); null otherwise. */
export type DraftQueueOutcome = 'queued' | 'busy' | 'limit' | 'wrong_stage' | 'not_found';
/** SQL finish_brief_draft (0029): alert when the order still waits for a brief sent since the draft was queued. */
export type DraftFinishOutcome = 'alert' | 'quiet' | 'already';
/** SQL stale_brief_drafts (0029): failed is true for a draft this call just failed (its second stale sighting: nothing to kick). alert is true
 * only for such a draft whose order still waits for a brief with none sent since the draft was created (finish_brief_draft's rule). */
export interface StaleDraft { id: number; orderId: string; attempts: number; failed: boolean; alert: boolean }
/** SQL brief_auto_due (0031): an order still waiting for its first brief whose newest draft is ready, from 1 hour before (0039)
 * its auto-send (dueAt = the draft's finishedAt + settings.brief_auto_hours). ISO times. */
export interface BriefAutoDue { orderId: string; number: number; plan: string | null; draftId: number; finishedAt: string; dueAt: string }

/** order-approve's atomic claim (SQL claim_approve). intent/attempt are set only when claimed. */
export interface ApproveClaim {
  outcome: 'claimed' | 'wrong_stage' | 'hold_not_active' | 'in_progress' | 'not_found';
  /** The hold PaymentIntent locked by the claim. */
  intent: string | null;
  /** Id of the capture_started event: unique per claim and per takeover (Idempotency-Key capture-<intent>-<attempt>). */
  attempt: number | null;
}
/** order-decline's atomic claim (SQL claim_decline). intent is set only when there is a hold to cancel. */
export interface DeclineClaim { newState: string; intent: string | null; attempt: number }

/** The settings row: owner-editable prices plus the paid-order counter and founding limit. */
export interface Pricing { prices: unknown; paidOrdersCount: number; foundingLimit: number }

export interface NewOrder {
  eventId: string;
  sessionId: string;
  draftId: string;
  plan: string;
  tier: string;
  fee: number;
  total: number;
  hold: number;
  email: string;
  firstName: string;
  tokenHash: string;
  customer: string | null;
  feeIntent: string | null;
  paymentMethod: string | null;
  /** The Clickable preview price paid with the fee, in cents; 0 when not bought. */
  preview: number;
}

/** created: new order. existing: this session's order (retry). duplicate: the draft was already paid under another
 * session (duplicate_payment event, no order). rejected: no draft and no order (checkout_rejected event, orderId null). */
export type CheckoutOutcome = 'created' | 'existing' | 'duplicate' | 'rejected';

export type MoveResult = 'moved' | 'already' | 'missing';

export type DraftPatch = Partial<Omit<DraftRow, 'id'>>;
export type VisitKind = 'open' | 'start' | 'save' | 'summary' | 'checkout' | 'paid';

/** The operations edge functions need. Real impl: supabase-js service role; tests use fakes. */
export interface Db {
  /** Atomically increments and returns the counter for (key, windowStart). */
  hitRate(key: string, windowStart: Date): Promise<number>;
  findDraftByHash(hash: string): Promise<DraftRow | null>;
  /** Pass `id` to choose the draft id (draft-save does, to derive the resume token from it). */
  insertDraft(row: Omit<DraftRow, 'id' | 'rewrite_rounds'> & { id?: string }): Promise<void>;
  updateDraft(hash: string, patch: DraftPatch): Promise<void>;
  insertVisit(kind: VisitKind, source: string | null): Promise<void>;
  /** Atomically claims upload paths for a draft (server-owned `uploads`). Null when the 10-file cap would be exceeded. */
  claimUploadSlots(draftId: string, count: number): Promise<string[] | null>;
  /** Atomically claims one rewrite round (cap 3). Returns the new rewrite_rounds, or null at the cap / unknown draft. */
  claimRewriteRound(hash: string): Promise<number | null>;
  /** Gives a claimed round back (a failed rewrite never consumes one). */
  releaseRewriteRound(hash: string): Promise<void>;
  /** Signed upload URL for a path in the private `uploads` bucket (cannot overwrite; not single use, see decisions.md). */
  createSignedUploadUrl(path: string): Promise<string>;
  /** SQL remove_upload: atomically drops `path` from the draft's uploads when it is listed there and lies under
   * `drafts/<draftId>/`. True when it was removed. */
  removeUpload(draftId: string, path: string): Promise<boolean>;
  /** Deletes one object from the `uploads` bucket; an object that is already gone is fine. */
  deleteUploadObject(path: string): Promise<void>;

  getPricing(): Promise<Pricing>;
  /**
   * One transaction (SQL create_order_from_checkout): records the Stripe event, creates the order
   * (or returns the existing one for this session with created=false), claims a paid-order slot,
   * writes order_events and deletes the draft.
   */
  createOrderFromCheckout(o: NewOrder): Promise<{ orderId: string | null; created: boolean; outcome: CheckoutOutcome }>;
  getOrder(id: string): Promise<OrderRow | null>;
  findOrderByTokenHash(hash: string): Promise<OrderRow | null>;
  findOrderByHoldIntent(pi: string): Promise<OrderRow | null>;
  /** The order a Checkout Session created (orders.stripe_session_id is unique), or null before the webhook made it. */
  findOrderBySessionId(sessionId: string): Promise<OrderRow | null>;
  /** Guarded transition + order_events row in one transaction. False (nothing written) when the state is not in `from`. */
  setPaymentState(
    orderId: string, from: string[], to: string, kind: string, detail: Record<string, unknown>,
    patch?: { holdIntent?: string | null; holdExpiresAt?: string | null; paymentMethod?: string | null },
  ): Promise<boolean>;
  /**
   * order-approve step 1 (SQL claim_approve, row lock): while stage='brief' and payment_state='held' with an unexpired
   * hold, moves payment_state to 'capturing' and writes capture_started. A 'capturing' claim older than 5 minutes
   * is taken over with a new attempt. Anything else claims nothing.
   */
  claimApprove(orderId: string): Promise<ApproveClaim>;
  /**
   * SQL complete_approve: stage brief with payment_state capturing (or held, when the webhook reports a capture whose
   * answer was lost and the client had started an approval: a capture_started event exists) -> approved / captured /
   * approved_at, `approved` event. False from any other state (the webhook then alerts the owner).
   */
  completeApprove(orderId: string, detail: Record<string, unknown>): Promise<boolean>;
  /**
   * order-decline step 1 (SQL claim_decline, row lock): stage brief -> declined, unless an approval is capturing.
   * payment_state becomes 'releasing' when there is a hold to cancel, else 'released' (an expired hold stays
   * 'hold_expired'); order_declined event. An order already declined/releasing is claimed again for a retry
   * (release_retry event). Null when nothing was claimed.
   */
  claimDecline(orderId: string): Promise<DeclineClaim | null>;
  /**
   * SQL close_for_client (0017, row lock): the owner closes an order for the client. The claim_decline claim with event
   * order_closed_by_owner, from stage 'brief' only. Null when nothing was claimed.
   */
  closeForClient(orderId: string): Promise<DeclineClaim | null>;
  /** SQL open_second_chance (0018, row lock): stage brief + hold_expired and the window never opened -> until = now() + 3
   * days, hold_lapsed_notified event. Returns until (ISO), or null when nothing opened. */
  openSecondChance(orderId: string): Promise<string | null>;
  /** SQL start_second_chance_hold (0018): inside the window, unused, hold_expired -> used, hold_intent = intent,
   * hold_failed, second_chance_hold event. False when refused. */
  startSecondChanceHold(orderId: string, intent: string): Promise<boolean>;
  /** SQL close_brief_only (0018): stage brief, window passed, hold_expired | hold_failed -> declined (hold_failed ->
   * released), brief_only event. False when refused. */
  closeBriefOnly(orderId: string): Promise<boolean>;
  /** SQL lapsed_second_chances (0018): the orders close_brief_only would close now. */
  lapsedSecondChances(): Promise<LapsedChance[]>;
  /** 10-minute signed download URL for a path in the private `briefs` bucket. */
  createBriefUrl(path: string): Promise<string>;
  /** Writes a new PDF to the private `briefs` bucket (no upsert: every send attempt has its own path). */
  uploadBriefPdf(path: string, pdf: Uint8Array): Promise<void>;
  /** Deletes one object from the `briefs` bucket; an object that is already gone is fine. */
  deleteBriefObject(path: string): Promise<void>;
  /** Objects in the `briefs` bucket (paths `<orderId>/<file>`, at most 2000 scanned) with their creation time (ISO). */
  listBriefObjects(): Promise<{ path: string; created: string }[]>;
  /** True when a `briefs` row (a sent version) or an order's `brief_path` points at this path. */
  briefPathReferenced(path: string): Promise<boolean>;
  /** Orders closed brief-only by the hourly job in the last 3 days whose brief_only_closed email is not marked sent. */
  unsentClosedEmails(): Promise<string[]>;
  /** SQL send_brief (0016, row lock): sends the first brief or an update when the order is still at expectedVersion. */
  sendBrief(b: SendBrief): Promise<{ outcome: BriefOutcome; version: number | null; changes: number | null }>;
  /** Signed download URL for a path in the private `uploads` bucket: 5 minutes (the owner's view of order photos), or
   * `seconds` (brief-draft: 600, for Claude to fetch the reference photos). */
  createUploadUrl(path: string, seconds?: number): Promise<string>;
  /** A 5-minute signed read URL for a round's note photo (the private `note-photos` bucket, paths '<order id>/…'). */
  createNotePhotoUrl(path: string): Promise<string>;
  /** A signed upload URL (Supabase's 2 hours, no upsert) for a note photo in the private `note-photos` bucket. */
  createNotePhotoUploadUrl(path: string): Promise<string>;
  /** A signed upload URL (Supabase's 2 hours) for the handover zip in the private `handovers` bucket. Upsert: a re-run
   * of the studio's publish job asks again and PUTs the same path (`x-upsert: true`). */
  createHandoverUploadUrl(path: string): Promise<string>;
  /** Orders newest first (optionally one stage), at most `limit`. */
  listOrders(o: { stage?: string; limit: number }): Promise<OrderRow[]>;
  /** SQL order_stage_counts (0017): orders per stage (stages with none are absent). */
  stageCounts(): Promise<Record<string, number>>;
  /** The order's events, oldest first. */
  listOrderEvents(orderId: string): Promise<{ kind: string; at: string; detail: Record<string, unknown> }[]>;
  /** Alerts not yet dismissed. */
  listOpenAlerts(): Promise<OwnerAlertRow[]>;
  /** Every version of the order's brief, oldest first. */
  listBriefs(orderId: string): Promise<BriefRow[]>;
  setOrderUploads(orderId: string, uploads: { path: string }[]): Promise<void>;
  /** Claims an email_* send for an order: true only for the first caller (unique partial index), or for a
   * taker-over of a claim still unsent after 10 minutes. */
  claimOrderEmail(orderId: string, kind: string): Promise<boolean>;
  markOrderEmailSent(orderId: string, kind: string): Promise<void>;
  /** True once the email_* claim is marked sent. */
  orderEmailSent(orderId: string, kind: string): Promise<boolean>;
  /** Gives the claim back after a failed send so a retry can send. */
  releaseOrderEmail(orderId: string, kind: string): Promise<void>;
  addOrderEvent(orderId: string | null, kind: string, detail: Record<string, unknown>): Promise<void>;
  /** True once every step of this Stripe event has finished. */
  stripeEventDone(id: string): Promise<boolean>;
  markStripeEventDone(id: string, type: string): Promise<void>;
  /** Moves an object inside the `uploads` bucket. 'already' when only the destination exists, 'missing' when neither does. */
  moveUpload(from: string, to: string): Promise<MoveResult>;

  // Daily job (migration 0007). Every time condition uses the database clock.
  /** Ids of drafts due a day-5 reminder: an email, created 5+ days ago, not yet expired, reminded_at null. */
  dueDraftReminders(): Promise<string[]>;
  /** Atomically claims the reminder (sets reminded_at) when the draft is still due and its resume_hash is `hash`.
   * Returns the email to send to, or null when there is nothing to claim. */
  claimDraftReminder(draftId: string, hash: string): Promise<string | null>;
  /** Gives a claimed reminder back (reminded_at null) after a failed send. */
  releaseDraftReminder(draftId: string): Promise<void>;
  /** Ids of drafts the job may delete: expired more than 4 days ago (grace period, 0010) and not referenced by orders.draft_id. */
  expiredDrafts(): Promise<string[]>;
  /** Removes every object under `drafts/<id>/` in the `uploads` bucket; returns how many were removed (0 if none). */
  removeDraftObjects(draftId: string): Promise<number>;
  /** Every folder under `drafts/` in the `uploads` bucket (at most 1000) with the newest object's time (ISO); a folder with no objects is left out. */
  listDraftFolders(): Promise<{ draftId: string; newest: string }[]>;
  /** True while the draft has a row, or an order was made from it (its photos may still be on their way to the order). */
  draftExists(draftId: string): Promise<boolean>;
  /** Deletes the draft row if it is (still) deletable under the expiredDrafts rule. */
  deleteExpiredDraft(draftId: string): Promise<boolean>;
  /** Writes hold_expiring for held orders (stage submitted/brief) whose hold ends within 24 h, at most once per order per
   * UTC day. Returns how many events were written. */
  flagExpiringHolds(): Promise<number>;
  /** Deletes rate_hits windows older than 1 day; returns how many. */
  purgeRateHits(): Promise<number>;
  /** Orders in payment_state 'capturing' whose latest capture_started is older than 10 minutes. */
  stuckCapturingOrders(): Promise<{ id: string; holdIntent: string | null }[]>;
  /** SQL revert_stale_capture: capturing -> held | hold_expired (capture_reconciled event) only while no capture_started
   * is newer than 10 minutes, so a fresh order-approve takeover is never reverted. False when nothing changed. */
  revertStaleCapture(orderId: string, to: 'held' | 'hold_expired', detail: Record<string, unknown>): Promise<boolean>;
  /** SQL flag_stuck_orders (0010): writes stuck_fee_paid (fee_paid over an hour after the order was made) and
   * stuck_order_email (order_received unsent over an hour, for 7 days) at most once per order, kind and UTC day.
   * Returns what it wrote: order numbers and reasons only. */
  flagStuckOrders(): Promise<StuckOrder[]>;
  /** SQL add_owner_alert (0013): the new alert's id, or null when the dedupe key already exists. */
  addOwnerAlert(a: { orderId: string | null; kind: AlertKind; dedupeKey: string; priority: -1 | 0 | 1 | 2; title: string }): Promise<number | null>;
  markAlertSent(id: number): Promise<void>;
  noteAlertAttempt(id: number): Promise<void>;
  /** Unsent alerts with fewer than 5 attempts, made within 2 days. */
  unsentAlerts(): Promise<OwnerAlertRow[]>;
  /** Dismisses the order's open alerts of these kinds; returns how many. */
  dismissAlerts(orderId: string, kinds: AlertKind[]): Promise<number>;
  /** False when the alert is unknown or already dismissed. */
  dismissAlert(id: number): Promise<boolean>;
  /** SQL dismiss_alert_by_key (0025): dismisses the open alert with this dedupe key only. False when none is open. */
  dismissAlertByKey(dedupeKey: string): Promise<boolean>;
  /** SQL briefs_due_soon (0014): paid orders at stage 'submitted' whose brief is due within `hours` (or is late). */
  briefsDueSoon(hours: number): Promise<DueBrief[]>;
  /** SQL holds_ending_soon (0014, `final` from 0020): held orders (stage submitted/brief) whose hold ends within 24 h. */
  holdsEndingSoon(): Promise<EndingHold[]>;
  /**
   * SQL alertable_events (0014, 0020): the owner-facing order events of the last 2 days, with the order's number and
   * plan. A daily stuck event (stuck_fee_paid, stuck_order_email, stuck_hold_orphaned) is listed only while it is its
   * order's newest of that kind, not yet repeated, and the owner has not tapped Done on an alert for that order and
   * kind; `repeatOf` is then the order's open alert for that kind, when there is one (re-send it, add no row).
   */
  alertableEvents(): Promise<AlertableEvent[]>;
  /**
   * SQL repeat_owner_alert (0020): the daily repeat of an open stuck alert for a new stuck event. Marks it unsent
   * (attempts back to 0) and records owner_alert_repeated { alert, event }. Null when the alert is dismissed or unknown,
   * or this event was already repeated.
   */
  repeatOwnerAlert(alertId: number, eventId: number): Promise<OwnerAlertRow | null>;
  /** SQL mark_sms_opted_out (0015): the client replied STOP. True the first time; false when already recorded or unknown. */
  markSmsOptedOut(orderId: string): Promise<boolean>;
  getOwnerSettings(): Promise<OwnerSettings>;
  updateOwnerSettings(p: Partial<OwnerSettings>): Promise<void>;
  /** SQL add_ai_spend (0042): one priced Claude call, or one robot run's cost as the studio reported it. False (nothing
   * written) for a second robot row with the same ref (build id). Throws on a value the table's checks refuse. */
  addAiSpend(r: NewAiSpend): Promise<boolean>;
  /** SQL ai_spend_month (0042): ai_spend's total in US dollars for the current UTC calendar month (0 when none). */
  aiSpendMonth(): Promise<number>;
  /** SQL start_build (0021, per kind in 0023): build -> stage building; round, deliver and handover leave the stage
   * (R3). busy while the order has an open build. A mockup (0040) needs `draftId`: the order's newest draft, ready, with
   * a deck (else no_draft), at stage submitted, on a $39 order (plan basic, else wrong_plan), at most 8 per order (limit);
   * it sets the draft running. A build at stage full_build (0043) is the robot's head start on the full version: the job
   * in_progress (else wrong_stage), a build plan (no_plan), one by 'auto' or three in all, six from the halfway check on, failed
   * ones not counted for the owner (limit; 0048, 0050); the stage stays. */
  startBuild(orderId: string, kind: BuildKind, by: 'owner' | 'auto', note: string | null, draftId?: number): Promise<{ outcome: StartOutcome; buildId: number | null }>;
  /** SQL build_run_started: starting -> running with the GitHub run id. False for any other status. */
  buildRunStarted(buildId: number, runId: number): Promise<boolean>;
  /** SQL finish_build (0023): the effect per kind (see FinishOutcome), 'reverted' on failure, or 'already' when the build
   * was not open or the order left the build's stage (the build is then failed with 'stage_changed'). A head start (0043)
   * is kept at full_build or complete: ok -> 'full_ready' (only the build row changes), failed -> 'reverted' (the stage stays). */
  finishBuild(buildId: number, r: { ok: boolean; previewUrl: string | null; commit: string | null; summary: string | null; mockup?: MockupResult }): Promise<FinishOutcome>;
  /** SQL mockup_due (0040): submitted, paid $39 orders (plan basic) whose newest draft is ready with a deck and has no mockup
   * yet, with no build open and fewer than 8 mockups; the 10-minute job starts one for each. dueAt (ISO) is the draft's
   * auto-send time (finished_at + settings.brief_auto_hours, as brief_auto_due). */
  mockupDue(): Promise<{ orderId: string; number: number; draftId: number; dueAt: string }[]>;
  /** A signed upload URL (Supabase's 2 hours, upsert) in the private `brief-mockups` bucket ('<orderId>/d<draftId>-b<buildId>/…'). */
  createMockupUploadUrl(path: string): Promise<string>;
  /** True when the object exists in the `brief-mockups` bucket. */
  mockupObjectExists(path: string): Promise<boolean>;
  /** The object's bytes from the `brief-mockups` bucket; throws storage_error when it cannot be read. */
  downloadMockup(path: string): Promise<Uint8Array>;
  /** A 10-minute signed read URL for an object in the `brief-mockups` bucket. */
  signMockupUrl(path: string): Promise<string>;
  /** SQL stop_build: the owner's Stop. The run id (if any) is for cancelling the GitHub run. */
  stopBuild(orderId: string): Promise<{ outcome: 'stopped' | 'none'; runId: number | null }>;
  getBuild(buildId: number): Promise<BuildRow | null>;
  /** Stores the robot's full-version report on a build (0044). */
  setFullReport(buildId: number, report: FullReport): Promise<void>;
  setQuality(buildId: number, quality: Quality): Promise<void>;
  setPhoneCheck(buildId: number, ticks: string[]): Promise<void>;
  latestBuild(orderId: string): Promise<BuildRow | null>;
  /** Every build of the order, oldest first. */
  listBuilds(orderId: string): Promise<BuildRow[]>;
  /** True when an ok build of the order exists with an id below `beforeBuildId`. A sketch or a mockup is not a build: never counted. */
  hadOkBuild(orderId: string, beforeBuildId: number): Promise<boolean>;
  /** SQL fail_stale_builds: open builds older than `hours` finish as failed ('no_report'). */
  failStaleBuilds(hours: number): Promise<{ orderId: string; buildId: number; number: number; plan: string | null }[]>;
  /** SQL auto_build_candidates: approved orders past settings.auto_build_hours with no build yet (sketches not counted, 0029;
   * mockups neither, 0040). */
  autoBuildCandidates(): Promise<{ orderId: string; number: number; plan: string | null; hasPlan: boolean }[]>;
  /** SQL set_build_plan: false when the order is unknown or at a stage where the plan no longer matters. Null or blank clears it. */
  setBuildPlan(orderId: string, text: string | null): Promise<boolean>;
  /** SQL close_job (0023): Close job / I'm happy. 'closing', 'already', or 'wrong_stage' (not delivered). */
  closeJob(orderId: string, by: string): Promise<'closing' | 'wrong_stage' | 'already'>;
  /** SQL handover_candidates: delivered orders closing or past their plan's end, nothing open, no handover yet. */
  handoverCandidates(): Promise<OrderDue[]>;
  /** SQL handover_send_due: handovers ready settings.handover_auto_hours ago, not sent, no open build. */
  handoverSendDue(): Promise<OrderDue[]>;
  /** SQL handover_remind_due: as handoverSendDue, one hour earlier. */
  handoverRemindDue(): Promise<OrderDue[]>;
  /** The order's rounds, oldest first. */
  listRounds(orderId: string): Promise<RoundRow[]>;
  /** SQL save_last_check (0024): the panel's latest check answer, on an active key. False for a revoked or unknown key. */
  saveLastCheck(keyHash: string, items: unknown): Promise<boolean>;
  /** The saved check answer (notes_keys.last_check) of an active key; null when none, or for a revoked or unknown key. */
  lastCheck(keyHash: string): Promise<unknown | null>;
  /** The app slug of the order a pairing code (its hash) belongs to, live or not; null for an unknown code or an order
   * without a slug. Read only: client-notes checks the asking app before redeeming (spending) the code. */
  pairCodeSlug(codeHash: string): Promise<string | null>;
  /** SQL mint_pair_code (0024): a pairing code (its hash) valid 10 minutes. wrong_stage unless delivered and not closing. */
  mintPairCode(orderId: string, codeHash: string): Promise<'ok' | 'wrong_stage'>;
  /** SQL redeem_pair_code (0024): trades a code for a device key (both hashes); a 4th active key revokes the oldest. */
  redeemPairCode(codeHash: string, keyHash: string): Promise<{ outcome: RedeemOutcome; orderId: string | null }>;
  /** SQL key_order (0024): the order behind an active key (touches last_used_at); null for a revoked or unknown key. */
  keyOrder(keyHash: string): Promise<KeyOrder | null>;
  /** SQL rounds_left (0024). */
  roundsLeft(orderId: string): Promise<RoundsLeft>;
  /** SQL submit_round (0024): one send is one round (1-25 lines, at most 5 photos, 2,000 characters a line). */
  submitRound(keyHash: string, items: NoteItem[], raw: string | null): Promise<{ outcome: SubmitOutcome; roundId: number | null; number: number | null }>;
  /** SQL rule_note (0024): the owner's ruling (null clears it). Striking every note of a queued round returns it. */
  ruleNote(noteId: number, ruling: NoteRuling | null, reason: string | null): Promise<'ok' | 'not_found'>;
  /** SQL revoke_notes_keys (0024): revokes every active key of the order; returns how many. */
  revokeNotesKeys(orderId: string): Promise<number>;
  /** The round's notes, in the order sent. */
  listNotes(roundId: number): Promise<NoteRow[]>;
  /** One note by id (any order: the caller checks order_id), or null. */
  getNote(noteId: number): Promise<NoteRow | null>;
  /** SQL mark_test_order (0025): the webhook saw livemode false. True when marked now; false when already, or unknown. */
  markTestOrder(orderId: string): Promise<boolean>;
  /** SQL claim_cancel_refund (0025), before Stripe refunds: approved or testing, never delivered, no open build (busy),
   * captured -> refunding (or a retry while refunding). The intents are for the refunds; attempt is this try's number
   * (refund_started + refund_retry events, 1, 2, ...; 0 on a refusal), for a fresh idempotency key per try. */
  claimCancelRefund(orderId: string): Promise<{ outcome: CancelOutcome; holdIntent: string | null; feeIntent: string | null; attempt: number }>;
  /** SQL complete_cancel_refund (0025): refunding -> declined + refunded, the slug queued for clean-up, an open build
   * stopped. False unless refunding. */
  completeCancelRefund(orderId: string, feeToo: boolean): Promise<boolean>;
  /** SQL delete_test_order (0025): test orders only; lowers paid_orders_count when it counted (never below 0), queues
   * its slug for clean-up and deletes the order with everything that cascades. Storage objects are the caller's. */
  deleteTestOrder(orderId: string): Promise<{ outcome: 'deleted' | 'not_test' | 'not_found' | 'busy'; slug: string | null }>;
  /** SQL cleanups_due (0025): pending, or failed or stuck running (tried over an hour ago) under 5 tries. */
  cleanupsDue(): Promise<Omit<CleanupRow, 'tried_at'>[]>;
  /** SQL claim_cleanup (0025): pending, or failed under 5 tries -> running (one more try). */
  claimCleanup(id: number): Promise<boolean>;
  /** SQL finish_cleanup (0025): running -> done or failed. */
  finishCleanup(id: number, ok: boolean): Promise<boolean>;
  /** One clean-up row, or null. */
  getCleanup(id: number): Promise<CleanupRow | null>;
  /** The clean-up row of a slug (one per slug), or null. */
  getCleanupBySlug(slug: string): Promise<CleanupRow | null>;
  /** Delete test order, and the 90-day clean-up (0045): removes every object of the order in the private buckets (uploads under 'orders/<id>/', briefs
   * and note photos under '<id>/', brief mockups under '<id>/<run>/'); returns how many. The handover zips go by slug (removeHandoverZips). */
  removeOrderObjects(orderId: string): Promise<number>;
  /** A 10-minute signed download URL for the handover zip (the private `handovers` bucket). */
  createHandoverUrl(path: string): Promise<string>;
  /** How many of the order's notes keys (paired devices) are active (not revoked). */
  activeNotesKeys(orderId: string): Promise<number>;
  /** settings.handover_extra (0023): the owner's optional block for the handover email ('' when not set). */
  getHandoverExtra(): Promise<string>;
  /** settings.auto_build_hours (0021): hours after approval before the hourly job builds by itself; null is off. */
  getAutoBuildHours(): Promise<number | null>;
  /** SQL auto_round_candidates (0027): delivered orders whose oldest queued round is auto_build_hours old, with no
   * round in testing, no open build, no flagged note unruled, no failed or stopped round build of those rounds. */
  autoRoundCandidates(): Promise<OrderDue[]>;
  /** SQL missed_promises (0027): first builds past build_due_at before the first delivery; rounds past due_at, not delivered. */
  missedPromises(): Promise<MissedPromise[]>;
  /** SQL cleanups_given_up (0027): clean-ups out of tries (5), failed or stuck running, not yet alerted
   * (cleanup_failed:<id>:<createdEpoch>, the row's created_at in whole seconds: queue_cleanup resets it on a re-queue). */
  cleanupsGivenUp(): Promise<{ id: number; slug: string; reason: CleanupReason; attempts: number; createdEpoch: number }[]>;
  /** SQL hosting_ending_due (0027): complete orders with a client email whose hosting ends within 7 days, email not sent. */
  hostingEndingDue(): Promise<{ orderId: string; hostedUntil: string }[]>;
  /** SQL hosting_expired_due (0027): complete orders whose hosting has ended and not been expired yet, with the app's slug. */
  hostingExpiredDue(): Promise<{ orderId: string; slug: string | null }[]>;
  /** SQL expire_hosting (0027): queues the `expired` clean-up, clears handover_zip_path, writes hosting_expired. False
   * when the hosting has not ended, or was expired already. */
  expireHosting(orderId: string): Promise<boolean>;
  /** SQL client_data_due (0045): finished or closed orders whose client data is due for deletion (90 days after hosting
   * ended, or after the order closed) and not deleted yet, longest due first. */
  clientDataDue(): Promise<string[]>;
  /** SQL delete_client_data (0045), after removeOrderObjects: deletes the answers, briefs, drafts and notes and writes
   * client_data_deleted; the order record stays. False when it is not due, has an open build, or was done already. */
  deleteClientData(orderId: string): Promise<boolean>;
  /** The Plan tab (0047): everything the owner has; doc null until the first sync. Notes newest first. */
  getPlan(): Promise<PlanAll>;
  /** SQL save_plan (0047): the new plan, settling the ticks against it. */
  savePlan(doc: Record<string, unknown>): Promise<void>;
  setPlanTick(item: string, state: PlanState): Promise<void>;
  /** Adds the note or replaces its words; created_at stays and sent_at clears (it needs sending again). */
  savePlanNote(n: Pick<PlanNoteRow, 'id' | 'win' | 'pri' | 'raw' | 'title' | 'points' | 'asks'>): Promise<void>;
  /** Marks a note sent. False when it is gone. */
  markPlanNoteSent(id: string): Promise<boolean>;
  deletePlanNote(id: string): Promise<void>;
  savePlanDate(d: { id: string; title: string; on_date: string }): Promise<void>;
  deletePlanDate(id: string): Promise<void>;
  /** SQL search_clients (0046): part of an email or name, or a whole order number; the same person's other records come too. */
  searchClients(q: string): Promise<ClientHit[]>;
  /** SQL correct_client (0046): false for an unknown or erased order. phone null: none. A new phone drops the text consent. */
  correctClient(orderId: string, c: { firstName: string; email: string; phone: string | null }): Promise<boolean>;
  /** SQL erase_client (0046), after removeOrderObjects: the content and the contact details; the payment record stays. */
  eraseClient(orderId: string): Promise<EraseOutcome>;
  /** An unpaid draft by its id. */
  draftById(draftId: string): Promise<DraftRow | null>;
  /** SQL delete_draft (0046), after removeDraftObjects: false when it is gone, or an order was made from it. */
  deleteDraft(draftId: string): Promise<boolean>;
  /** Deletes every handover zip under '<slug>/' in the private `handovers` bucket; returns how many (0 when none). */
  removeHandoverZips(slug: string): Promise<number>;
  /** SQL queue_brief_draft (0029): note null for the automatic first draft (a repeat answers busy with draft 1), a
   * Redraft note (at most 500 characters) otherwise. */
  queueBriefDraft(orderId: string, note: string | null): Promise<{ outcome: DraftQueueOutcome; draftId: number | null }>;
  /** SQL claim_brief_draft (0029): queued -> running, one more attempt. */
  claimBriefDraft(id: number): Promise<boolean>;
  /** SQL finish_brief_draft (0029): running -> ready (a DraftResult) or failed (an error code). */
  finishBriefDraft(id: number, r: DraftResult | { error: string; model: string }): Promise<DraftFinishOutcome>;
  /** SQL stale_brief_drafts (0029): drafts stuck over 15 minutes, put back to queued to kick again once, failed at the next sighting. */
  staleBriefDrafts(): Promise<StaleDraft[]>;
  /** The order's latest drafts, newest first. */
  latestBriefDrafts(orderId: string, limit: number): Promise<BriefDraftRow[]>;
  getBriefDraft(id: number): Promise<BriefDraftRow | null>;
  /** SQL set_brief_example (0029): false for an unknown brief or a PDF-only one. */
  setBriefExample(briefId: number, on: boolean): Promise<boolean>;
  /** SQL example_briefs (0029): the example briefs with their order's build plan and first name (to strip), newest first. */
  exampleBriefs(limit: number): Promise<ExampleBrief[]>;
  /** SQL set_preview_refund (0029): owed (add-on, no sketch sent, not set yet) or refunded (from owed). */
  setPreviewRefund(orderId: string, state: PreviewRefund): Promise<boolean>;
  /** SQL offer_path2 (0032): the quote sent with a brief. Inserts the order's job in 'offered', or replaces an 'offered'
   * or 'cancelled' one; a job past 'offered' (the client already chose) is never touched: false then. */
  offerPath2(orderId: string, briefId: number, quote: Path2Quote, eta: string): Promise<boolean>;
  /** SQL cancel_path2_offer (0032): an 'offered' job becomes 'cancelled'. True when it moved. */
  cancelPath2Offer(orderId: string): Promise<boolean>;
  /** The order's Path 2 job, or null. */
  path2Job(orderId: string): Promise<Path2Job | null>;
  /** The estimated hours of the jobs ahead in the queue (PATH2_AHEAD: every job with work left), for a new quote's finish date. */
  path2HoursAhead(): Promise<number>;
  /** SQL choose_full (0030, 0033, 0036; row locks): the client picks the full version. Answers the job's new state
   * ('awaiting_first' or 'queued'), the current state on a repeat, or 'wrong_stage' / 'no_offer' ('no_offer' too for an
   * order whose plan is not 'basic'), or 'busy' while the $39 approval's capture (or a release) is in flight at stage
   * brief. Leaves payment_state alone. */
  chooseFull(orderId: string): Promise<string>;
  /** Saves a half's Checkout session on the order's job, only while the column still holds `prev` (null: none yet), so
   * two calls never save two sessions, and only while the job waits on that half (awaiting_first, awaiting_second), so a
   * job cancelled or stopped meanwhile takes no new session. True when saved. */
  setPath2Session(orderId: string, half: 'first' | 'second', sessionId: string, prev: string | null): Promise<boolean>;
  /** SQL path2_start (0034; row locks): the owner's Start on a queued job -> 'started' (awaiting_first), 'full' when every
   * slot is taken, 'already' (awaiting_first), 'wrong_state' or 'no_job'. */
  path2Start(orderId: string): Promise<Path2StartOutcome>;
  /** SQL path2_halfway (0038; row locks): the owner's halfway check on a job in progress -> awaiting_second, the check
   * stored: 'sent', 'already' (awaiting_second), 'wrong_state', 'no_job', or 'bad_input' (see the migration). */
  path2Halfway(orderId: string, check: Path2Halfway): Promise<'sent' | 'already' | 'wrong_state' | 'no_job' | 'bad_input'>;
  /** SQL path2_stop (0038): the client stops the build at any point after the start: in_progress, awaiting_second or
   * finishing -> stopped (stopped_from: that state), stage complete: 'stopped'. `from` is the state the client's page
   * showed: 'changed' (nothing written) when the job is in another state, so a stop sent from the halfway check never
   * lands on a job whose second half was just paid. 'already', 'wrong_state' (before the start, or ended) or 'no_job'.
   * Nothing is refunded. */
  path2Stop(orderId: string, from: string): Promise<Path2StopOutcome>;
  /** SQL path2_deliver (0038): the owner delivers the finished app: finishing -> complete (app_url), stage complete:
   * 'delivered', 'already', 'wrong_state', 'no_job' or 'bad_input'. */
  path2Deliver(orderId: string, appUrl: string): Promise<'delivered' | 'already' | 'wrong_state' | 'no_job' | 'bad_input'>;
  /** SQL path2_cancel (0034): offered, queued or awaiting_first -> cancelled (stage full_build -> declined): 'cancelled',
   * 'already', 'wrong_state' or 'no_job'. */
  path2Cancel(orderId: string): Promise<'cancelled' | 'already' | 'wrong_state' | 'no_job'>;
  /** SQL path2_paid (0034, 0038: the second half -> finishing): a half's Checkout session was paid. See the migrations. */
  path2Paid(orderId: string, half: 'first' | 'second', amountCents: number, sessionId: string): Promise<Path2PaidOutcome>;
  /** How many Path 2 jobs are in progress (awaiting_first, in_progress, awaiting_second, finishing): the slots in use. */
  path2Busy(): Promise<number>;
  /** SQL brief_auto_due (0031, 0035: only drafts finished since settings.brief_auto_since), soonest first. */
  briefAutoDue(): Promise<BriefAutoDue[]>;
  /** A cheap `select 1`, so the free project never sleeps. */
  ping(): Promise<void>;
}

/** A Path 2 job (path2_jobs, 0030): the quote frozen at Send brief, the queue state and the two half payments' sessions. */
export type Path2Job = {
  id: number; orderId: string; state: string; quote: Path2Quote; eta: string | null; firstSession: string | null; secondSession: string | null;
  firstPaidAt: string | null; secondPaidAt: string | null;
  /** The halfway check (0038): null until the owner sends it. */
  halfway: (Path2Halfway & { at: string | null }) | null;
  /** The finished app's link and when it was delivered; when the client stopped the build, and the state they stopped
   * at (in_progress, awaiting_second or finishing) (0038). */
  appUrl: string | null; deliveredAt: string | null; stoppedAt: string | null; stoppedFrom: string | null;
};
/** The owner's halfway check: a working preview of the partial build, what is built and what is left (one item a line). */
export type Path2Halfway = { previewUrl: string; done: string[]; left: string[] };
export type Path2StartOutcome = 'started' | 'full' | 'already' | 'wrong_state' | 'no_job';
export type Path2StopOutcome = 'stopped' | 'already' | 'changed' | 'wrong_state' | 'no_job';
export type Path2PaidOutcome = 'paid' | 'already' | 'wrong_state' | 'mismatch' | 'no_job' | 'bad_half';
/** The job states that take one of the owner's Path 2 slots (0038: finishing too; stopped frees it). */
export const PATH2_BUSY = ['awaiting_first', 'in_progress', 'awaiting_second', 'finishing'] as const;
/** The job states the client can stop the build from (0038): any point after the start. */
export const PATH2_STOPPABLE: readonly string[] = ['in_progress', 'awaiting_second', 'finishing'];
/** The job states that count as ahead of a new quote in the queue: every job with work left (the halfway check and
 * finishing still have half the build to do), so a new quote's finish date is not too early. */
export const PATH2_AHEAD = ['queued', 'awaiting_first', 'in_progress', 'awaiting_second', 'finishing'] as const;
/** SQL path2_link_ok (0038): an https link of at most 500 characters, with no spaces. */
export const path2LinkOk = (u: unknown): u is string =>
  typeof u === 'string' && u.startsWith('https://') && [...u].length > 8 && [...u].length <= 500 && !/\s/.test(u);
/** SQL path2_lines_ok (0038): 1 to 10 lines, each non-blank and at most 160 characters. */
export const path2LinesOk = (l: unknown): l is string[] =>
  Array.isArray(l) && l.length >= 1 && l.length <= 10 && l.every((x) => typeof x === 'string' && x.trim() !== '' && [...x].length <= 160);
type Path2JobRow = {
  id: number; order_id: string; brief_id: number | null; state: string; quote: Path2Quote; eta: string | null;
  first_session: string | null; second_session: string | null; first_paid_at?: string | null; second_paid_at?: string | null;
  halfway_preview?: string | null; halfway_done?: string[] | null; halfway_left?: string[] | null; halfway_at?: string | null;
  app_url?: string | null; delivered_at?: string | null; stopped_at?: string | null; stopped_from?: string | null;
};
const toPath2Job = (r: Path2JobRow): Path2Job => ({
  id: r.id, orderId: r.order_id, state: r.state, quote: r.quote, eta: r.eta, firstSession: r.first_session, secondSession: r.second_session,
  firstPaidAt: r.first_paid_at ?? null, secondPaidAt: r.second_paid_at ?? null,
  halfway: r.halfway_preview
    ? { previewUrl: r.halfway_preview, done: r.halfway_done ?? [], left: r.halfway_left ?? [], at: r.halfway_at ?? null }
    : null,
  appUrl: r.app_url ?? null, deliveredAt: r.delivered_at ?? null, stoppedAt: r.stopped_at ?? null,
  stoppedFrom: r.stopped_from ?? null,
});
/** The half each waiting state waits on (setPath2Session saves a session only then). */
const WAITS_ON = { first: 'awaiting_first', second: 'awaiting_second' } as const;
const hoursOf = (q: unknown) => {
  const h = (q as { hours?: unknown } | null)?.hours;
  return typeof h === 'number' && Number.isFinite(h) && h > 0 ? h : 0;
};

export interface LapsedChance { id: string; number: number; plan: string | null; holdIntent: string | null }

export type StuckOrder = { number: number; reason: 'fee_paid' | 'order_email' | 'hold_orphaned' };

export interface DueBrief { id: string; number: number; plan: string | null }
/** `final`: the client has used all 3 brief changes (spec §12), so only their approval is missing. */
export interface EndingHold { id: string; number: number; plan: string | null; holdExpiresAt: string; final: boolean }
/** orderId, number and plan are null for an event with no order (checkout_rejected). */
export interface AlertableEvent {
  eventId: number; orderId: string | null; number: number | null; plan: string | null; kind: string;
  /** The order's open alert raised from an earlier stuck event of the same kind: re-send it instead of adding one. */
  repeatOf: number | null;
}

export type AlertKind = 'new_order' | 'approved' | 'declined' | 'brief_due' | 'hold_ending' | 'hold_lapsed' | 'stuck' | 'refund_needed' | 'build_ready' | 'build_failed' | 'build_auto' | 'handover_ready'
  | 'round_received' | 'handover_soon' | 'handover_auto_sent' | 'promise_missed' | 'cleanup_failed' | 'client_happy'
  | 'draft_ready' | 'draft_failed' | 'preview_refund' | 'brief_auto_soon' | 'brief_auto_sent' | 'full_chosen' | 'path2_paid' | 'path2_stopped'
  | 'ai_limit' | 'ai_spend' | 'test';
export interface OwnerAlertRow {
  id: number;
  order_id: string | null;
  kind: AlertKind;
  dedupe_key: string;
  priority: -1 | 0 | 1 | 2;
  title: string;
  created_at: string; // ISO
  sent_at: string | null;
  send_attempts: number;
  dismissed_at: string | null;
}
export interface KeyDate { key: string; label: string; expires: string; doc: string }
/** Where an ai_spend row (0042) came from: the studio robot, a brief draft, a notes tidy, or another Claude caller. */
export type AiSpendSource = 'robot' | 'draft' | 'tidy' | 'other';
/** One ai_spend row to write: ref (a draft or build id) and model at most 80 characters, costUsd 0 to 100. */
export interface NewAiSpend { source: AiSpendSource; ref: string | null; model: string | null; costUsd: number }
export interface OwnerSettings {
  smsEnabled: boolean;
  keyDates: KeyDate[];
  alertSounds: Partial<Record<AlertKind, string>>;
  briefHours: number;
  /** Hours after a draft is ready before its brief goes out by itself: 1 to 23 (0031, default 3). */
  briefAutoHours: number;
  /** Minutes without activity before the Floor signs the owner out: 1, 5, 10, 15 or 30 (0022). */
  idleMinutes: number;
  /** Hours after Handover ready before the hourly job sends the handover by itself: 1 to 47 (0023, default 6). */
  handoverAutoHours: number;
  /** The owner's optional block for the handover email, at most 2,000 characters ('' is none) (0023). */
  handoverExtra: string;
  /** The owner's copy of the Anthropic Console's monthly spend limit, whole dollars 1 to 10000; null turns the 75% and
   * 90% warnings off (0042). */
  aiMonthlyLimitUsd: number | null;
  /**
   * Path 2 (the full version) owner settings (0030, 0037): rate in cents per hour past the base, margin %, the full
   * version's base price and the hours it covers, the recommended version's base and hours, jobs in progress at once,
   * owner hours a week, pause switch.
   */
  path2: {
    rateCents: number; marginPct: number; baseCents: number; baseHours: number; recBaseCents: number; recBaseHours: number;
    slots: number; weeklyHours: number; paused: boolean;
  };
}

const ORDER_COLS = 'id,number,token_hash,client_email,first_name,plan,tier,fee_cents,total_cents,hold_cents,stage,payment_state,'
  + 'stripe_customer,stripe_payment_method,fee_intent,hold_intent,hold_expires_at,stripe_session_id,draft_id,source,summary,uploads,answers,'
  + 'brief_path,approved_at,created_at,phone,sms_consent_at,sms_consent_version,sms_opted_out_at,brief_version,brief_changes,'
  + 'second_chance_until,second_chance_used,app_slug,build_plan,preview_url,app_url,build_due_at,'
  + 'delivered_at,plan_ends_at,rounds_max,rounds_per_day,paused_at,closing_at,handover_ready_at,handover_sent_at,handover_zip_path,hosted_until,test,'
  + 'add_preview,sketch_url,preview_refund';
const DRAFT_COLS = 'id,order_id,n,status,brief_md,build_plan,fit,fit_note,title,owner_note,model,error_code,attempts,created_at,started_at,finished_at,estimate_hours,suggestions,deck,mockup_status,mockup_build_id,mockup_pdf_path,mockup_shots,mockup_theme';

const BUILD_COLS = 'id,order_id,kind,from_stage,started_by,status,run_id,note,preview_url,commit_sha,summary,started_at,finished_at,round_ids,purpose,draft_id,full_report,quality,phone_check';
const ROUND_COLS = 'id,order_id,number,status,sent_at,due_at,delivered_at,counted,raw_words';
const NOTE_COLS = 'id,round_id,order_id,position,text,kind,tag,flagged,flag_reason,ruling,ruling_reason,photo_path';
type RoundsLeftSql = { left: number; per_day: boolean; open: boolean; reason: RoundsLeft['reason'] };
const roundsLeftRow = (r: RoundsLeftSql): RoundsLeft => ({ left: r.left, perDay: r.per_day, open: r.open, reason: r.reason });

function must<T>(r: { data: T; error: unknown }): T {
  if (r.error) throw new Error('db_error');
  return r.data;
}

const dueRows = (data: unknown): OrderDue[] =>
  ((data as { order_id: string; number: number; plan: string | null }[] | null) ?? [])
    .map((r) => ({ orderId: r.order_id, number: r.number, plan: r.plan }));

export interface Deps {
  db: Db;
  fetch: typeof fetch;
  now: () => Date;
  env: (k: string) => string | undefined;
}

/** `fetchFn` is for tests only (the real functions use the global fetch). */
export function createDb(url: string, serviceRoleKey: string, fetchFn?: typeof fetch): Db {
  const sb = createClient(url, serviceRoleKey, { auth: { persistSession: false }, ...(fetchFn ? { global: { fetch: fetchFn } } : {}) });
  return {
    async hitRate(key, windowStart) {
      return must(await sb.rpc('hit_rate', { p_key: key, p_window: windowStart.toISOString() })) as number;
    },
    async findDraftByHash(hash) {
      const r = await sb.from('drafts').select('id,resume_hash,email,answers,uploads,summary,rewrite_rounds,plan,source,expires_at')
        .eq('resume_hash', hash).maybeSingle();
      return must(r) as DraftRow | null;
    },
    async insertDraft(row) {
      must(await sb.from('drafts').insert(row));
    },
    async updateDraft(hash, patch) {
      must(await sb.from('drafts').update({ ...patch, updated_at: new Date().toISOString() }).eq('resume_hash', hash));
    },
    async insertVisit(kind, source) {
      must(await sb.from('visits').insert({ kind, source }));
    },
    async claimUploadSlots(draftId, count) {
      return must(await sb.rpc('claim_upload_slots', { p_draft: draftId, p_count: count })) as string[] | null;
    },
    async claimRewriteRound(hash) {
      return must(await sb.rpc('claim_rewrite_round', { p_hash: hash })) as number | null;
    },
    async releaseRewriteRound(hash) {
      must(await sb.rpc('release_rewrite_round', { p_hash: hash }));
    },
    async removeUpload(draftId, path) {
      return must(await sb.rpc('remove_upload', { p_draft: draftId, p_path: path })) === true;
    },
    async deleteUploadObject(path) {
      // Storage answers success with an empty list when the object does not exist.
      const r = await sb.storage.from('uploads').remove([path]);
      if (r.error) throw new Error('storage_error');
    },
    async createSignedUploadUrl(path) {
      const r = await sb.storage.from('uploads').createSignedUploadUrl(path);
      return must(r)!.signedUrl;
    },
    async getPricing() {
      const r = must(await sb.from('settings').select('prices,paid_orders_count,founding_limit').eq('id', 1).single()) as
        { prices: unknown; paid_orders_count: number; founding_limit: number };
      return { prices: r.prices, paidOrdersCount: r.paid_orders_count, foundingLimit: r.founding_limit };
    },
    async createOrderFromCheckout(o) {
      const rows = must(await sb.rpc('create_order_from_checkout', {
        p_event_id: o.eventId, p_session_id: o.sessionId, p_draft: o.draftId, p_plan: o.plan, p_tier: o.tier,
        p_fee: o.fee, p_total: o.total, p_hold: o.hold, p_email: o.email, p_first_name: o.firstName, p_token_hash: o.tokenHash,
        p_customer: o.customer, p_fee_intent: o.feeIntent, p_payment_method: o.paymentMethod, p_preview: o.preview,
      })) as { order_id: string | null; created: boolean; outcome: CheckoutOutcome }[];
      if (!rows?.[0]?.outcome) throw new Error('db_error');
      return { orderId: rows[0].order_id, created: rows[0].created, outcome: rows[0].outcome };
    },
    async getOrder(id) {
      return must(await sb.from('orders').select(ORDER_COLS).eq('id', id).maybeSingle()) as OrderRow | null;
    },
    async findOrderByTokenHash(hash) {
      return must(await sb.from('orders').select(ORDER_COLS).eq('token_hash', hash).maybeSingle()) as OrderRow | null;
    },
    async findOrderByHoldIntent(pi) {
      return must(await sb.from('orders').select(ORDER_COLS).eq('hold_intent', pi).maybeSingle()) as OrderRow | null;
    },
    async findOrderBySessionId(sessionId) {
      return must(await sb.from('orders').select(ORDER_COLS).eq('stripe_session_id', sessionId).maybeSingle()) as OrderRow | null;
    },
    async setPaymentState(orderId, from, to, kind, detail, patch = {}) {
      return must(await sb.rpc('set_payment_state', {
        p_order: orderId, p_from: from, p_to: to, p_kind: kind, p_detail: detail,
        p_hold_intent: patch.holdIntent ?? null, p_hold_expires_at: patch.holdExpiresAt ?? null,
        p_payment_method: patch.paymentMethod ?? null,
      })) as boolean;
    },
    async claimApprove(orderId) {
      const rows = must(await sb.rpc('claim_approve', { p_order: orderId })) as
        { outcome: ApproveClaim['outcome']; intent: string | null; attempt: number | null }[];
      if (!rows?.[0]?.outcome) throw new Error('db_error');
      return rows[0];
    },
    async completeApprove(orderId, detail) {
      return must(await sb.rpc('complete_approve', { p_order: orderId, p_detail: detail })) as boolean;
    },
    async claimDecline(orderId) {
      const rows = must(await sb.rpc('claim_decline', { p_order: orderId })) as
        { new_state: string; intent: string | null; attempt: number }[];
      const r = rows?.[0];
      return r ? { newState: r.new_state, intent: r.intent, attempt: r.attempt } : null;
    },
    async closeForClient(orderId) {
      const rows = must(await sb.rpc('close_for_client', { p_order: orderId })) as
        { new_state: string; intent: string | null; attempt: number }[];
      const r = rows?.[0];
      return r ? { newState: r.new_state, intent: r.intent, attempt: r.attempt } : null;
    },
    async openSecondChance(orderId) {
      return (must(await sb.rpc('open_second_chance', { p_order: orderId })) as string | null) ?? null;
    },
    async startSecondChanceHold(orderId, intent) {
      return must(await sb.rpc('start_second_chance_hold', { p_order: orderId, p_intent: intent })) === true;
    },
    async closeBriefOnly(orderId) {
      return must(await sb.rpc('close_brief_only', { p_order: orderId })) === true;
    },
    async lapsedSecondChances() {
      const rows = (must(await sb.rpc('lapsed_second_chances')) as
        { id: string; number: number; plan: string | null; hold_intent: string | null }[] | null) ?? [];
      return rows.map((r) => ({ id: r.id, number: r.number, plan: r.plan, holdIntent: r.hold_intent }));
    },
    async createUploadUrl(path, seconds = 300) {
      const r = await sb.storage.from('uploads').createSignedUrl(path, seconds);
      return must(r)!.signedUrl;
    },
    async createNotePhotoUrl(path) {
      const r = await sb.storage.from('note-photos').createSignedUrl(path, 300);
      return must(r)!.signedUrl;
    },
    async createNotePhotoUploadUrl(path) {
      const r = await sb.storage.from('note-photos').createSignedUploadUrl(path);
      return must(r)!.signedUrl;
    },
    async createHandoverUploadUrl(path) {
      const r = await sb.storage.from('handovers').createSignedUploadUrl(path, { upsert: true });
      return must(r)!.signedUrl;
    },
    async listOrders(o) {
      let q = sb.from('orders').select(ORDER_COLS);
      if (o.stage) q = q.eq('stage', o.stage);
      return (must(await q.order('created_at', { ascending: false }).limit(o.limit)) as OrderRow[] | null) ?? [];
    },
    async stageCounts() {
      const rows = (must(await sb.rpc('order_stage_counts')) as { stage: string; n: number }[] | null) ?? [];
      return Object.fromEntries(rows.map((r) => [r.stage, r.n]));
    },
    async listOrderEvents(orderId) {
      const rows = (must(await sb.from('order_events').select('kind,at,detail').eq('order_id', orderId).order('id')) as
        { kind: string; at: string; detail: Record<string, unknown> | null }[] | null) ?? [];
      return rows.map((r) => ({ kind: r.kind, at: r.at, detail: r.detail ?? {} }));
    },
    async listOpenAlerts() {
      return (must(await sb.from('owner_alerts')
        .select('id,order_id,kind,dedupe_key,priority,title,created_at,sent_at,send_attempts,dismissed_at')
        .is('dismissed_at', null)) as OwnerAlertRow[] | null) ?? [];
    },
    async createBriefUrl(path) {
      const r = await sb.storage.from('briefs').createSignedUrl(path, 600);
      return must(r)!.signedUrl;
    },
    async uploadBriefPdf(path, pdf) {
      const r = await sb.storage.from('briefs').upload(path, pdf, { contentType: 'application/pdf', upsert: false });
      if (r.error) throw new Error('storage_error');
    },
    async deleteBriefObject(path) {
      const r = await sb.storage.from('briefs').remove([path]);
      if (r.error) throw new Error('storage_error');
    },
    async listBriefObjects() {
      const bucket = sb.storage.from('briefs');
      const top = await bucket.list('', { limit: 1000 });
      if (top.error) throw new Error('storage_error');
      const out: { path: string; created: string }[] = [];
      for (const dir of (top.data ?? []).filter((f) => f.id === null)) {
        if (out.length >= 2000) break;
        const r = await bucket.list(dir.name, { limit: 100 });
        if (r.error) throw new Error('storage_error');
        for (const f of (r.data ?? []).filter((x) => x.id !== null)) {
          out.push({ path: `${dir.name}/${f.name}`, created: f.created_at ?? new Date().toISOString() });
        }
      }
      return out;
    },
    async briefPathReferenced(path) {
      const r = must(await sb.from('briefs').select('id').eq('pdf_path', path).limit(1)) as { id: number }[] | null;
      if ((r?.length ?? 0) > 0) return true;
      const o = must(await sb.from('orders').select('id').eq('brief_path', path).limit(1)) as { id: string }[] | null;
      return (o?.length ?? 0) > 0;
    },
    async unsentClosedEmails() {
      const since = new Date(Date.now() - 3 * 86_400_000).toISOString();
      const closed = (must(await sb.from('order_events').select('order_id').eq('kind', 'brief_only').eq('detail->>via', 'hourly')
        .gte('at', since).limit(100)) as { order_id: string }[] | null) ?? [];
      const ids = [...new Set(closed.map((r) => r.order_id))];
      if (ids.length === 0) return [];
      const mails = (must(await sb.from('order_events').select('order_id,detail').eq('kind', 'email_brief_only_closed').in('order_id', ids)) as
        { order_id: string; detail: { sent_at?: unknown } | null }[] | null) ?? [];
      const sent = new Set(mails.filter((m) => !!m.detail?.sent_at).map((m) => m.order_id));
      return ids.filter((id) => !sent.has(id));
    },
    async sendBrief(b) {
      const rows = must(await sb.rpc('send_brief', {
        p_order: b.orderId, p_expected_version: b.expectedVersion, p_markdown: b.markdown, p_pdf_path: b.pdfPath, p_force: b.force,
        p_draft: b.draftId ?? null, p_auto: b.auto === true, p_designed: b.designed === true, p_mockup_shots: b.mockupShots ?? null,
      })) as { outcome: BriefOutcome; version: number | null; changes: number | null }[];
      if (!rows?.[0]?.outcome) throw new Error('db_error');
      return rows[0];
    },
    async listBriefs(orderId) {
      return (must(await sb.from('briefs').select('id,version,markdown,pdf_path,counted,created_at,draft_id,example,designed,mockup_shots').eq('order_id', orderId)
        .order('version')) as BriefRow[] | null) ?? [];
    },
    async setOrderUploads(orderId, uploads) {
      must(await sb.from('orders').update({ uploads }).eq('id', orderId));
    },
    async claimOrderEmail(orderId, kind) {
      return must(await sb.rpc('claim_order_email', { p_order: orderId, p_kind: kind })) as boolean;
    },
    async releaseOrderEmail(orderId, kind) {
      must(await sb.rpc('release_order_email', { p_order: orderId, p_kind: kind }));
    },
    async markOrderEmailSent(orderId, kind) {
      must(await sb.rpc('mark_order_email_sent', { p_order: orderId, p_kind: kind }));
    },
    async orderEmailSent(orderId, kind) {
      const r = must(await sb.from('order_events').select('detail').eq('order_id', orderId).eq('kind', kind).maybeSingle()) as
        { detail: { sent_at?: unknown } | null } | null;
      return !!r?.detail?.sent_at;
    },
    async addOrderEvent(orderId, kind, detail) {
      must(await sb.from('order_events').insert({ order_id: orderId, kind, detail }));
    },
    async stripeEventDone(id) {
      const r = must(await sb.from('stripe_events').select('processed_at').eq('id', id).maybeSingle()) as { processed_at: string | null } | null;
      return !!r?.processed_at;
    },
    async markStripeEventDone(id, type) {
      must(await sb.from('stripe_events').upsert({ id, type, processed_at: new Date().toISOString() }));
    },
    async moveUpload(from, to) {
      const bucket = sb.storage.from('uploads');
      const { error } = await bucket.move(from, to);
      if (!error) return 'moved';
      const exists = async (path: string) => {
        const i = path.lastIndexOf('/');
        const r = await bucket.list(path.slice(0, i), { search: path.slice(i + 1), limit: 10 });
        if (r.error) throw new Error('storage_error');
        return (r.data ?? []).some((f) => f.name === path.slice(i + 1));
      };
      if (await exists(to)) return 'already';
      if (await exists(from)) throw new Error('storage_error'); // source is still there: a real failure, retry later
      return 'missing';
    },
    async dueDraftReminders() {
      return (must(await sb.rpc('due_draft_reminders')) as string[] | null) ?? [];
    },
    async claimDraftReminder(draftId, hash) {
      return must(await sb.rpc('claim_draft_reminder', { p_draft: draftId, p_hash: hash })) as string | null;
    },
    async releaseDraftReminder(draftId) {
      must(await sb.rpc('release_draft_reminder', { p_draft: draftId }));
    },
    async expiredDrafts() {
      return (must(await sb.rpc('expired_drafts')) as string[] | null) ?? [];
    },
    async removeDraftObjects(draftId) {
      const bucket = sb.storage.from('uploads');
      const dir = `drafts/${draftId}`;
      const r = await bucket.list(dir, { limit: 100 });
      if (r.error) throw new Error('storage_error');
      const paths = (r.data ?? []).filter((f) => f.id !== null).map((f) => `${dir}/${f.name}`);
      if (paths.length === 0) return 0;
      const d = await bucket.remove(paths);
      if (d.error) throw new Error('storage_error');
      return (d.data ?? []).length;
    },
    async listDraftFolders() {
      const bucket = sb.storage.from('uploads');
      const top = await bucket.list('drafts', { limit: 1000 });
      if (top.error) throw new Error('storage_error');
      const out: { draftId: string; newest: string }[] = [];
      for (const dir of (top.data ?? []).filter((f) => f.id === null)) {
        const r = await bucket.list(`drafts/${dir.name}`, { limit: 100 });
        if (r.error) throw new Error('storage_error');
        const times = (r.data ?? []).filter((f) => f.id !== null).map((f) => f.created_at ?? f.updated_at ?? '').filter(Boolean);
        if (times.length) out.push({ draftId: dir.name, newest: times.sort().at(-1)! });
      }
      return out;
    },
    async draftExists(draftId) {
      const d = must(await sb.from('drafts').select('id').eq('id', draftId).limit(1)) as { id: string }[] | null;
      if ((d?.length ?? 0) > 0) return true;
      const o = must(await sb.from('orders').select('id').eq('draft_id', draftId).limit(1)) as { id: string }[] | null;
      return (o?.length ?? 0) > 0;
    },
    async deleteExpiredDraft(draftId) {
      return must(await sb.rpc('delete_expired_draft', { p_draft: draftId })) as boolean;
    },
    async flagExpiringHolds() {
      return must(await sb.rpc('flag_expiring_holds')) as number;
    },
    async purgeRateHits() {
      return must(await sb.rpc('purge_rate_hits')) as number;
    },
    async stuckCapturingOrders() {
      const rows = (must(await sb.rpc('stuck_capturing_orders')) as { id: string; hold_intent: string | null }[] | null) ?? [];
      return rows.map((r) => ({ id: r.id, holdIntent: r.hold_intent }));
    },
    async revertStaleCapture(orderId, to, detail) {
      return must(await sb.rpc('revert_stale_capture', { p_order: orderId, p_to: to, p_detail: detail })) as boolean;
    },
    async flagStuckOrders() {
      return (must(await sb.rpc('flag_stuck_orders')) as StuckOrder[] | null) ?? [];
    },
    async addOwnerAlert(a) {
      return must(await sb.rpc('add_owner_alert', {
        p_order: a.orderId, p_kind: a.kind, p_dedupe: a.dedupeKey, p_priority: a.priority, p_title: a.title,
      })) as number | null;
    },
    async markAlertSent(id) {
      must(await sb.rpc('mark_alert_sent', { p_id: id }));
    },
    async noteAlertAttempt(id) {
      must(await sb.rpc('note_alert_attempt', { p_id: id }));
    },
    async unsentAlerts() {
      return (must(await sb.rpc('unsent_alerts')) as OwnerAlertRow[] | null) ?? [];
    },
    async dismissAlerts(orderId, kinds) {
      return must(await sb.rpc('dismiss_alerts', { p_order: orderId, p_kinds: kinds })) as number;
    },
    async dismissAlert(id) {
      return must(await sb.rpc('dismiss_alert', { p_id: id })) as boolean;
    },
    async dismissAlertByKey(dedupeKey) {
      return must(await sb.rpc('dismiss_alert_by_key', { p_key: dedupeKey })) === true;
    },
    async briefsDueSoon(hours) {
      return (must(await sb.rpc('briefs_due_soon', { p_hours: hours })) as DueBrief[] | null) ?? [];
    },
    async holdsEndingSoon() {
      const rows = (must(await sb.rpc('holds_ending_soon')) as
        { id: string; number: number; plan: string | null; hold_expires_at: string; final: boolean }[] | null) ?? [];
      return rows.map((r) => ({ id: r.id, number: r.number, plan: r.plan, holdExpiresAt: r.hold_expires_at, final: r.final }));
    },
    async alertableEvents() {
      const rows = (must(await sb.rpc('alertable_events', { p_since: new Date(Date.now() - 2 * 86_400_000).toISOString() })) as
        { event_id: number; order_id: string | null; number: number | null; plan: string | null; kind: string; repeat_of: number | null }[] | null) ?? [];
      return rows.map((r) => ({ eventId: r.event_id, orderId: r.order_id, number: r.number, plan: r.plan, kind: r.kind, repeatOf: r.repeat_of ?? null }));
    },
    async repeatOwnerAlert(alertId, eventId) {
      const rows = (must(await sb.rpc('repeat_owner_alert', { p_alert: alertId, p_event: eventId })) as OwnerAlertRow[] | null) ?? [];
      return rows[0] ?? null;
    },
    async markSmsOptedOut(orderId) {
      return must(await sb.rpc('mark_sms_opted_out', { p_order: orderId })) as boolean;
    },
    async getOwnerSettings() {
      const r = must(await sb.from('settings').select('sms_enabled,key_dates,alert_sounds,brief_hours,brief_auto_hours,idle_minutes,handover_auto_hours,handover_extra,path2_rate_cents,path2_margin_pct,path2_base_cents,path2_base_hours,path2_rec_base_cents,path2_rec_base_hours,path2_slots,path2_weekly_hours,path2_paused,ai_monthly_limit_usd')
        .eq('id', 1).single()) as {
          sms_enabled: boolean; key_dates: KeyDate[]; alert_sounds: OwnerSettings['alertSounds']; brief_hours: number; brief_auto_hours: number; idle_minutes: number;
          handover_auto_hours: number; handover_extra: string | null;
          path2_rate_cents: number; path2_margin_pct: number; path2_base_cents: number; path2_base_hours: number;
          path2_rec_base_cents: number; path2_rec_base_hours: number; path2_slots: number; path2_weekly_hours: number; path2_paused: boolean;
          ai_monthly_limit_usd: number | string | null;
        };
      return {
        smsEnabled: r.sms_enabled, keyDates: r.key_dates, alertSounds: r.alert_sounds, briefHours: r.brief_hours, briefAutoHours: r.brief_auto_hours, idleMinutes: r.idle_minutes,
        handoverAutoHours: r.handover_auto_hours, handoverExtra: r.handover_extra ?? '',
        aiMonthlyLimitUsd: r.ai_monthly_limit_usd === null ? null : Number(r.ai_monthly_limit_usd),
        path2: {
          rateCents: r.path2_rate_cents, marginPct: r.path2_margin_pct, baseCents: r.path2_base_cents, baseHours: r.path2_base_hours,
          recBaseCents: r.path2_rec_base_cents, recBaseHours: r.path2_rec_base_hours, slots: r.path2_slots, weeklyHours: r.path2_weekly_hours,
          paused: r.path2_paused,
        },
      };
    },
    async updateOwnerSettings(p) {
      const row: Record<string, unknown> = {};
      if (p.smsEnabled !== undefined) row.sms_enabled = p.smsEnabled;
      if (p.keyDates !== undefined) row.key_dates = p.keyDates;
      if (p.alertSounds !== undefined) row.alert_sounds = p.alertSounds;
      if (p.briefHours !== undefined) row.brief_hours = p.briefHours;
      if (p.briefAutoHours !== undefined) row.brief_auto_hours = p.briefAutoHours;
      if (p.idleMinutes !== undefined) row.idle_minutes = p.idleMinutes;
      if (p.handoverAutoHours !== undefined) row.handover_auto_hours = p.handoverAutoHours;
      if (p.handoverExtra !== undefined) row.handover_extra = p.handoverExtra;
      if (p.aiMonthlyLimitUsd !== undefined) row.ai_monthly_limit_usd = p.aiMonthlyLimitUsd;
      if (p.path2 !== undefined) {
        row.path2_rate_cents = p.path2.rateCents; row.path2_margin_pct = p.path2.marginPct; row.path2_slots = p.path2.slots;
        row.path2_base_cents = p.path2.baseCents; row.path2_base_hours = p.path2.baseHours;
        row.path2_rec_base_cents = p.path2.recBaseCents; row.path2_rec_base_hours = p.path2.recBaseHours;
        row.path2_weekly_hours = p.path2.weeklyHours; row.path2_paused = p.path2.paused;
      }
      if (Object.keys(row).length === 0) return;
      must(await sb.from('settings').update(row).eq('id', 1));
    },
    async addAiSpend(r) {
      return must(await sb.rpc('add_ai_spend', { p_source: r.source, p_ref: r.ref, p_model: r.model, p_cost: r.costUsd })) === true;
    },
    async aiSpendMonth() {
      const n = Number(must(await sb.rpc('ai_spend_month')));
      return Number.isFinite(n) ? n : 0;
    },
    async startBuild(orderId, kind, by, note, draftId) {
      const args = { p_order: orderId, p_kind: kind, p_by: by, p_note: note, ...(draftId === undefined ? {} : { p_draft: draftId }) };
      const rows = (must(await sb.rpc('start_build', args)) as
        { outcome: StartOutcome; build_id: number | null }[] | null) ?? [];
      return { outcome: rows[0]?.outcome ?? 'not_found', buildId: rows[0]?.build_id ?? null };
    },
    async buildRunStarted(buildId, runId) {
      return must(await sb.rpc('build_run_started', { p_build: buildId, p_run: runId })) === true;
    },
    async setFullReport(buildId, report) {
      must(await sb.from('builds').update({ full_report: report }).eq('id', buildId));
    },
    async setQuality(buildId, quality) {
      must(await sb.from('builds').update({ quality }).eq('id', buildId));
    },
    async setPhoneCheck(buildId, ticks) {
      must(await sb.from('builds').update({ phone_check: ticks }).eq('id', buildId));
    },
    async finishBuild(buildId, r) {
      return must(await sb.rpc('finish_build', {
        p_build: buildId, p_ok: r.ok, p_preview: r.previewUrl, p_commit: r.commit, p_summary: r.summary,
        ...(r.mockup ? { p_pdf: r.mockup.pdf, p_shots: r.mockup.shots, p_theme: r.mockup.theme } : {}),
      })) as FinishOutcome;
    },
    async mockupDue() {
      const rows = (must(await sb.rpc('mockup_due')) as { order_id: string; number: number; draft_id: number; due_at: string }[] | null) ?? [];
      return rows.map((r) => ({ orderId: r.order_id, number: r.number, draftId: r.draft_id, dueAt: new Date(r.due_at).toISOString() }));
    },
    async createMockupUploadUrl(path) {
      const r = await sb.storage.from('brief-mockups').createSignedUploadUrl(path, { upsert: true });
      return must(r)!.signedUrl;
    },
    async mockupObjectExists(path) {
      const i = path.lastIndexOf('/');
      const r = await sb.storage.from('brief-mockups').list(path.slice(0, i), { search: path.slice(i + 1), limit: 10 });
      if (r.error) throw new Error('storage_error');
      return (r.data ?? []).some((f) => f.name === path.slice(i + 1));
    },
    async downloadMockup(path) {
      const r = await sb.storage.from('brief-mockups').download(path);
      if (r.error || !r.data) throw new Error('storage_error');
      return new Uint8Array(await r.data.arrayBuffer());
    },
    async signMockupUrl(path) {
      const r = await sb.storage.from('brief-mockups').createSignedUrl(path, 600);
      return must(r)!.signedUrl;
    },
    async stopBuild(orderId) {
      const rows = (must(await sb.rpc('stop_build', { p_order: orderId })) as { outcome: 'stopped' | 'none'; run_id: number | null }[] | null) ?? [];
      return { outcome: rows[0]?.outcome ?? 'none', runId: rows[0]?.run_id ?? null };
    },
    async getBuild(buildId) {
      return must(await sb.from('builds').select(BUILD_COLS).eq('id', buildId).maybeSingle()) as BuildRow | null;
    },
    async latestBuild(orderId) {
      const rows = must(await sb.from('builds').select(BUILD_COLS).eq('order_id', orderId).order('id', { ascending: false }).limit(1)) as BuildRow[] | null;
      return rows?.[0] ?? null;
    },
    async listBuilds(orderId) {
      return (must(await sb.from('builds').select(BUILD_COLS).eq('order_id', orderId).order('id')) as BuildRow[] | null) ?? [];
    },
    async hadOkBuild(orderId, beforeBuildId) {
      const rows = must(await sb.from('builds').select('id').eq('order_id', orderId).eq('status', 'ok').not('kind', 'in', '(sketch,mockup)')
        .lt('id', beforeBuildId).limit(1)) as { id: number }[] | null;
      return (rows?.length ?? 0) > 0;
    },
    async failStaleBuilds(hours) {
      const rows = (must(await sb.rpc('fail_stale_builds', { p_hours: hours })) as
        { order_id: string; build_id: number; number: number; plan: string | null }[] | null) ?? [];
      return rows.map((r) => ({ orderId: r.order_id, buildId: r.build_id, number: r.number, plan: r.plan }));
    },
    async autoBuildCandidates() {
      const rows = (must(await sb.rpc('auto_build_candidates')) as
        { order_id: string; number: number; plan: string | null; has_plan: boolean }[] | null) ?? [];
      return rows.map((r) => ({ orderId: r.order_id, number: r.number, plan: r.plan, hasPlan: r.has_plan }));
    },
    async getAutoBuildHours() {
      const r = must(await sb.from('settings').select('auto_build_hours').eq('id', 1).single()) as { auto_build_hours: number | null };
      return r.auto_build_hours;
    },
    async autoRoundCandidates() {
      return dueRows(must(await sb.rpc('auto_round_candidates')));
    },
    async missedPromises() {
      const rows = (must(await sb.rpc('missed_promises')) as
        { order_id: string; number: number; plan: string | null; round_id: number | null; round_number: number | null }[] | null) ?? [];
      return rows.map((r) => ({ orderId: r.order_id, number: r.number, plan: r.plan, roundId: r.round_id, roundNumber: r.round_number }));
    },
    async cleanupsGivenUp() {
      const rows = (must(await sb.rpc('cleanups_given_up')) as
        { id: number; slug: string; reason: CleanupReason; attempts: number; created_epoch: number }[] | null) ?? [];
      return rows.map((r) => ({ id: r.id, slug: r.slug, reason: r.reason, attempts: r.attempts, createdEpoch: Number(r.created_epoch) }));
    },
    async hostingEndingDue() {
      const rows = (must(await sb.rpc('hosting_ending_due')) as { order_id: string; hosted_until: string }[] | null) ?? [];
      return rows.map((r) => ({ orderId: r.order_id, hostedUntil: r.hosted_until }));
    },
    async hostingExpiredDue() {
      const rows = (must(await sb.rpc('hosting_expired_due')) as { order_id: string; slug: string | null }[] | null) ?? [];
      return rows.map((r) => ({ orderId: r.order_id, slug: r.slug }));
    },
    async expireHosting(orderId) {
      return must(await sb.rpc('expire_hosting', { p_order: orderId })) === true;
    },
    async clientDataDue() {
      const rows = (must(await sb.rpc('client_data_due')) as { order_id: string }[] | null) ?? [];
      return rows.map((r) => r.order_id);
    },
    async deleteClientData(orderId) {
      return must(await sb.rpc('delete_client_data', { p_order: orderId })) === true;
    },
    async getPlan() {
      const [plan, ticks, notes, dates] = await Promise.all([
        sb.from('plan').select('doc,updated_at').eq('id', 1).maybeSingle(),
        sb.from('plan_ticks').select('item,state,at'),
        sb.from('plan_notes').select('*').order('created_at', { ascending: false }).limit(500),
        sb.from('plan_dates').select('id,title,on_date').order('on_date'),
      ]);
      const p = must(plan) as { doc: Record<string, unknown>; updated_at: string } | null;
      return {
        doc: p?.doc ?? null, updatedAt: p?.updated_at ?? null, ticks: (must(ticks) as PlanAll['ticks'] | null) ?? [],
        notes: (must(notes) as PlanNoteRow[] | null) ?? [], dates: (must(dates) as PlanAll['dates'] | null) ?? [],
      };
    },
    async savePlan(doc) {
      must(await sb.rpc('save_plan', { p_doc: doc }));
    },
    async setPlanTick(item, state) {
      must(await sb.from('plan_ticks').upsert({ item, state, at: new Date().toISOString() }));
    },
    async savePlanNote(n) {
      must(await sb.from('plan_notes').upsert({ ...n, sent_at: null, updated_at: new Date().toISOString() }));
    },
    async markPlanNoteSent(id) {
      const rows = must(await sb.from('plan_notes').update({ sent_at: new Date().toISOString() }).eq('id', id).select('id')) as { id: string }[] | null;
      return (rows?.length ?? 0) > 0;
    },
    async deletePlanNote(id) {
      must(await sb.from('plan_notes').delete().eq('id', id));
    },
    async savePlanDate(d) {
      must(await sb.from('plan_dates').upsert(d));
    },
    async deletePlanDate(id) {
      must(await sb.from('plan_dates').delete().eq('id', id));
    },
    async searchClients(q) {
      return (must(await sb.rpc('search_clients', { p_q: q })) as ClientHit[] | null) ?? [];
    },
    async correctClient(orderId, c) {
      return must(await sb.rpc('correct_client', { p_order: orderId, p_first_name: c.firstName, p_email: c.email, p_phone: c.phone })) === true;
    },
    async eraseClient(orderId) {
      const r = must(await sb.rpc('erase_client', { p_order: orderId }));
      if (typeof r !== 'string') throw new Error('db_error');
      return r as EraseOutcome;
    },
    async draftById(draftId) {
      return must(await sb.from('drafts').select('*').eq('id', draftId).maybeSingle()) as DraftRow | null;
    },
    async deleteDraft(draftId) {
      return must(await sb.rpc('delete_draft', { p_draft: draftId })) === true;
    },
    async removeHandoverZips(slug) {
      const bucket = sb.storage.from('handovers');
      const list = await bucket.list(slug, { limit: 100 });
      if (list.error) throw new Error('storage_error');
      const paths = (list.data ?? []).filter((f) => f.id !== null).map((f) => `${slug}/${f.name}`);
      if (paths.length === 0) return 0;
      const r = await bucket.remove(paths);
      if (r.error) throw new Error('storage_error');
      return paths.length;
    },
    async setBuildPlan(orderId, text) {
      return must(await sb.rpc('set_build_plan', { p_order: orderId, p_text: text })) === true;
    },
    async closeJob(orderId, by) {
      return must(await sb.rpc('close_job', { p_order: orderId, p_by: by })) as 'closing' | 'wrong_stage' | 'already';
    },
    async handoverCandidates() {
      return dueRows(must(await sb.rpc('handover_candidates')));
    },
    async handoverSendDue() {
      return dueRows(must(await sb.rpc('handover_send_due')));
    },
    async handoverRemindDue() {
      return dueRows(must(await sb.rpc('handover_remind_due')));
    },
    async listRounds(orderId) {
      return (must(await sb.from('rounds').select(ROUND_COLS).eq('order_id', orderId).order('number')) as RoundRow[] | null) ?? [];
    },
    async saveLastCheck(keyHash, items) {
      return must(await sb.rpc('save_last_check', { p_key_hash: keyHash, p_items: items })) === true;
    },
    async lastCheck(keyHash) {
      const r = must(await sb.from('notes_keys').select('last_check').eq('key_hash', keyHash).is('revoked_at', null).maybeSingle()) as
        { last_check: unknown } | null;
      return r?.last_check ?? null;
    },
    async pairCodeSlug(codeHash) {
      const c = must(await sb.from('pair_codes').select('order_id').eq('code_hash', codeHash).maybeSingle()) as { order_id: string } | null;
      if (!c) return null;
      const o = must(await sb.from('orders').select('app_slug').eq('id', c.order_id).maybeSingle()) as { app_slug: string | null } | null;
      return o?.app_slug ?? null;
    },
    async mintPairCode(orderId, codeHash) {
      return must(await sb.rpc('mint_pair_code', { p_order: orderId, p_code_hash: codeHash })) as 'ok' | 'wrong_stage';
    },
    async redeemPairCode(codeHash, keyHash) {
      const rows = (must(await sb.rpc('redeem_pair_code', { p_code_hash: codeHash, p_key_hash: keyHash })) as
        { outcome: RedeemOutcome; order_id: string | null }[] | null) ?? [];
      return { outcome: rows[0]?.outcome ?? 'bad_code', orderId: rows[0]?.order_id ?? null };
    },
    async keyOrder(keyHash) {
      const rows = (must(await sb.rpc('key_order', { p_key_hash: keyHash })) as
        ({ order_id: string; slug: string | null; plan: string | null; stage: string; closing_at: string | null; plan_ends_at: string | null;
          paused_at: string | null; rounds_left: number } & Omit<RoundsLeftSql, 'left'>)[] | null) ?? [];
      const r = rows[0];
      if (!r) return null;
      return {
        orderId: r.order_id, slug: r.slug, plan: r.plan, stage: r.stage, closingAt: r.closing_at, planEndsAt: r.plan_ends_at, pausedAt: r.paused_at,
        roundsLeft: roundsLeftRow({ left: r.rounds_left, per_day: r.per_day, open: r.open, reason: r.reason }),
      };
    },
    async roundsLeft(orderId) {
      const rows = (must(await sb.rpc('rounds_left', { p_order: orderId })) as RoundsLeftSql[] | null) ?? [];
      return rows[0] ? roundsLeftRow(rows[0]) : { left: 0, perDay: false, open: false, reason: 'not_delivered' };
    },
    async submitRound(keyHash, items, raw) {
      const rows = (must(await sb.rpc('submit_round', { p_key_hash: keyHash, p_items: items, p_raw: raw })) as
        { outcome: SubmitOutcome; round_id: number | null; number: number | null }[] | null) ?? [];
      return { outcome: rows[0]?.outcome ?? 'bad', roundId: rows[0]?.round_id ?? null, number: rows[0]?.number ?? null };
    },
    async ruleNote(noteId, ruling, reason) {
      return must(await sb.rpc('rule_note', { p_note: noteId, p_ruling: ruling, p_reason: reason })) as 'ok' | 'not_found';
    },
    async revokeNotesKeys(orderId) {
      return must(await sb.rpc('revoke_notes_keys', { p_order: orderId })) as number;
    },
    async listNotes(roundId) {
      return (must(await sb.from('notes').select(NOTE_COLS).eq('round_id', roundId).order('position')) as NoteRow[] | null) ?? [];
    },
    async getNote(noteId) {
      return (must(await sb.from('notes').select(NOTE_COLS).eq('id', noteId).maybeSingle()) as NoteRow | null) ?? null;
    },
    async markTestOrder(orderId) {
      return must(await sb.rpc('mark_test_order', { p_order: orderId })) === true;
    },
    async claimCancelRefund(orderId) {
      const rows = (must(await sb.rpc('claim_cancel_refund', { p_order: orderId })) as
        { outcome: CancelOutcome; hold_intent: string | null; fee_intent: string | null; attempt: number | null }[] | null) ?? [];
      return {
        outcome: rows[0]?.outcome ?? 'wrong_stage', holdIntent: rows[0]?.hold_intent ?? null, feeIntent: rows[0]?.fee_intent ?? null,
        attempt: rows[0]?.attempt ?? 0,
      };
    },
    async completeCancelRefund(orderId, feeToo) {
      return must(await sb.rpc('complete_cancel_refund', { p_order: orderId, p_fee_too: feeToo })) === true;
    },
    async deleteTestOrder(orderId) {
      const rows = (must(await sb.rpc('delete_test_order', { p_order: orderId })) as
        { outcome: 'deleted' | 'not_test' | 'not_found' | 'busy'; slug: string | null }[] | null) ?? [];
      return { outcome: rows[0]?.outcome ?? 'not_found', slug: rows[0]?.slug ?? null };
    },
    async cleanupsDue() {
      return (must(await sb.rpc('cleanups_due')) as Omit<CleanupRow, 'tried_at'>[] | null) ?? [];
    },
    async claimCleanup(id) {
      return must(await sb.rpc('claim_cleanup', { p_id: id })) === true;
    },
    async finishCleanup(id, ok) {
      return must(await sb.rpc('finish_cleanup', { p_id: id, p_ok: ok })) === true;
    },
    async getCleanup(id) {
      return must(await sb.from('studio_cleanups').select('id,slug,reason,status,attempts,created_at,tried_at').eq('id', id).maybeSingle()) as CleanupRow | null;
    },
    async getCleanupBySlug(slug) {
      return must(await sb.from('studio_cleanups').select('id,slug,reason,status,attempts,created_at,tried_at').eq('slug', slug).maybeSingle()) as CleanupRow | null;
    },
    async removeOrderObjects(orderId) {
      // a page of 100 at a time until the folder is empty (bounded, in case a removal silently keeps an object)
      const clear = async (name: string, dir: string) => {
        const bucket = sb.storage.from(name);
        let n = 0;
        for (let i = 0; i < 20; i++) {
          const list = await bucket.list(dir, { limit: 100 });
          if (list.error) throw new Error('storage_error');
          const paths = (list.data ?? []).filter((f) => f.id !== null).map((f) => `${dir}/${f.name}`);
          if (paths.length === 0) return n;
          const r = await bucket.remove(paths);
          if (r.error) throw new Error('storage_error');
          n += paths.length;
        }
        throw new Error('storage_error');
      };
      // brief-mockups (0040): '<orderId>/d<draftId>-b<buildId>/<file>', a folder per run: list the folders, clear each
      const mockupDirs = async () => {
        const list = await sb.storage.from('brief-mockups').list(orderId, { limit: 100 });
        if (list.error) throw new Error('storage_error');
        return (list.data ?? []).filter((f) => f.id === null).map((f) => `${orderId}/${f.name}`);
      };
      let mockups = 0;
      let dirs = await mockupDirs();
      for (let i = 0; dirs.length > 0; i++) {
        if (i === 5) throw new Error('storage_error'); // bounded, as clear
        for (const dir of dirs) mockups += await clear('brief-mockups', dir);
        dirs = await mockupDirs();
      }
      return await clear('uploads', `orders/${orderId}`) + await clear('briefs', orderId) + await clear('note-photos', orderId) + mockups;
    },
    async createHandoverUrl(path) {
      const r = await sb.storage.from('handovers').createSignedUrl(path, 600);
      return must(r)!.signedUrl;
    },
    async activeNotesKeys(orderId) {
      const r = await sb.from('notes_keys').select('id', { count: 'exact', head: true }).eq('order_id', orderId).is('revoked_at', null);
      if (r.error) throw new Error('db_error');
      return r.count ?? 0;
    },
    async getHandoverExtra() {
      const r = must(await sb.from('settings').select('handover_extra').eq('id', 1).single()) as { handover_extra: string | null };
      return r.handover_extra ?? '';
    },
    async ping() {
      if (must(await sb.rpc('keepalive')) !== 1) throw new Error('db_error');
    },
    async queueBriefDraft(orderId, note) {
      const rows = (must(await sb.rpc('queue_brief_draft', { p_order: orderId, p_note: note })) as
        { outcome: DraftQueueOutcome; draft_id: number | null }[] | null) ?? [];
      if (!rows[0]?.outcome) throw new Error('db_error');
      return { outcome: rows[0].outcome, draftId: rows[0].draft_id };
    },
    async claimBriefDraft(id) {
      return must(await sb.rpc('claim_brief_draft', { p_id: id })) === true;
    },
    async finishBriefDraft(id, r) {
      const ok = !('error' in r);
      return must(await sb.rpc('finish_brief_draft', {
        p_id: id, p_ok: ok, p_brief: ok ? r.brief : null, p_plan: ok ? r.buildPlan : null, p_fit: ok ? r.fit : null,
        p_fit_note: ok ? r.fitNote : null, p_title: ok ? r.title : null, p_model: r.model, p_error: ok ? null : r.error,
        p_estimate_hours: ok ? r.estimateHours : null, p_suggestions: ok ? r.suggestions : null, p_deck: ok ? r.deck : null,
      })) as DraftFinishOutcome;
    },
    async staleBriefDrafts() {
      const rows = (must(await sb.rpc('stale_brief_drafts')) as { id: number; order_id: string; attempts: number; failed: boolean; alert: boolean }[] | null) ?? [];
      return rows.map((r) => ({ id: r.id, orderId: r.order_id, attempts: r.attempts, failed: r.failed, alert: r.alert }));
    },
    async latestBriefDrafts(orderId, limit) {
      return (must(await sb.from('brief_drafts').select(DRAFT_COLS).eq('order_id', orderId).order('n', { ascending: false })
        .limit(limit)) as BriefDraftRow[] | null) ?? [];
    },
    async getBriefDraft(id) {
      return must(await sb.from('brief_drafts').select(DRAFT_COLS).eq('id', id).maybeSingle()) as BriefDraftRow | null;
    },
    async setBriefExample(briefId, on) {
      return must(await sb.rpc('set_brief_example', { p_brief: briefId, p_on: on })) === true;
    },
    async exampleBriefs(limit) {
      return (must(await sb.rpc('example_briefs', { p_limit: limit })) as ExampleBrief[] | null) ?? [];
    },
    async setPreviewRefund(orderId, state) {
      return must(await sb.rpc('set_preview_refund', { p_order: orderId, p_state: state })) === true;
    },
    async offerPath2(orderId, briefId, quote, eta) {
      return must(await sb.rpc('offer_path2', { p_order: orderId, p_brief: briefId, p_quote: quote, p_eta: eta })) === true;
    },
    async cancelPath2Offer(orderId) {
      return must(await sb.rpc('cancel_path2_offer', { p_order: orderId })) === true;
    },
    async path2Job(orderId) {
      const r = must(await sb.from('path2_jobs').select('id,order_id,brief_id,state,quote,eta,first_session,second_session,first_paid_at,second_paid_at,'
        + 'halfway_preview,halfway_done,halfway_left,halfway_at,app_url,delivered_at,stopped_at,stopped_from')
        .eq('order_id', orderId).maybeSingle()) as Path2JobRow | null;
      return r ? toPath2Job(r) : null;
    },
    async path2HoursAhead() {
      const rows = (must(await sb.from('path2_jobs').select('quote').in('state', [...PATH2_AHEAD])) as { quote: unknown }[] | null) ?? [];
      return rows.reduce((n, r) => n + hoursOf(r.quote), 0);
    },
    async chooseFull(orderId) {
      const r = must(await sb.rpc('choose_full', { p_order: orderId }));
      if (typeof r !== 'string') throw new Error('db_error');
      return r;
    },
    async setPath2Session(orderId, half, sessionId, prev) {
      const col = half === 'first' ? 'first_session' : 'second_session';
      const q = sb.from('path2_jobs').update({ [col]: sessionId, updated_at: new Date().toISOString() }).eq('order_id', orderId)
        .eq('state', WAITS_ON[half]);
      const rows = must(await (prev === null ? q.is(col, null) : q.eq(col, prev)).select('id')) as unknown[] | null;
      return (rows?.length ?? 0) > 0;
    },
    async path2Start(orderId) {
      return must(await sb.rpc('path2_start', { p_order: orderId })) as Path2StartOutcome;
    },
    async path2Halfway(orderId, check) {
      return must(await sb.rpc('path2_halfway', { p_order: orderId, p_preview: check.previewUrl, p_done: check.done, p_left: check.left })) as
        'sent' | 'already' | 'wrong_state' | 'no_job' | 'bad_input';
    },
    async path2Stop(orderId, from) {
      return must(await sb.rpc('path2_stop', { p_order: orderId, p_from: from })) as Path2StopOutcome;
    },
    async path2Deliver(orderId, appUrl) {
      return must(await sb.rpc('path2_deliver', { p_order: orderId, p_url: appUrl })) as 'delivered' | 'already' | 'wrong_state' | 'no_job' | 'bad_input';
    },
    async path2Cancel(orderId) {
      return must(await sb.rpc('path2_cancel', { p_order: orderId })) as 'cancelled' | 'already' | 'wrong_state' | 'no_job';
    },
    async path2Paid(orderId, half, amountCents, sessionId) {
      return must(await sb.rpc('path2_paid', { p_order: orderId, p_half: half, p_amount: amountCents, p_session: sessionId })) as Path2PaidOutcome;
    },
    async path2Busy() {
      const { count, error } = await sb.from('path2_jobs').select('id', { count: 'exact', head: true }).in('state', [...PATH2_BUSY]);
      if (error) throw new Error('db_error');
      return count ?? 0;
    },
    async briefAutoDue() {
      const rows = (must(await sb.rpc('brief_auto_due')) as {
        order_id: string; number: number; plan: string | null; draft_id: number; finished_at: string; due_at: string;
      }[] | null) ?? [];
      return rows.map((r) => ({
        orderId: r.order_id, number: r.number, plan: r.plan, draftId: r.draft_id,
        finishedAt: new Date(r.finished_at).toISOString(), dueAt: new Date(r.due_at).toISOString(),
      }));
    },
  };
}

/** Wires the real Db from function secrets. */
export function dbFromEnv(env: (k: string) => string | undefined = (k) => Deno.env.get(k)): Db {
  return createDb(env('SUPABASE_URL')!, env('SUPABASE_SERVICE_ROLE_KEY')!);
}

/** In-memory Db for tests (also usable by later functions' tests). */
export type FakeBrief = Omit<BriefRow, 'draft_id' | 'example' | 'designed' | 'mockup_shots'> & {
  order_id: string; draft_id?: number | null; example?: boolean; designed?: boolean; mockup_shots?: string[] | null;
};
export interface FakeOrderEvent { order_id: string | null; kind: string; detail: Record<string, unknown>; at?: string }
/** `now` stands in for the database clock (SQL now()) where a fake mirrors time-dependent SQL. */
export function createFakeDb(now: () => Date = () => new Date()): Db & {
  drafts: DraftRow[];
  visits: { kind: VisitKind; source: string | null }[];
  hits: Map<string, number>;
  orders: OrderRow[];
  orderEvents: FakeOrderEvent[];
  stripeEvents: Map<string, { type: string; processed_at: string | null }>;
  settings: {
    prices: unknown; paid_orders_count: number; founding_limit: number; auto_build_hours: number | null; handover_auto_hours: number;
    handover_extra: string; brief_auto_since: string;
  };
  objects: Set<string>;
  ownerAlerts: OwnerAlertRow[];
  /** The owner's settings, but for handoverAutoHours and handoverExtra (in `settings`). */
  ownerSettings: Omit<OwnerSettings, 'handoverAutoHours' | 'handoverExtra'>;
  /** Brief rows; draft_id and example may be left out (null and false). */
  briefs: FakeBrief[];
  briefDrafts: BriefDraftRow[];
  /** path2_jobs rows (0030). */
  path2Jobs: Path2JobRow[];
  /** The `briefs` bucket: path -> bytes (an upload to an existing path fails: no upsert). */
  briefObjects: Map<string, Uint8Array>;
  /** Creation times (ISO) for tests: a path missing here counts as created now. */
  objectTimes: Map<string, string>;
  briefObjectTimes: Map<string, string>;
  builds: BuildRow[];
  rounds: RoundRow[];
  notesKeys: NotesKeyRow[];
  pairCodes: PairCodeRow[];
  notes: NoteRow[];
  cleanups: CleanupRow[];
  /** The `handovers` bucket's objects (paths). */
  handoverZips: Set<string>;
  /** The `note-photos` bucket's objects (paths). */
  notePhotos: Set<string>;
  /** The `brief-mockups` bucket (0040): path -> bytes. */
  mockupObjects: Map<string, Uint8Array>;
  /** ai_spend rows (0042); `at` is ISO (now() when written). */
  aiSpend: (NewAiSpend & { at: string })[];
} {
  const drafts: DraftRow[] = [];
  const visits: { kind: VisitKind; source: string | null }[] = [];
  const hits = new Map<string, number>();
  const orders: OrderRow[] = [];
  const orderEvents: FakeOrderEvent[] = [];
  const stripeEvents = new Map<string, { type: string; processed_at: string | null }>();
  const settings = {
    prices: structuredClone(DEFAULT_PRICES) as unknown, paid_orders_count: 0, founding_limit: 20, auto_build_hours: 3 as number | null,
    handover_auto_hours: 3, handover_extra: '',
    /** 0035: the brief auto-send lists only drafts finished at or after this (the deploy). The fake starts at the epoch. */
    brief_auto_since: '1970-01-01T00:00:00.000Z',
  };
  const builds: BuildRow[] = [];
  const rounds: RoundRow[] = [];
  const notesKeys: NotesKeyRow[] = [];
  const pairCodes: PairCodeRow[] = [];
  const notes: NoteRow[] = [];
  const cleanups: CleanupRow[] = [];
  const handoverZips = new Set<string>();
  const notePhotos = new Set<string>();
  const mockupObjects = new Map<string, Uint8Array>();
  const aiSpend: (NewAiSpend & { at: string })[] = [];
  const objects = new Set<string>();
  const ownerAlerts: OwnerAlertRow[] = [];
  const ownerSettings: Omit<OwnerSettings, 'handoverAutoHours' | 'handoverExtra'> = {
    smsEnabled: false,
    keyDates: [
      { key: 'supabase_token', label: 'Supabase access token', expires: '2027-03-07', doc: 'setup.md §3.6 and §8d' },
      { key: 'anthropic_key', label: 'Anthropic API key', expires: '2027-12-07', doc: 'setup.md §7 and §8b' },
    ],
    alertSounds: {},
    briefHours: 24,
    briefAutoHours: 3,
    idleMinutes: 5,
    aiMonthlyLimitUsd: null,
    path2: {
      rateCents: 2500, marginPct: 5, baseCents: 15000, baseHours: 5, recBaseCents: 7500, recBaseHours: 3, slots: 2, weeklyHours: 15, paused: false,
    },
  };
  let alertSeq = 0;
  const briefs: FakeBrief[] = [];
  const briefDrafts: BriefDraftRow[] = [];
  const path2Jobs: Path2JobRow[] = [];
  // SQL draft_alert_due (0029): the order still waits for a brief and none was sent since the draft was created
  const draftAlertDue = (d: BriefDraftRow) => ['submitted', 'brief'].includes(orders.find((x) => x.id === d.order_id)?.stage ?? '')
    && !briefs.some((b) => b.order_id === d.order_id && b.created_at >= d.created_at);
  const rekicked = new Set<number>(); // draft ids re-kicked once by staleBriefDrafts (SQL brief_drafts.rekicks)
  const MINUTE = 60_000;
  const briefObjects = new Map<string, Uint8Array>();
  const objectTimes = new Map<string, string>();
  const briefObjectTimes = new Map<string, string>();
  const ev = (order_id: string | null, kind: string, detail: Record<string, unknown>) =>
    orderEvents.push({ order_id, kind, detail, at: now().toISOString() });
  /** SQL client_data_delete_at (0045): when an order's client data is due for deletion (ms); null when never by itself. */
  const clientDataDeleteAt = (o: OrderRow): number | null => {
    const ms = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : null);
    let from: number | null = null;
    if (o.stage === 'complete') {
      const j = path2Jobs.find((x) => x.order_id === o.id);
      const delivered = ms(j?.delivered_at);
      from = ms(o.hosted_until) ?? (delivered !== null ? delivered + 30 * DAY : ms(j?.stopped_at));
    } else if (o.stage === 'declined') {
      const closed = orderEvents.filter((e) => e.order_id === o.id && !!e.at
        && ['order_declined', 'order_closed_by_owner', 'brief_only', 'cancel_refund', 'path2_cancelled'].includes(e.kind));
      if (closed.length) from = Math.max(...closed.map((e) => ms(e.at)!));
    }
    return from === null ? null : from + 90 * DAY;
  };
  const planAll: PlanAll = { doc: null, updatedAt: null, ticks: [], notes: [], dates: [] };
  /** SQL wipe_client_content (0046). */
  const wipeClient = (o: OrderRow) => {
    const orderId = o.id;
    const drop = (rows: { order_id: string }[]) => {
      let n = 0;
      for (let i = rows.length - 1; i >= 0; i--) if (rows[i].order_id === orderId) n += rows.splice(i, 1).length;
      return n;
    };
    for (const j of path2Jobs) {
      if (j.order_id !== orderId) continue;
      const { items: _items, ...quote } = j.quote;
      Object.assign(j, { brief_id: null, quote, halfway_preview: null, halfway_done: null, halfway_left: null });
    }
    const counts = { briefs: drop(briefs), drafts: drop(briefDrafts), notes: drop(notes) };
    for (const r of rounds) if (r.order_id === orderId) r.raw_words = null;
    for (const k of notesKeys) {
      if (k.order_id === orderId) Object.assign(k, { last_check: null, revoked_at: k.revoked_at ?? now().toISOString() });
    }
    for (const b of builds) if (b.order_id === orderId) Object.assign(b, { note: null, summary: null });
    Object.assign(o, { summary: null, answers: null, uploads: null, brief_path: null, build_plan: null });
    return counts;
  };
  const erased = (orderId: string) => orderEvents.some((e) => e.order_id === orderId && e.kind === 'client_erased');
  const clientDataDone = (orderId: string) => orderEvents.some((e) => e.order_id === orderId && e.kind === 'client_data_deleted');
  const isOpen = (orderId: string) => builds.some((b) => b.order_id === orderId && (b.status === 'starting' || b.status === 'running'));
  // SQL cleanups_due / claim_cleanup (0029): a slug whose order has a build open waits
  const slugBuildOpen = (slug: string) => orders.some((o) => o.app_slug === slug && isOpen(o.id));
  const newSlug = () => {
    for (;;) {
      const v = 'nw-' + Array.from({ length: 10 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join('');
      if (!orders.some((o) => o.app_slug === v)) return v;
    }
  };
  const HOUR = 3_600_000;
  /** SQL floor(extract(epoch from created_at))::bigint: the clean-up row's created time in whole seconds. */
  const epochOf = (c: CleanupRow) => Math.floor(new Date(c.created_at).getTime() / 1000);
  const OPEN_ROUND: RoundStatus[] = ['queued', 'building', 'testing'];
  const roundsOf = (orderId: string) => rounds.filter((r) => r.order_id === orderId).sort((a, b) => a.number - b.number);
  const hasOpenRound = (orderId: string) => rounds.some((r) => r.order_id === orderId && OPEN_ROUND.includes(r.status));
  /** SQL plan_clock (0023). */
  const planClock = (o: OrderRow) => {
    if (hasOpenRound(o.id)) {
      o.paused_at ??= now().toISOString();
    } else if (o.paused_at) {
      if (o.plan_ends_at) {
        o.plan_ends_at = new Date(new Date(o.plan_ends_at).getTime() + now().getTime() - new Date(o.paused_at).getTime()).toISOString();
      }
      o.paused_at = null;
    }
  };
  const setRounds = (ids: number[], from: RoundStatus, to: RoundStatus, deliveredAt = false) => {
    for (const r of rounds) {
      if (!ids.includes(r.id) || r.status !== from) continue;
      r.status = to;
      if (deliveredAt) r.delivered_at = now().toISOString();
    }
  };
  /** SQL (0040): the mockup's own draft, only while this build is still its latest run. */
  const mockupDraft = (b: BuildRow) => b.kind === 'mockup'
    ? briefDrafts.find((d) => d.id === b.draft_id && d.mockup_build_id === b.id) ?? null : null;
  const finish = (buildId: number, r: { ok: boolean; previewUrl: string | null; commit: string | null; summary: string | null; mockup?: MockupResult }): FinishOutcome => {
    const b = builds.find((x) => x.id === buildId);
    if (!b || (b.status !== 'starting' && b.status !== 'running')) return 'already';
    const o = orders.find((x) => x.id === b.order_id)!;
    b.finished_at = now().toISOString();
    b.commit_sha = r.commit;
    const head = isHeadStart(b);
    const draft = b.kind === 'mockup' ? { draft: b.draft_id } : head ? { head_start: true } : {};
    const need = b.kind === 'sketch' || b.kind === 'mockup' ? ['submitted', 'brief'] : head ? ['full_build', 'complete']
      : [b.kind === 'build' ? 'building' : b.kind === 'deliver' && b.purpose === 'first' ? 'testing' : 'delivered'];
    if (!need.includes(o.stage)) {
      b.status = 'failed';
      b.summary = 'stage_changed';
      const d = mockupDraft(b);
      if (d) d.mockup_status = 'failed';
      ev(o.id, 'build_dropped', { build: buildId, kind: b.kind, reason: 'stage_changed', stage: o.stage, ...draft });
      return 'already';
    }
    b.summary = r.summary;
    if (!r.ok) {
      b.status = 'failed';
      if (b.kind === 'build' && !head) o.stage = b.from_stage;
      if (b.kind === 'round') {
        setRounds(b.round_ids, 'building', 'queued');
        planClock(o);
      }
      const d = mockupDraft(b);
      if (d) d.mockup_status = 'failed';
      ev(o.id, b.kind === 'sketch' ? 'sketch_failed' : b.kind === 'mockup' ? 'mockup_failed' : 'build_failed',
        { build: buildId, kind: b.kind, summary: r.summary, ...draft });
      return 'reverted';
    }
    b.status = 'ok';
    b.preview_url = r.previewUrl;
    ev(o.id, b.kind === 'sketch' ? 'sketch_ok' : b.kind === 'mockup' ? 'mockup_ok' : 'build_ok', {
      build: buildId, kind: b.kind, purpose: b.purpose, preview_url: r.previewUrl, commit: r.commit,
      ...(b.kind === 'mockup' ? { ...draft, shots: r.mockup?.shots.length ?? 0 } : draft),
    });
    if (head) return 'full_ready'; // only the build row changes (0043)
    const t = now();
    if (b.kind === 'sketch') {
      o.sketch_url = r.previewUrl;
      return 'sketch_ready';
    }
    if (b.kind === 'mockup') {
      const d = mockupDraft(b);
      if (d) {
        Object.assign(d, {
          mockup_status: 'ready', mockup_pdf_path: r.mockup?.pdf ?? null, mockup_shots: r.mockup ? [...r.mockup.shots] : null,
          mockup_theme: r.mockup ? structuredClone(r.mockup.theme) : null,
        });
      }
      return 'mockup_ready';
    }
    if (b.kind === 'build') {
      o.stage = 'testing';
      o.preview_url = r.previewUrl;
      return 'testing';
    }
    if (b.kind === 'round') {
      setRounds(b.round_ids, 'building', 'testing');
      o.preview_url = r.previewUrl;
      planClock(o);
      return 'round_testing';
    }
    if (b.kind === 'handover') {
      o.handover_ready_at = t.toISOString();
      o.handover_zip_path = handoverZipPath(o.app_slug!, buildId);
      return 'handover_ready';
    }
    if (b.purpose === 'first') {
      const rule = PLAN_RULES[o.plan ?? ''] ?? PLAN_RULES.starter;
      o.stage = 'delivered';
      o.delivered_at ??= t.toISOString();
      o.app_url = `https://${o.app_slug}.pages.dev`;
      o.plan_ends_at = new Date(t.getTime() + rule.hours * HOUR).toISOString();
      o.rounds_max = rule.roundsMax;
      o.rounds_per_day = rule.roundsPerDay;
      return 'delivered';
    }
    if (b.purpose === 'rounds') {
      setRounds(b.round_ids, 'testing', 'delivered', true);
      planClock(o);
      return 'round_delivered';
    }
    // purpose 'final': Send to client
    o.stage = 'complete';
    o.handover_sent_at = t.toISOString();
    o.hosted_until = new Date(t.getTime() + 30 * 24 * HOUR).toISOString();
    ev(o.id, 'handover_sent', { build: buildId });
    return 'complete';
  };
  const etDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);
  /** SQL rounds_left (0024). */
  const roundsLeftOf = (orderId: string): RoundsLeft => {
    const o = orders.find((x) => x.id === orderId);
    if (!o) return { left: 0, perDay: false, open: false, reason: 'not_delivered' };
    const perDay = o.rounds_per_day != null;
    const counted = rounds.filter((r) => r.order_id === orderId && r.counted
      && (!perDay || etDay(new Date(r.sent_at)) === etDay(now()))).length;
    const left = Math.max((perDay ? o.rounds_per_day! : o.rounds_max ?? 0) - counted, 0);
    const reason: RoundsLeft['reason'] = o.stage === 'complete' ? 'ended'
      : o.stage !== 'delivered' ? 'not_delivered'
      : o.closing_at || o.handover_ready_at ? 'closing'
      : o.plan_ends_at && new Date(o.plan_ends_at) <= (o.paused_at ? new Date(o.paused_at) : now()) ? 'ended'
      : left === 0 ? 'none_left'
      : null;
    return { left, perDay, open: reason === null, reason };
  };
  /** SQL queue_cleanup (0025): a pending or running row is left; a done or failed one is queued again. */
  const queueCleanup = (slug: string, reason: CleanupReason) => {
    if (!/^nw-[a-z]{10}$/.test(slug)) throw new Error('db_error'); // the studio_cleanups slug check (23514)
    const c = cleanups.find((x) => x.slug === slug);
    const t = now().toISOString();
    if (!c) {
      cleanups.push({ id: cleanups.reduce((m, x) => Math.max(m, x.id), 0) + 1, slug, reason, status: 'pending', attempts: 0, created_at: t, tried_at: null });
    } else if (c.status === 'done' || c.status === 'failed') {
      Object.assign(c, { reason, status: 'pending', attempts: 0, tried_at: null, created_at: t });
    }
  };
  const activeKey = (keyHash: string) => notesKeys.find((k) => k.key_hash === keyHash && !k.revoked_at);
  const NOTE_TAGS = ['style', 'layout', 'wording', 'feature', 'bug', 'praise', 'complaint', 'other'];
  const isStr = (v: unknown) => typeof v === 'string';
  /** SQL length(): code points, not UTF-16 units. */
  const cpLen = (v: string) => [...v].length;
  /** SQL btrim(x, E' \t\r\n') (0024): only space, tab, CR and LF. */
  const trimWs = (v: string) => v.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
  /** Blank (after trimWs) -> null, else the trimmed text. */
  const trimmedOrNull = (v: string | null | undefined) => (v == null || trimWs(v) === '' ? null : trimWs(v));
  const nullOr = (v: unknown, ok: (x: unknown) => boolean) => v === undefined || v === null || ok(v);
  /** submit_round's per-line check (0024): 'bad' for any line that fails it. */
  const badItem = (orderId: string, e: unknown) => {
    if (typeof e !== 'object' || e === null || Array.isArray(e)) return true;
    const i = e as Record<string, unknown>;
    return !isStr(i.text) || cpLen(i.text as string) < 1 || cpLen(i.text as string) > 2000
      || !['change', 'question'].includes(i.kind as string)
      || !nullOr(i.tag, (t) => NOTE_TAGS.includes(t as string))
      || !nullOr(i.flagged, (f) => typeof f === 'boolean')
      || !nullOr(i.flag_reason, isStr)
      || !nullOr(i.photo_path, isStr)
      || (!!i.photo_path && !(i.photo_path as string).startsWith(`${orderId}/`));
  };
  const dueList = (pred: (o: OrderRow) => boolean, key: (o: OrderRow) => string): OrderDue[] =>
    orders.filter(pred).sort((a, b) => key(a).localeCompare(key(b))).map((o) => ({ orderId: o.id, number: o.number, plan: o.plan }));
  const handoverDue = (o: OrderRow, hours: number) => o.stage === 'delivered' && !!o.handover_ready_at && !o.handover_sent_at
    && new Date(o.handover_ready_at).getTime() + hours * HOUR <= now().getTime() && !isOpen(o.id)
    && !builds.some((b) => b.order_id === o.id && b.kind === 'deliver' && b.purpose === 'final' && b.status === 'failed'
      && new Date(b.started_at).getTime() > new Date(o.handover_ready_at!).getTime());
  const DAY = 86_400_000;
  const GRACE = 4 * DAY; // 0010
  const deletable = (d: DraftRow) => new Date(d.expires_at).getTime() < now().getTime() - GRACE && !orders.some((o) => o.draft_id === d.id);
  const freshCapture = (orderId: string) => orderEvents.some((e) =>
    e.order_id === orderId && e.kind === 'capture_started' && new Date(e.at ?? 0).getTime() > now().getTime() - 10 * 60_000);
  const due = (d: DraftRow) => !!d.email && !d.reminded_at && new Date(d.expires_at) > now()
    && new Date(d.created_at ?? now().toISOString()).getTime() <= now().getTime() - 5 * DAY;
  return {
    drafts, visits, hits, orders, orderEvents, stripeEvents, settings, objects, ownerAlerts, ownerSettings, briefs, briefObjects, objectTimes, briefObjectTimes, builds, rounds, notesKeys, pairCodes, notes, cleanups, handoverZips, notePhotos, briefDrafts, path2Jobs, mockupObjects, aiSpend,
    hitRate(key, w) {
      const k = `${key}|${w.toISOString()}`;
      const n = (hits.get(k) ?? 0) + 1;
      hits.set(k, n);
      return Promise.resolve(n);
    },
    findDraftByHash: (h) => Promise.resolve(drafts.find((d) => d.resume_hash === h) ?? null),
    insertDraft(row) {
      drafts.push({ id: crypto.randomUUID(), rewrite_rounds: 0, created_at: now().toISOString(), reminded_at: null, ...row });
      return Promise.resolve();
    },
    updateDraft(h, patch) {
      const d = drafts.find((x) => x.resume_hash === h);
      if (d) Object.assign(d, patch);
      return Promise.resolve();
    },
    insertVisit(kind, source) {
      visits.push({ kind, source });
      return Promise.resolve();
    },
    claimUploadSlots(draftId, count) {
      const d = drafts.find((x) => x.id === draftId);
      if (!d || count < 1 || count > 10) return Promise.resolve(null);
      const ex = Array.isArray(d.uploads) ? d.uploads as { path?: string }[] : [];
      if (ex.length + count > 10) return Promise.resolve(null);
      let next = 0;
      for (const u of ex) {
        const m = /\/(\d+)\.jpg$/.exec(u.path ?? '');
        if (m) next = Math.max(next, Number(m[1]) + 1);
      }
      const paths = Array.from({ length: count }, (_, i) => `drafts/${draftId}/${next + i}.jpg`);
      d.uploads = [...ex, ...paths.map((path) => ({ path }))];
      return Promise.resolve(paths);
    },
    claimRewriteRound(hash) {
      const d = drafts.find((x) => x.resume_hash === hash);
      if (!d || d.rewrite_rounds >= 10) return Promise.resolve(null); // SQL claim_rewrite_round (0012)
      return Promise.resolve(++d.rewrite_rounds);
    },
    releaseRewriteRound(hash) {
      const d = drafts.find((x) => x.resume_hash === hash);
      if (d && d.rewrite_rounds > 0) d.rewrite_rounds--;
      return Promise.resolve();
    },
    createSignedUploadUrl: (path) => Promise.resolve(`https://signed.test/${path}`),
    // Mirrors SQL remove_upload (pgTAP tests the real one).
    removeUpload(draftId, path) {
      const d = drafts.find((x) => x.id === draftId);
      if (!d || !Array.isArray(d.uploads) || !path.startsWith(`drafts/${draftId}/`)) return Promise.resolve(false);
      const ex = d.uploads as { path?: string }[];
      const kept = ex.filter((u) => u.path !== path);
      d.uploads = kept;
      return Promise.resolve(kept.length !== ex.length);
    },
    deleteUploadObject(path) {
      objects.delete(path);
      return Promise.resolve();
    },
    getPricing: () => Promise.resolve({
      prices: structuredClone(settings.prices), paidOrdersCount: settings.paid_orders_count, foundingLimit: settings.founding_limit,
    }),
    // Mirrors SQL create_order_from_checkout (pgTAP tests the real one).
    createOrderFromCheckout(o) {
      if (!stripeEvents.has(o.eventId)) stripeEvents.set(o.eventId, { type: 'checkout.session.completed', processed_at: null });
      const existing = orders.find((x) => x.stripe_session_id === o.sessionId);
      if (existing) return Promise.resolve({ orderId: existing.id, created: false, outcome: 'existing' as const });
      const paid = orders.find((x) => x.draft_id === o.draftId);
      const once = (orderId: string | null, kind: string, detail: Record<string, unknown>) => {
        if (!orderEvents.some((e) => e.order_id === orderId && e.kind === kind && e.detail.session === o.sessionId)) ev(orderId, kind, detail);
      };
      if (paid) {
        once(paid.id, 'duplicate_payment', { session: o.sessionId, fee_intent: o.feeIntent, fee_cents: o.fee });
        return Promise.resolve({ orderId: paid.id, created: false, outcome: 'duplicate' as const });
      }
      const d = drafts.find((x) => x.id === o.draftId);
      if (!d) {
        once(null, 'checkout_rejected', { session: o.sessionId, reason: 'draft_missing', draft_id: o.draftId });
        return Promise.resolve({ orderId: null, created: false, outcome: 'rejected' as const });
      }
      const row: OrderRow = {
        stripe_session_id: o.sessionId, draft_id: o.draftId, id: crypto.randomUUID(), number: 1001 + orders.length, token_hash: o.tokenHash, client_email: o.email,
        first_name: o.firstName, plan: o.plan, tier: o.tier, fee_cents: o.fee, total_cents: o.total, hold_cents: o.hold, stage: 'submitted',
        payment_state: 'fee_paid', stripe_customer: o.customer, stripe_payment_method: o.paymentMethod, fee_intent: o.feeIntent,
        hold_intent: null, hold_expires_at: null, source: d.source, summary: d.summary, uploads: d.uploads ?? [], answers: d.answers ?? {},
        created_at: now().toISOString(), phone: d.phone ?? null, sms_consent_at: d.sms_consent_at ?? null,
        sms_consent_version: d.sms_consent_version ?? null, sms_opted_out_at: null, add_preview: o.preview > 0,
      };
      orders.push(row);
      const count = ++settings.paid_orders_count;
      const expected = count <= settings.founding_limit ? 'founding' : 'standard';
      ev(row.id, 'order_created', { payment_state: 'fee_paid', plan: o.plan, tier: o.tier, paid_orders_count: count });
      if (expected !== o.tier) {
        ev(row.id, 'tier_mismatch', { charged_tier: o.tier, count_tier: expected, paid_orders_count: count, founding_limit: settings.founding_limit });
      }
      drafts.splice(drafts.indexOf(d), 1);
      return Promise.resolve({ orderId: row.id, created: true, outcome: 'created' as const });
    },
    getOrder: (id) => Promise.resolve(orders.find((x) => x.id === id) ?? null),
    findOrderByTokenHash: (h) => Promise.resolve(orders.find((x) => x.token_hash === h) ?? null),
    findOrderByHoldIntent: (pi) => Promise.resolve(orders.find((x) => x.hold_intent === pi) ?? null),
    findOrderBySessionId: (sid) => Promise.resolve(orders.find((x) => x.stripe_session_id === sid) ?? null),
    setPaymentState(orderId, from, to, kind, detail, patch = {}) {
      const o = orders.find((x) => x.id === orderId);
      if (!o || !o.payment_state || !from.includes(o.payment_state)) return Promise.resolve(false);
      ev(orderId, kind, { ...detail, from: o.payment_state, to });
      o.payment_state = to;
      if (patch.holdIntent) o.hold_intent = patch.holdIntent;
      if (patch.holdExpiresAt) o.hold_expires_at = patch.holdExpiresAt;
      if (patch.paymentMethod) o.stripe_payment_method = patch.paymentMethod;
      return Promise.resolve(true);
    },
    // Mirror claim_approve / complete_approve / claim_decline (pgTAP tests the real ones, incl. the 5-minute takeover
    // of a stale 'capturing' claim, which the fake does not model: here a 'capturing' order is always in progress).
    // An attempt is the position of the claim's event in orderEvents (the SQL uses the event's id).
    claimApprove(orderId) {
      const none = (outcome: ApproveClaim['outcome']) => Promise.resolve({ outcome, intent: null, attempt: null });
      const o = orders.find((x) => x.id === orderId);
      if (!o) return none('not_found');
      if (o.stage !== 'brief') return none('wrong_stage');
      if (o.payment_state === 'capturing') return none('in_progress');
      if (o.payment_state !== 'held' || !o.hold_intent || (o.hold_expires_at && new Date(o.hold_expires_at) <= now())) {
        return none('hold_not_active');
      }
      o.payment_state = 'capturing';
      ev(orderId, 'capture_started', { from: 'held', to: 'capturing' });
      return Promise.resolve({ outcome: 'claimed' as const, intent: o.hold_intent, attempt: orderEvents.length });
    },
    completeApprove(orderId, detail) {
      const o = orders.find((x) => x.id === orderId);
      if (!o || o.stage !== 'brief' || !['capturing', 'held'].includes(o.payment_state ?? '')) return Promise.resolve(false);
      if (o.payment_state === 'held' && !orderEvents.some((e) => e.order_id === orderId && e.kind === 'capture_started')) {
        return Promise.resolve(false);
      }
      const from = o.payment_state;
      Object.assign(o, { stage: 'approved', payment_state: 'captured', approved_at: now().toISOString() });
      ev(orderId, 'approved', { ...detail, from, to: 'captured' });
      return Promise.resolve(true);
    },
    claimDecline(orderId) {
      const o = orders.find((x) => x.id === orderId);
      if (!o) return Promise.resolve(null);
      if (o.stage === 'declined' && o.payment_state === 'releasing' && o.hold_intent) {
        ev(orderId, 'release_retry', {});
        return Promise.resolve({ newState: 'releasing', intent: o.hold_intent, attempt: orderEvents.length });
      }
      if (o.stage !== 'brief' || ['capturing', 'releasing', 'captured'].includes(o.payment_state ?? '')) return Promise.resolve(null);
      const from = o.payment_state;
      const to = o.hold_intent && ['fee_paid', 'hold_pending', 'held', 'hold_failed'].includes(from ?? '') ? 'releasing'
        : from === 'hold_expired' ? 'hold_expired' : 'released';
      Object.assign(o, { stage: 'declined', payment_state: to });
      if (o.app_slug) queueCleanup(o.app_slug, 'declined'); // R6 (0029)
      ev(orderId, 'order_declined', { from, to });
      return Promise.resolve({ newState: to, intent: to === 'releasing' ? o.hold_intent : null, attempt: orderEvents.length });
    },
    // Mirrors SQL close_for_client (pgTAP tests the real one).
    closeForClient(orderId) {
      const o = orders.find((x) => x.id === orderId);
      if (!o) return Promise.resolve(null);
      if (o.stage === 'declined' && o.payment_state === 'releasing' && o.hold_intent) {
        ev(orderId, 'release_retry', {});
        return Promise.resolve({ newState: 'releasing', intent: o.hold_intent, attempt: orderEvents.length });
      }
      if (o.stage !== 'brief' || ['capturing', 'releasing', 'captured'].includes(o.payment_state ?? '')) {
        return Promise.resolve(null);
      }
      const from = o.payment_state;
      const to = o.hold_intent && ['fee_paid', 'hold_pending', 'held', 'hold_failed'].includes(from ?? '') ? 'releasing'
        : from === 'hold_expired' ? 'hold_expired' : 'released';
      const fromStage = o.stage;
      Object.assign(o, { stage: 'declined', payment_state: to });
      if (o.app_slug) queueCleanup(o.app_slug, 'declined');
      ev(orderId, 'order_closed_by_owner', { from_stage: fromStage, from, to });
      if (from === 'hold_expired' || (from === 'hold_failed' && o.second_chance_used)) ev(orderId, 'brief_only', { via: 'owner', from, to });
      return Promise.resolve({ newState: to, intent: to === 'releasing' ? o.hold_intent : null, attempt: orderEvents.length });
    },
    // Mirror the 0018 second-chance functions (pgTAP tests the real ones).
    openSecondChance(orderId) {
      const o = orders.find((x) => x.id === orderId);
      if (!o || o.stage !== 'brief' || o.payment_state !== 'hold_expired' || o.second_chance_until) return Promise.resolve(null);
      const until = new Date(now().getTime() + 3 * DAY).toISOString();
      o.second_chance_until = until;
      ev(orderId, 'hold_lapsed_notified', { until });
      return Promise.resolve(until);
    },
    startSecondChanceHold(orderId, intent) {
      const o = orders.find((x) => x.id === orderId);
      if (!intent || !o || o.stage !== 'brief' || o.payment_state !== 'hold_expired' || o.second_chance_used
        || !o.second_chance_until || now() >= new Date(o.second_chance_until)) return Promise.resolve(false);
      Object.assign(o, { second_chance_used: true, hold_intent: intent, payment_state: 'hold_failed' });
      ev(orderId, 'second_chance_hold', { intent, from: 'hold_expired', to: 'hold_failed' });
      return Promise.resolve(true);
    },
    closeBriefOnly(orderId) {
      const o = orders.find((x) => x.id === orderId);
      if (!o || o.stage !== 'brief' || !o.second_chance_until || new Date(o.second_chance_until) >= now()
        || !['hold_expired', 'hold_failed'].includes(o.payment_state ?? '')) return Promise.resolve(false);
      const from = o.payment_state;
      const to = from === 'hold_failed' ? 'released' : from;
      Object.assign(o, { stage: 'declined', payment_state: to });
      if (o.app_slug) queueCleanup(o.app_slug, 'declined');
      ev(orderId, 'brief_only', { via: 'hourly', from, to });
      return Promise.resolve(true);
    },
    lapsedSecondChances: () => Promise.resolve(orders
      .filter((o) => o.stage === 'brief' && !!o.second_chance_until && new Date(o.second_chance_until) < now()
        && ['hold_expired', 'hold_failed'].includes(o.payment_state ?? ''))
      .sort((a, b) => a.number - b.number)
      .map((o) => ({ id: o.id, number: o.number, plan: o.plan, holdIntent: o.hold_intent }))),
    createUploadUrl: (path, seconds = 300) => Promise.resolve(`https://signed.test/uploads/${path}?expiresIn=${seconds}`),
    createNotePhotoUrl: (path) => Promise.resolve(`https://signed.test/note-photos/${path}?expiresIn=300`),
    createNotePhotoUploadUrl: (path) => Promise.resolve(`https://proj.supabase.co/storage/v1/object/upload/sign/note-photos/${path}?token=t`),
    createHandoverUploadUrl: (path) => Promise.resolve(`https://proj.supabase.co/storage/v1/object/upload/sign/handovers/${path}?token=t&upsert=true`),
    listOrders: (o) => Promise.resolve(orders.filter((x) => !o.stage || x.stage === o.stage)
      .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? '') || b.number - a.number).slice(0, o.limit)
      .map((x) => structuredClone(x))),
    stageCounts() {
      const out: Record<string, number> = {};
      for (const o of orders) out[o.stage] = (out[o.stage] ?? 0) + 1;
      return Promise.resolve(out);
    },
    listOrderEvents: (orderId) => Promise.resolve(orderEvents.filter((e) => e.order_id === orderId)
      .map((e) => ({ kind: e.kind, at: e.at ?? now().toISOString(), detail: structuredClone(e.detail) }))),
    listOpenAlerts: () => Promise.resolve(ownerAlerts.filter((r) => !r.dismissed_at).map((r) => ({ ...r }))),
    createBriefUrl: (path) => Promise.resolve(`https://signed.test/briefs/${path}?expiresIn=600`),
    uploadBriefPdf(path, pdf) {
      if (briefObjects.has(path)) return Promise.reject(new Error('storage_error')); // no upsert
      briefObjects.set(path, pdf);
      return Promise.resolve();
    },
    deleteBriefObject(path) {
      briefObjects.delete(path);
      briefObjectTimes.delete(path);
      return Promise.resolve();
    },
    listBriefObjects: () => Promise.resolve([...briefObjects.keys()].map((path) => ({ path, created: briefObjectTimes.get(path) ?? now().toISOString() }))),
    briefPathReferenced: (path) => Promise.resolve(briefs.some((b) => b.pdf_path === path) || orders.some((o) => o.brief_path === path)),
    unsentClosedEmails() {
      const ids = new Set(orderEvents.filter((e) => e.kind === 'brief_only' && e.detail.via === 'hourly'
        && now().getTime() - new Date(e.at ?? now()).getTime() <= 3 * DAY).map((e) => e.order_id!));
      return Promise.resolve([...ids].filter((id) => !orderEvents.some((e) => e.order_id === id && e.kind === 'email_brief_only_closed' && !!e.detail.sent_at)));
    },
    // Mirrors SQL send_brief (pgTAP tests the real one, including the row lock).
    sendBrief(b) {
      const o = orders.find((x) => x.id === b.orderId);
      if (!o) return Promise.resolve({ outcome: 'not_found' as const, version: null, changes: null });
      const version = o.brief_version ?? 0;
      const changes = o.brief_changes ?? 0;
      const no = (outcome: BriefOutcome) => Promise.resolve({ outcome, version, changes });
      if (version !== b.expectedVersion) return no('stale');
      if (!['submitted', 'brief'].includes(o.stage)) return no('wrong_stage');
      if (!['held', 'hold_failed', 'hold_expired'].includes(o.payment_state ?? '')) return no('not_paid');
      const counted = version > 0 && changes < 3;
      const extra = version > 0 && !counted;
      if (extra && !b.force) return no('limit');
      const next = { version: version + 1, changes: changes + (counted ? 1 : 0) };
      const draft = briefDrafts.find((d) => d.id === b.draftId && d.order_id === o.id)?.id ?? null;
      briefs.push({
        id: briefs.length + 1, order_id: o.id, version: next.version, markdown: b.markdown, pdf_path: b.pdfPath, counted,
        created_at: now().toISOString(), draft_id: draft, example: false, designed: b.designed === true,
        mockup_shots: b.designed === true ? (b.mockupShots ?? null) : null,
      });
      const fromStage = o.stage;
      Object.assign(o, { stage: 'brief', brief_path: b.pdfPath, brief_version: next.version, brief_changes: next.changes });
      if (version === 0) {
        ev(o.id, 'brief_sent', { version: next.version, from_stage: fromStage, pdf_only: b.markdown === null, draft, auto: b.auto === true });
        return Promise.resolve({ outcome: 'sent' as const, ...next });
      }
      ev(o.id, 'brief_updated', { version: next.version, changes: next.changes, counted, extra, pdf_only: b.markdown === null, draft, auto: b.auto === true });
      return Promise.resolve({ outcome: 'updated' as const, ...next });
    },
    listBriefs: (orderId) => Promise.resolve(briefs.filter((r) => r.order_id === orderId)
      .sort((a, b) => a.version - b.version).map(({ order_id: _, ...r }) => ({
        ...r, draft_id: r.draft_id ?? null, example: r.example ?? false, designed: r.designed ?? false, mockup_shots: r.mockup_shots ?? null,
      }))),
    setOrderUploads(orderId, uploads) {
      const o = orders.find((x) => x.id === orderId);
      if (o) o.uploads = uploads;
      return Promise.resolve();
    },
    // Mirrors claim_order_email without the 10-minute takeover (pgTAP covers it).
    claimOrderEmail(orderId, kind) {
      if (!kind.startsWith('email_')) return Promise.reject(new Error('not_an_email_kind'));
      if (orderEvents.some((e) => e.order_id === orderId && e.kind === kind)) return Promise.resolve(false);
      ev(orderId, kind, {});
      return Promise.resolve(true);
    },
    releaseOrderEmail(orderId, kind) {
      const i = orderEvents.findIndex((e) => e.order_id === orderId && e.kind === kind && !e.detail.sent_at);
      if (i >= 0) orderEvents.splice(i, 1);
      return Promise.resolve();
    },
    markOrderEmailSent(orderId, kind) {
      const e = orderEvents.find((x) => x.order_id === orderId && x.kind === kind);
      if (e) e.detail = { ...e.detail, sent_at: new Date().toISOString() };
      return Promise.resolve();
    },
    orderEmailSent: (orderId, kind) =>
      Promise.resolve(orderEvents.some((e) => e.order_id === orderId && e.kind === kind && !!e.detail.sent_at)),
    addOrderEvent(orderId, kind, detail) {
      ev(orderId, kind, detail);
      return Promise.resolve();
    },
    stripeEventDone: (id) => Promise.resolve(!!stripeEvents.get(id)?.processed_at),
    markStripeEventDone(id, type) {
      stripeEvents.set(id, { type, processed_at: new Date().toISOString() });
      return Promise.resolve();
    },
    moveUpload(from, to) {
      if (objects.has(from)) {
        objects.delete(from);
        objects.add(to);
        return Promise.resolve('moved' as MoveResult);
      }
      return Promise.resolve((objects.has(to) ? 'already' : 'missing') as MoveResult);
    },
    // Daily job: mirrors the 0007 SQL functions (pgTAP tests the real ones).
    dueDraftReminders: () => Promise.resolve(drafts.filter(due).map((d) => d.id)),
    claimDraftReminder(draftId, hash) {
      const d = drafts.find((x) => x.id === draftId);
      if (!d || d.resume_hash !== hash || !due(d)) return Promise.resolve(null);
      d.reminded_at = now().toISOString();
      return Promise.resolve(d.email);
    },
    releaseDraftReminder(draftId) {
      const d = drafts.find((x) => x.id === draftId);
      if (d) d.reminded_at = null;
      return Promise.resolve();
    },
    expiredDrafts: () => Promise.resolve(drafts.filter(deletable).map((d) => d.id)),
    removeDraftObjects(draftId) {
      let n = 0;
      for (const p of [...objects]) if (p.startsWith(`drafts/${draftId}/`)) n += objects.delete(p) ? 1 : 0;
      return Promise.resolve(n);
    },
    listDraftFolders() {
      const newest = new Map<string, string>();
      for (const p of objects) {
        const m = /^drafts\/([^/]+)\//.exec(p);
        if (!m) continue;
        const t = objectTimes.get(p) ?? now().toISOString();
        if (t > (newest.get(m[1]) ?? '')) newest.set(m[1], t);
      }
      return Promise.resolve([...newest].map(([draftId, n]) => ({ draftId, newest: n })));
    },
    draftExists: (draftId) => Promise.resolve(drafts.some((d) => d.id === draftId) || orders.some((o) => o.draft_id === draftId)),
    deleteExpiredDraft(draftId) {
      const i = drafts.findIndex((d) => d.id === draftId && deletable(d));
      if (i >= 0) drafts.splice(i, 1);
      return Promise.resolve(i >= 0);
    },
    flagExpiringHolds() {
      const t = now().getTime();
      const today = now().toISOString().slice(0, 10);
      let n = 0;
      for (const o of orders) {
        const exp = o.hold_expires_at ? new Date(o.hold_expires_at).getTime() : NaN;
        if (o.payment_state !== 'held' || !['submitted', 'brief'].includes(o.stage) || !(exp > t && exp <= t + DAY)) continue;
        if (orderEvents.some((e) => e.order_id === o.id && e.kind === 'hold_expiring' && e.at?.slice(0, 10) === today)) continue;
        ev(o.id, 'hold_expiring', { hold_expires_at: o.hold_expires_at, stage: o.stage });
        n++;
      }
      return Promise.resolve(n);
    },
    purgeRateHits() {
      let n = 0;
      for (const k of [...hits.keys()]) {
        if (new Date(k.slice(k.lastIndexOf('|') + 1)).getTime() < now().getTime() - DAY) n += hits.delete(k) ? 1 : 0;
      }
      return Promise.resolve(n);
    },
    stuckCapturingOrders: () => Promise.resolve(orders.filter((o) => o.payment_state === 'capturing' && !freshCapture(o.id))
      .map((o) => ({ id: o.id, holdIntent: o.hold_intent }))),
    revertStaleCapture(orderId, to, detail) {
      const o = orders.find((x) => x.id === orderId);
      if (!o || o.payment_state !== 'capturing' || freshCapture(orderId)) return Promise.resolve(false);
      o.payment_state = to;
      ev(orderId, 'capture_reconciled', { ...detail, from: 'capturing', to });
      return Promise.resolve(true);
    },
    flagStuckOrders() {
      const t = now().getTime();
      const today = now().toISOString().slice(0, 10);
      const out: StuckOrder[] = [];
      const age = (o: OrderRow) => t - new Date(o.created_at ?? now().toISOString()).getTime();
      const flag = (o: OrderRow, kind: string, reason: StuckOrder['reason']) => {
        if (orderEvents.some((e) => e.order_id === o.id && e.kind === kind && e.at?.slice(0, 10) === today)) return;
        ev(o.id, kind, { payment_state: o.payment_state, created_at: o.created_at });
        out.push({ number: o.number, reason });
      };
      for (const o of orders) {
        if (o.payment_state === 'fee_paid' && age(o) > 3_600_000) flag(o, 'stuck_fee_paid', 'fee_paid');
        const sent = orderEvents.some((e) => e.order_id === o.id && e.kind === 'email_order_received' && !!e.detail.sent_at);
        if (o.client_email && !sent && age(o) > 3_600_000 && age(o) < 7 * DAY) flag(o, 'stuck_order_email', 'order_email');
        if (orderEvents.some((e) => e.order_id === o.id && e.kind === 'hold_orphaned' && e.detail.cancelled === false)) {
          flag(o, 'stuck_hold_orphaned', 'hold_orphaned');
        }
      }
      return Promise.resolve(out.sort((a, b) => a.number - b.number || a.reason.localeCompare(b.reason)));
    },
    addOwnerAlert(a) {
      if (ownerAlerts.some((r) => r.dedupe_key === a.dedupeKey)) return Promise.resolve(null);
      if (a.priority < -1 || a.priority > 2) throw new Error('db_error');
      const id = ++alertSeq;
      ownerAlerts.push({
        id, order_id: a.orderId, kind: a.kind, dedupe_key: a.dedupeKey, priority: a.priority, title: a.title,
        created_at: now().toISOString(), sent_at: null, send_attempts: 0, dismissed_at: null,
      });
      if (a.orderId) ev(a.orderId, 'owner_alert_added', { alert: id, kind: a.kind });
      return Promise.resolve(id);
    },
    markAlertSent(id) {
      const r = ownerAlerts.find((x) => x.id === id);
      if (r && !r.sent_at) {
        r.sent_at = now().toISOString();
        if (r.order_id) ev(r.order_id, 'owner_alert_sent', { alert: id });
      }
      return Promise.resolve();
    },
    noteAlertAttempt(id) {
      const r = ownerAlerts.find((x) => x.id === id);
      if (r) {
        r.send_attempts++;
        if (r.order_id) ev(r.order_id, 'owner_alert_attempt', { alert: id, attempts: r.send_attempts });
      }
      return Promise.resolve();
    },
    unsentAlerts: () => Promise.resolve(ownerAlerts.filter((r) => !r.sent_at && r.send_attempts < 5
      && new Date(r.created_at).getTime() > now().getTime() - 2 * DAY).map((r) => ({ ...r }))),
    dismissAlerts(orderId, kinds) {
      const hit = ownerAlerts.filter((r) => r.order_id === orderId && kinds.includes(r.kind) && !r.dismissed_at);
      for (const r of hit) r.dismissed_at = now().toISOString();
      if (hit.length) ev(orderId, 'owner_alerts_dismissed', { count: hit.length, kinds });
      return Promise.resolve(hit.length);
    },
    dismissAlert(id) {
      const r = ownerAlerts.find((x) => x.id === id);
      if (!r || r.dismissed_at) return Promise.resolve(false);
      r.dismissed_at = now().toISOString();
      if (r.order_id) ev(r.order_id, 'owner_alerts_dismissed', { count: 1, alert: id });
      return Promise.resolve(true);
    },
    dismissAlertByKey(dedupeKey) {
      const r = ownerAlerts.find((x) => x.dedupe_key === dedupeKey && !x.dismissed_at);
      if (!r) return Promise.resolve(false);
      r.dismissed_at = now().toISOString();
      if (r.order_id) ev(r.order_id, 'owner_alerts_dismissed', { count: 1, alert: r.id });
      return Promise.resolve(true);
    },
    briefsDueSoon(hours) {
      const t = now().getTime();
      return Promise.resolve(orders
        .filter((o) => o.stage === 'submitted' && !!o.payment_state
          && new Date(o.created_at ?? now().toISOString()).getTime() + ownerSettings.briefHours * 3_600_000 < t + hours * 3_600_000)
        .sort((a, b) => a.number - b.number).map((o) => ({ id: o.id, number: o.number, plan: o.plan })));
    },
    holdsEndingSoon() {
      const t = now().getTime();
      return Promise.resolve(orders
        .filter((o) => {
          const exp = o.hold_expires_at ? new Date(o.hold_expires_at).getTime() : NaN;
          return o.payment_state === 'held' && ['submitted', 'brief'].includes(o.stage) && exp > t && exp <= t + DAY;
        })
        .sort((a, b) => a.number - b.number)
        .map((o) => ({
          id: o.id, number: o.number, plan: o.plan, holdExpiresAt: o.hold_expires_at as string, final: o.stage === 'brief' && (o.brief_changes ?? 0) >= 3,
        })));
    },
    alertableEvents() {
      const since = now().getTime() - 2 * DAY;
      const daily = ['stuck_fee_paid', 'stuck_order_email', 'stuck_hold_orphaned'];
      const kinds = [...daily, 'checkout_rejected', 'duplicate_payment', 'release_failed', 'release_failed_captured', 'capture_unexpected', 'hold_needs_owner'];
      // alerts raised from a daily stuck event (dedupe event:<id>, the id being the event's position + 1)
      const dailyAlerts = ownerAlerts.flatMap((a) => {
        const m = /^event:(\d+)$/.exec(a.dedupe_key);
        const e = m ? orderEvents[Number(m[1]) - 1] : undefined;
        return e && daily.includes(e.kind) ? [{ a, eventId: Number(m![1]), orderId: e.order_id, kind: e.kind }] : [];
      });
      return Promise.resolve(orderEvents.flatMap((e, i) => {
        if (!kinds.includes(e.kind) || new Date(e.at ?? 0).getTime() < since) return [];
        const id = i + 1;
        let repeatOf: number | null = null;
        if (daily.includes(e.kind)) {
          const same = dailyAlerts.filter((d) => d.orderId === e.order_id && d.kind === e.kind);
          if (same.some((d) => d.a.dismissed_at)) return []; // the owner tapped Done for this order and reason
          const at = new Date(e.at ?? 0).getTime();
          if (orderEvents.some((n) => n.order_id === e.order_id && n.kind === e.kind && new Date(n.at ?? 0).getTime() > at)) return []; // a newer one stands for it
          if (orderEvents.some((r) => r.order_id === e.order_id && r.kind === 'owner_alert_repeated' && r.detail.event === id)) return [];
          if (!same.some((d) => d.eventId === id)) repeatOf = same.filter((d) => !d.a.dismissed_at).reduce<number | null>((m, d) => Math.max(m ?? 0, d.a.id), null);
        }
        const o = e.order_id ? orders.find((x) => x.id === e.order_id) : undefined;
        return [{ eventId: id, orderId: e.order_id, number: o?.number ?? null, plan: o?.plan ?? null, kind: e.kind, repeatOf }];
      }));
    },
    repeatOwnerAlert(alertId, eventId) {
      const r = ownerAlerts.find((x) => x.id === alertId);
      if (!r || r.dismissed_at) return Promise.resolve(null);
      if (orderEvents.some((e) => e.order_id === r.order_id && e.kind === 'owner_alert_repeated' && e.detail.event === eventId)) return Promise.resolve(null);
      orderEvents.push({ order_id: r.order_id, kind: 'owner_alert_repeated', detail: { alert: alertId, event: eventId }, at: now().toISOString() });
      r.sent_at = null;
      r.send_attempts = 0;
      return Promise.resolve({ ...r });
    },
    markSmsOptedOut(orderId) {
      const o = orders.find((x) => x.id === orderId);
      if (!o || o.sms_opted_out_at) return Promise.resolve(false);
      o.sms_opted_out_at = now().toISOString();
      ev(orderId, 'sms_opt_out_recorded', {});
      return Promise.resolve(true);
    },
    // handoverAutoHours and handoverExtra live in `settings` (as in SQL), where the hourly fakes read them
    getOwnerSettings: () => Promise.resolve({
      ...structuredClone(ownerSettings), handoverAutoHours: settings.handover_auto_hours, handoverExtra: settings.handover_extra,
    }),
    updateOwnerSettings(p) {
      for (const [k, v] of Object.entries(p)) {
        if (v === undefined) continue;
        if (k === 'handoverAutoHours') settings.handover_auto_hours = v as number;
        else if (k === 'handoverExtra') settings.handover_extra = v as string;
        else (ownerSettings as unknown as Record<string, unknown>)[k] = structuredClone(v);
      }
      return Promise.resolve();
    },
    addAiSpend(r) {
      if (!['robot', 'draft', 'tidy', 'other'].includes(r.source) || !Number.isFinite(r.costUsd) || r.costUsd < 0 || r.costUsd > 100
        || (r.ref !== null && (r.ref.length < 1 || r.ref.length > 80)) || (r.model !== null && (r.model.length < 1 || r.model.length > 80))) {
        return Promise.reject(new Error('db_error')); // the table's checks
      }
      if (r.source === 'robot' && aiSpend.some((x) => x.source === 'robot' && x.ref === r.ref)) return Promise.resolve(false); // one per build
      aiSpend.push({ ...r, costUsd: Math.round(r.costUsd * 10_000) / 10_000, at: now().toISOString() }); // numeric(10,4)
      return Promise.resolve(true);
    },
    aiSpendMonth() {
      const t = now();
      const start = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1);
      const sum = aiSpend.filter((r) => new Date(r.at).getTime() >= start).reduce((a, r) => a + r.costUsd, 0);
      return Promise.resolve(Math.round(sum * 10_000) / 10_000);
    },
    startBuild(orderId, kind, by, note, draftId) {
      const o = orders.find((x) => x.id === orderId);
      const no = (outcome: StartOutcome) => Promise.resolve({ outcome, buildId: null });
      if (!o) return no('not_found');
      if (isOpen(orderId)) return no('busy');
      if (o.payment_state === 'refunding') return no('busy'); // Cancel and refund in flight (0023)
      let roundIds: number[] = [];
      let purpose: DeliverPurpose | null = null;
      const head = kind === 'build' && o.stage === 'full_build';
      if (head) {
        // the robot on the full version (0043, 0048): the job in progress, or for the owner also from the halfway check on;
        // a plan; one by auto, three in all up to the halfway check, six in all from then on (the owner's: failed ones not counted, 0050)
        const job = path2Jobs.find((j) => j.order_id === orderId)?.state ?? '';
        if (job !== 'in_progress' && (by === 'auto' || !['awaiting_second', 'finishing'].includes(job))) return no('wrong_stage');
        if ((o.build_plan ?? '').trim() === '') return no('no_plan');
        if (builds.filter((b) => b.order_id === orderId && isHeadStart(b) && (by === 'auto' || b.status !== 'failed')).length >= (by === 'auto' ? 1 : job === 'in_progress' ? 3 : 6)) return no('limit');
      } else if (kind === 'build') {
        if (!['approved', 'testing'].includes(o.stage)) return no('wrong_stage');
        if ((o.build_plan ?? '').trim() === '') return no('no_plan');
      } else if (kind === 'sketch') {
        if (!['submitted', 'brief'].includes(o.stage)) return no('wrong_stage');
        if (!o.add_preview) return no('no_preview');
        if ((o.build_plan ?? '').trim() === '') return no('no_plan');
        if (builds.filter((b) => b.order_id === orderId && b.kind === 'sketch').length >= 3) return no('limit');
      } else if (kind === 'mockup') {
        if (o.stage !== 'submitted') return no('wrong_stage');
        if (o.plan !== 'basic') return no('wrong_plan'); // mockups only for the $39 start (page 6 offers the $39 version)
        const newest = briefDrafts.filter((d) => d.order_id === orderId).sort((a, b) => b.n - a.n)[0];
        if (draftId === undefined || !newest || newest.id !== draftId || newest.status !== 'ready' || newest.deck === null) return no('no_draft');
        if (builds.filter((b) => b.order_id === orderId && b.kind === 'mockup').length >= 8) return no('limit');
      } else if (kind === 'round') {
        if (o.stage !== 'delivered' || o.handover_ready_at) return no('wrong_stage');
        roundIds = roundsOf(orderId).filter((r) => r.status === 'queued' || r.status === 'testing').map((r) => r.id);
        if (roundIds.length === 0) return no('no_rounds');
      } else if (kind === 'deliver') {
        if (o.stage === 'testing') purpose = 'first';
        else if (o.stage === 'delivered') {
          roundIds = roundsOf(orderId).filter((r) => r.status === 'testing').map((r) => r.id);
          if (roundIds.length > 0) purpose = 'rounds';
          else if (o.handover_ready_at && !o.handover_sent_at) purpose = 'final';
          else return no('nothing_to_deliver');
        } else return no('wrong_stage');
      } else if (kind === 'handover') {
        if (o.stage !== 'delivered' || o.handover_ready_at) return no('wrong_stage');
        if (hasOpenRound(orderId)) return no('rounds_open');
      } else return no('wrong_stage');
      const row: BuildRow = {
        id: builds.length + 1, order_id: orderId, kind, from_stage: o.stage, started_by: by, status: 'starting', run_id: null, note,
        preview_url: null, commit_sha: null, summary: null, started_at: now().toISOString(), finished_at: null, round_ids: roundIds, purpose,
        draft_id: kind === 'mockup' ? draftId! : null,
      };
      builds.push(row);
      if (head) {
        o.app_slug ??= newSlug();
      } else if (kind === 'build') {
        o.stage = 'building';
        o.app_slug ??= newSlug();
      } else if (kind === 'sketch') {
        o.app_slug ??= newSlug();
      } else if (kind === 'mockup') {
        o.app_slug ??= newSlug();
        Object.assign(briefDrafts.find((d) => d.id === draftId)!, {
          mockup_status: 'running', mockup_build_id: row.id, mockup_pdf_path: null, mockup_shots: null, mockup_theme: null,
        });
      } else if (kind === 'round') {
        setRounds(roundIds, 'queued', 'building');
        setRounds(roundIds, 'testing', 'building');
        planClock(o);
      } else if (kind === 'handover') {
        o.closing_at ??= now().toISOString();
      }
      ev(orderId, 'build_started', {
        build: row.id, kind, by, purpose, rounds: roundIds, ...(kind === 'mockup' ? { draft: draftId } : {}), ...(head ? { head_start: true } : {}),
      });
      return Promise.resolve({ outcome: 'started', buildId: row.id });
    },
    buildRunStarted(buildId, runId) {
      const b = builds.find((x) => x.id === buildId);
      if (!b || b.status !== 'starting') return Promise.resolve(false);
      b.status = 'running';
      b.run_id = runId;
      return Promise.resolve(true);
    },
    finishBuild: (buildId, r) => Promise.resolve(finish(buildId, r)),
    setFullReport(buildId, report) {
      const b = builds.find((x) => x.id === buildId);
      if (b) b.full_report = report;
      return Promise.resolve();
    },
    setQuality(buildId, quality) {
      const b = builds.find((x) => x.id === buildId);
      if (b) b.quality = quality;
      return Promise.resolve();
    },
    setPhoneCheck(buildId, ticks) {
      const b = builds.find((x) => x.id === buildId);
      if (b) b.phone_check = ticks;
      return Promise.resolve();
    },
    mockupDue() {
      const out: { orderId: string; number: number; draftId: number; dueAt: string; finished: string }[] = [];
      for (const o of orders) {
        const d = briefDrafts.filter((x) => x.order_id === o.id).sort((a, b) => b.n - a.n)[0];
        if (o.stage !== 'submitted' || o.plan !== 'basic' || !['held', 'hold_failed', 'hold_expired'].includes(o.payment_state ?? '')) continue;
        if (!d || d.status !== 'ready' || d.deck === null || d.mockup_status !== 'none' || isOpen(o.id)) continue;
        if (builds.filter((b) => b.order_id === o.id && b.kind === 'mockup').length >= 8) continue;
        const finished = d.finished_at ?? '';
        const dueAt = new Date(new Date(finished || 0).getTime() + ownerSettings.briefAutoHours * HOUR).toISOString();
        out.push({ orderId: o.id, number: o.number, draftId: d.id, dueAt, finished });
      }
      return Promise.resolve(out.sort((a, b) => a.finished.localeCompare(b.finished) || a.number - b.number)
        .map(({ orderId, number, draftId, dueAt }) => ({ orderId, number, draftId, dueAt })));
    },
    createMockupUploadUrl: (path) => Promise.resolve(`https://proj.supabase.co/storage/v1/object/upload/sign/brief-mockups/${path}?token=t&upsert=true`),
    mockupObjectExists: (path) => Promise.resolve(mockupObjects.has(path)),
    downloadMockup(path) {
      const v = mockupObjects.get(path);
      return v ? Promise.resolve(new Uint8Array(v)) : Promise.reject(new Error('storage_error'));
    },
    signMockupUrl: (path) => Promise.resolve(`https://signed.test/brief-mockups/${path}?expiresIn=600`),
    stopBuild(orderId) {
      const b = builds.find((x) => x.order_id === orderId && (x.status === 'starting' || x.status === 'running'));
      if (!b) return Promise.resolve({ outcome: 'none', runId: null });
      b.status = 'stopped';
      b.finished_at = now().toISOString();
      const o = orders.find((x) => x.id === orderId);
      if (o && b.kind === 'build' && o.stage === 'building') o.stage = b.from_stage;
      if (o && b.kind === 'round') {
        setRounds(b.round_ids, 'building', 'queued');
        planClock(o);
      }
      const d = mockupDraft(b);
      if (d) d.mockup_status = 'failed';
      ev(orderId, 'build_stopped', { build: b.id, kind: b.kind });
      return Promise.resolve({ outcome: 'stopped', runId: b.run_id });
    },
    getBuild: (id) => Promise.resolve(builds.find((x) => x.id === id) ?? null),
    latestBuild: (orderId) => Promise.resolve(builds.filter((x) => x.order_id === orderId).at(-1) ?? null),
    listBuilds: (orderId) => Promise.resolve(builds.filter((x) => x.order_id === orderId).sort((a, b) => a.id - b.id)),
    hadOkBuild: (orderId, before) => Promise.resolve(builds.some((x) => x.order_id === orderId && x.status === 'ok' && x.kind !== 'sketch' && x.kind !== 'mockup' && x.id < before)),
    failStaleBuilds(hours) {
      const out: { orderId: string; buildId: number; number: number; plan: string | null }[] = [];
      for (const b of [...builds]) {
        if (b.status !== 'starting' && b.status !== 'running') continue;
        if (new Date(b.started_at).getTime() >= now().getTime() - hours * 3_600_000) continue;
        if (finish(b.id, { ok: false, previewUrl: null, commit: null, summary: 'no_report' }) !== 'reverted') continue;
        const o = orders.find((x) => x.id === b.order_id)!;
        out.push({ orderId: o.id, buildId: b.id, number: o.number, plan: o.plan });
      }
      return Promise.resolve(out);
    },
    autoBuildCandidates() {
      const h = settings.auto_build_hours;
      if (h === null) return Promise.resolve([]);
      return Promise.resolve(orders
        .filter((o) => o.stage === 'approved' && o.approved_at && new Date(o.approved_at).getTime() + h * 3_600_000 <= now().getTime()
          && !builds.some((b) => b.order_id === o.id && b.kind !== 'sketch' && b.kind !== 'mockup'))
        .sort((a, b) => (a.approved_at ?? '').localeCompare(b.approved_at ?? ''))
        .map((o) => ({ orderId: o.id, number: o.number, plan: o.plan, hasPlan: (o.build_plan ?? '').trim() !== '' })));
    },
    getAutoBuildHours: () => Promise.resolve(settings.auto_build_hours),
    autoRoundCandidates() {
      const h = settings.auto_build_hours;
      if (h === null) return Promise.resolve([]);
      const oldestQueued = (o: OrderRow) => roundsOf(o.id).filter((r) => r.status === 'queued').map((r) => r.sent_at).sort()[0] ?? null;
      return Promise.resolve(dueList((o) => {
        const queued = roundsOf(o.id).filter((r) => r.status === 'queued');
        const oldest = oldestQueued(o);
        return o.stage === 'delivered' && !o.handover_ready_at && oldest !== null
          && new Date(oldest).getTime() + h * HOUR <= now().getTime()
          && !roundsOf(o.id).some((r) => r.status === 'testing') && !isOpen(o.id)
          && !notes.some((n) => queued.some((r) => r.id === n.round_id) && n.flagged && n.ruling === null)
          && !builds.some((b) => b.order_id === o.id && b.kind === 'round' && (b.status === 'failed' || b.status === 'stopped')
            && b.round_ids.some((id) => queued.some((r) => r.id === id)));
      }, (o) => oldestQueued(o) ?? ''));
    },
    missedPromises() {
      const t = now().getTime();
      const out: (MissedPromise & { due: string })[] = [];
      for (const o of orders) {
        const due = o.build_due_at ?? (o.approved_at ? new Date(new Date(o.approved_at).getTime() + 48 * HOUR).toISOString() : null);
        if (['approved', 'building', 'testing'].includes(o.stage) && !o.delivered_at && due && new Date(due).getTime() <= t
          && !['refunding', 'refunded'].includes(o.payment_state ?? '')) {
          out.push({ orderId: o.id, number: o.number, plan: o.plan, roundId: null, roundNumber: null, due });
        }
        if (o.stage !== 'delivered') continue;
        for (const r of roundsOf(o.id)) {
          if (OPEN_ROUND.includes(r.status) && r.due_at && new Date(r.due_at).getTime() <= t) {
            out.push({ orderId: o.id, number: o.number, plan: o.plan, roundId: r.id, roundNumber: r.number, due: r.due_at });
          }
        }
      }
      return Promise.resolve(out.sort((a, b) => a.due.localeCompare(b.due) || (a.roundId ?? -1) - (b.roundId ?? -1))
        .map(({ due: _d, ...m }) => m));
    },
    cleanupsGivenUp() {
      const hourAgo = now().getTime() - HOUR;
      return Promise.resolve(cleanups
        .filter((c) => c.attempts >= 5
          && (c.status === 'failed' || (c.status === 'running' && !!c.tried_at && new Date(c.tried_at).getTime() < hourAgo))
          && !ownerAlerts.some((a) => a.dedupe_key === `cleanup_failed:${c.id}:${epochOf(c)}`))
        .sort((a, b) => a.id - b.id)
        .map((c) => ({ id: c.id, slug: c.slug, reason: c.reason, attempts: c.attempts, createdEpoch: epochOf(c) })));
    },
    hostingEndingDue() {
      const t = now().getTime();
      return Promise.resolve(orders
        .filter((o) => o.stage === 'complete' && !!o.hosted_until && new Date(o.hosted_until).getTime() > t
          && new Date(o.hosted_until).getTime() <= t + 7 * DAY && !!o.client_email
          && !orderEvents.some((e) => e.order_id === o.id && e.kind === 'email_hosting_ending' && e.detail.sent_at))
        .sort((a, b) => a.hosted_until!.localeCompare(b.hosted_until!))
        .map((o) => ({ orderId: o.id, hostedUntil: o.hosted_until! })));
    },
    hostingExpiredDue() {
      return Promise.resolve(orders
        .filter((o) => o.stage === 'complete' && !!o.hosted_until && new Date(o.hosted_until).getTime() <= now().getTime()
          && !orderEvents.some((e) => e.order_id === o.id && e.kind === 'hosting_expired'))
        .sort((a, b) => a.hosted_until!.localeCompare(b.hosted_until!))
        .map((o) => ({ orderId: o.id, slug: o.app_slug ?? null })));
    },
    expireHosting(orderId) {
      const o = orders.find((x) => x.id === orderId);
      if (!o || !o.hosted_until || new Date(o.hosted_until).getTime() > now().getTime()) return Promise.resolve(false);
      if (orderEvents.some((e) => e.order_id === orderId && e.kind === 'hosting_expired')) return Promise.resolve(false);
      if (o.app_slug) queueCleanup(o.app_slug, 'expired');
      const zip = !!o.handover_zip_path;
      o.handover_zip_path = null;
      ev(orderId, 'hosting_expired', { slug: o.app_slug ?? null, zip });
      return Promise.resolve(true);
    },
    // Mirror the 0045 functions (pgTAP tests the real ones).
    clientDataDue: () => Promise.resolve(orders
      .map((o) => ({ id: o.id, due: clientDataDeleteAt(o) }))
      .filter((x) => x.due !== null && x.due <= now().getTime() && !clientDataDone(x.id) && !isOpen(x.id))
      .sort((a, b) => a.due! - b.due! || a.id.localeCompare(b.id))
      .map((x) => x.id)),
    deleteClientData(orderId) {
      const o = orders.find((x) => x.id === orderId);
      const due = o ? clientDataDeleteAt(o) : null;
      if (!o || due === null || due > now().getTime() || clientDataDone(orderId) || isOpen(orderId)) return Promise.resolve(false);
      ev(orderId, 'client_data_deleted', wipeClient(o));
      return Promise.resolve(true);
    },
    // The Plan tab (0047); save_plan's tick rules mirror the SQL (pgTAP tests the real one).
    getPlan: () => Promise.resolve(structuredClone({ ...planAll, notes: [...planAll.notes].sort((a, b) => b.created_at.localeCompare(a.created_at)) })),
    savePlan(doc) {
      const states = (d: Record<string, unknown> | null) => new Map(((d?.windows ?? []) as { items: { id: string; state: string }[] }[])
        .flatMap((w) => w.items.map((i) => [i.id, i.state] as const)));
      const was = states(planAll.doc), is = states(doc);
      planAll.ticks = planAll.ticks.filter((t) => is.has(t.item) && is.get(t.item) !== t.state && (was.get(t.item) ?? is.get(t.item)) === is.get(t.item));
      Object.assign(planAll, { doc: structuredClone(doc), updatedAt: now().toISOString() });
      return Promise.resolve();
    },
    setPlanTick(item, state) {
      planAll.ticks = [...planAll.ticks.filter((t) => t.item !== item), { item, state, at: now().toISOString() }];
      return Promise.resolve();
    },
    savePlanNote(n) {
      const old = planAll.notes.find((x) => x.id === n.id), at = now().toISOString();
      planAll.notes = [...planAll.notes.filter((x) => x.id !== n.id), { ...n, sent_at: null, created_at: old?.created_at ?? at, updated_at: at }];
      return Promise.resolve();
    },
    markPlanNoteSent(id) {
      const n = planAll.notes.find((x) => x.id === id);
      if (n) n.sent_at = now().toISOString();
      return Promise.resolve(!!n);
    },
    deletePlanNote(id) { planAll.notes = planAll.notes.filter((x) => x.id !== id); return Promise.resolve(); },
    savePlanDate(d) { planAll.dates = [...planAll.dates.filter((x) => x.id !== d.id), d]; return Promise.resolve(); },
    deletePlanDate(id) { planAll.dates = planAll.dates.filter((x) => x.id !== id); return Promise.resolve(); },
    // Mirror the 0046 functions (pgTAP tests the real ones).
    searchClients(q) {
      const t = q.trim().toLowerCase();
      if (t.length < 2) return Promise.resolve([]);
      const n = /^#?\d{1,9}$/.test(t) ? Number(t.replace('#', '')) : null;
      const has = (v: string | null | undefined) => !!v && v.toLowerCase().includes(t);
      const hits = orders.filter((o) => o.number === n || has(o.client_email) || has(o.first_name));
      const mails = new Set([...hits.map((o) => o.client_email), ...drafts.filter((d) => has(d.email)).map((d) => d.email)]
        .filter((m) => !!m).map((m) => m!.toLowerCase()));
      const mine = (m: string | null) => !!m && mails.has(m.toLowerCase());
      const rows: ClientHit[] = [
        ...orders.filter((o) => hits.includes(o) || mine(o.client_email)).map((o) => ({
          kind: 'order' as const, id: o.id, number: o.number, first_name: o.first_name, email: o.client_email, phone: o.phone ?? null,
          stage: o.stage, payment_state: o.payment_state, created_at: o.created_at ?? '', erased: erased(o.id),
        })),
        ...drafts.filter((d) => mine(d.email)).map((d) => ({
          kind: 'draft' as const, id: d.id, number: null, first_name: null, email: d.email, phone: d.phone ?? null, stage: null,
          payment_state: null, created_at: d.created_at ?? '', erased: false,
        })),
      ];
      return Promise.resolve(rows.sort((a, b) => b.created_at.localeCompare(a.created_at)));
    },
    correctClient(orderId, c) {
      const o = orders.find((x) => x.id === orderId);
      if (!o || erased(orderId) || !c.firstName.trim() || !c.email.trim()) return Promise.resolve(false);
      const fields = [o.first_name !== c.firstName && 'name', o.client_email !== c.email && 'email', (o.phone ?? null) !== c.phone && 'phone']
        .filter((f) => !!f);
      if (fields.length === 0) return Promise.resolve(true);
      if (fields.includes('phone')) Object.assign(o, { sms_consent_at: null, sms_consent_version: null });
      Object.assign(o, { first_name: c.firstName, client_email: c.email, phone: c.phone });
      ev(orderId, 'client_corrected', { fields });
      return Promise.resolve(true);
    },
    eraseClient(orderId) {
      const o = orders.find((x) => x.id === orderId);
      if (!o) return Promise.resolve('not_found');
      if (!['complete', 'declined'].includes(o.stage) || ['capturing', 'releasing', 'refunding'].includes(o.payment_state ?? '')) return Promise.resolve('open');
      if (isOpen(orderId)) return Promise.resolve('busy');
      const counts = wipeClient(o);
      Object.assign(o, { first_name: null, client_email: null, phone: null, sms_consent_at: null, sms_consent_version: null });
      if (!clientDataDone(orderId)) ev(orderId, 'client_data_deleted', { ...counts, by: 'request' });
      ev(orderId, 'client_erased', {});
      return Promise.resolve('erased');
    },
    draftById: (id) => Promise.resolve(drafts.find((d) => d.id === id) ?? null),
    deleteDraft(id) {
      const i = drafts.findIndex((d) => d.id === id);
      if (i < 0 || orders.some((o) => o.draft_id === id)) return Promise.resolve(false);
      drafts.splice(i, 1);
      return Promise.resolve(true);
    },
    removeHandoverZips(slug) {
      const gone = [...handoverZips].filter((p) => p.startsWith(`${slug}/`));
      for (const p of gone) handoverZips.delete(p);
      return Promise.resolve(gone.length);
    },
    setBuildPlan(orderId, text) {
      const o = orders.find((x) => x.id === orderId);
      if (!o || !['submitted', 'brief', 'approved', 'testing'].includes(o.stage)) return Promise.resolve(false);
      const v = (text ?? '').trim() === '' ? null : text;
      o.build_plan = v;
      ev(orderId, 'build_plan_saved', { length: v?.length ?? 0 });
      return Promise.resolve(true);
    },
    closeJob(orderId, by) {
      const o = orders.find((x) => x.id === orderId);
      if (!o || o.stage !== 'delivered') return Promise.resolve('wrong_stage');
      if (o.closing_at) return Promise.resolve('already');
      o.closing_at = now().toISOString();
      ev(orderId, 'job_closing', { by });
      return Promise.resolve('closing');
    },
    handoverCandidates: () => Promise.resolve(dueList((o) => o.stage === 'delivered'
      && (!!o.closing_at || (!!o.plan_ends_at && new Date(o.plan_ends_at) <= now() && !o.paused_at))
      && !o.handover_ready_at && !isOpen(o.id) && !hasOpenRound(o.id)
      && !builds.some((b) => b.order_id === o.id && b.kind === 'handover' && (b.status === 'failed' || b.status === 'stopped')),
    (o) => o.closing_at ?? o.plan_ends_at ?? '')),
    handoverSendDue: () => Promise.resolve(dueList((o) => handoverDue(o, settings.handover_auto_hours), (o) => o.handover_ready_at ?? '')),
    handoverRemindDue: () => Promise.resolve(dueList((o) => handoverDue(o, settings.handover_auto_hours - 1), (o) => o.handover_ready_at ?? '')),
    listRounds: (orderId) => Promise.resolve(roundsOf(orderId)),
    saveLastCheck(keyHash, items) {
      if (!Array.isArray(items) || items.length > 25) return Promise.reject(new Error('db_error')); // 22023 bad_check_items
      const k = activeKey(keyHash);
      if (k) k.last_check = structuredClone(items);
      return Promise.resolve(!!k);
    },
    lastCheck: (keyHash) => Promise.resolve(structuredClone(activeKey(keyHash)?.last_check ?? null)),
    pairCodeSlug(codeHash) {
      const c = pairCodes.find((x) => x.code_hash === codeHash);
      return Promise.resolve((c && orders.find((x) => x.id === c.order_id)?.app_slug) ?? null);
    },
    mintPairCode(orderId, codeHash) {
      const o = orders.find((x) => x.id === orderId);
      if (!o || o.stage !== 'delivered' || o.closing_at || o.handover_ready_at) return Promise.resolve('wrong_stage');
      const t = now();
      const old = pairCodes.find((c) => c.code_hash === codeHash);
      if (old && !old.used_at && new Date(old.expires_at) > t) return Promise.reject(new Error('db_error')); // live hash collision
      const row: PairCodeRow = { code_hash: codeHash, order_id: orderId, expires_at: new Date(t.getTime() + 10 * 60_000).toISOString(), used_at: null };
      if (old) Object.assign(old, row);
      else pairCodes.push(row);
      return Promise.resolve('ok');
    },
    redeemPairCode(codeHash, keyHash) {
      const no = (outcome: RedeemOutcome) => Promise.resolve({ outcome, orderId: null });
      const c = pairCodes.find((x) => x.code_hash === codeHash);
      if (!c) return no('bad_code');
      if (c.used_at) return no('used');
      const o = orders.find((x) => x.id === c.order_id);
      if (new Date(c.expires_at) <= now() || !o || o.stage !== 'delivered' || o.closing_at || o.handover_ready_at) return no('expired');
      const t = now().toISOString();
      c.used_at = t;
      const active = notesKeys.filter((k) => k.order_id === c.order_id && !k.revoked_at)
        .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);
      const drop = active.slice(0, Math.max(active.length - 2, 0));
      for (const k of drop) k.revoked_at = t;
      notesKeys.push({ id: notesKeys.length + 1, order_id: c.order_id, key_hash: keyHash, created_at: t, last_used_at: null, revoked_at: null, last_check: null });
      ev(c.order_id, 'notes_key_paired', { revoked: drop.length });
      return Promise.resolve({ outcome: 'ok', orderId: c.order_id });
    },
    keyOrder(keyHash) {
      const k = activeKey(keyHash);
      const o = k && orders.find((x) => x.id === k.order_id);
      if (!k || !o) return Promise.resolve(null);
      k.last_used_at = now().toISOString();
      return Promise.resolve({
        orderId: o.id, slug: o.app_slug ?? null, plan: o.plan, stage: o.stage, closingAt: o.closing_at ?? null,
        planEndsAt: o.plan_ends_at ?? null, pausedAt: o.paused_at ?? null, roundsLeft: roundsLeftOf(o.id),
      });
    },
    roundsLeft: (orderId) => Promise.resolve(roundsLeftOf(orderId)),
    submitRound(keyHash, items, raw) {
      const no = (outcome: SubmitOutcome) => Promise.resolve({ outcome, roundId: null, number: null });
      const k = activeKey(keyHash);
      const o = k && orders.find((x) => x.id === k.order_id);
      if (!k || !o) return no('bad');
      const left = roundsLeftOf(o.id);
      if (!left.open) return no(left.reason === 'none_left' ? 'none_left' : 'closed');
      const list = items as unknown;
      if (!Array.isArray(list) || list.length === 0 || (raw != null && cpLen(raw) > 24000)) return no('bad');
      const photoOf = (e: unknown) => (e as Record<string, unknown> | null)?.photo_path;
      const photos = list.filter((e) => isStr(photoOf(e)) && photoOf(e) !== '').length;
      if (list.length > 25 || photos > 5) return no('too_many');
      if (list.some((e) => badItem(o.id, e))) return no('bad');
      const t = now();
      const round: RoundRow = {
        id: rounds.reduce((m, r) => Math.max(m, r.id), 0) + 1, order_id: o.id, number: roundsOf(o.id).reduce((m, r) => Math.max(m, r.number), 0) + 1,
        status: 'queued', sent_at: t.toISOString(), due_at: new Date(t.getTime() + 24 * HOUR).toISOString(), delivered_at: null, counted: true,
        raw_words: trimWs(raw ?? '') === '' ? null : raw,
      };
      rounds.push(round);
      (list as NoteItem[]).forEach((i, n) => notes.push({
        id: notes.length + 1, round_id: round.id, order_id: o.id, position: n + 1, text: i.text, kind: i.kind, tag: i.tag ?? null,
        flagged: i.flagged === true, flag_reason: trimmedOrNull(i.flag_reason), ruling: null, ruling_reason: null,
        photo_path: i.photo_path || null,
      }));
      planClock(o);
      ev(o.id, 'round_sent', { round: round.id, number: round.number, notes: list.length, flagged: list.filter((i) => i.flagged === true).length, photos });
      return Promise.resolve({ outcome: 'sent', roundId: round.id, number: round.number });
    },
    ruleNote(noteId, ruling, reason) {
      const n = notes.find((x) => x.id === noteId);
      if (!n) return Promise.resolve('not_found');
      n.ruling = ruling;
      n.ruling_reason = trimmedOrNull(reason);
      ev(n.order_id, 'note_ruled', { note: noteId, round: n.round_id, ruling });
      const r = rounds.find((x) => x.id === n.round_id);
      if (r && r.status === 'queued' && notes.filter((x) => x.round_id === r.id).every((x) => x.ruling === 'struck')) {
        r.status = 'returned';
        r.counted = false;
        planClock(orders.find((x) => x.id === n.order_id)!);
        ev(n.order_id, 'round_returned', { round: r.id, number: r.number });
      }
      return Promise.resolve('ok');
    },
    revokeNotesKeys(orderId) {
      const t = now().toISOString();
      const active = notesKeys.filter((k) => k.order_id === orderId && !k.revoked_at);
      for (const k of active) k.revoked_at = t;
      if (active.length > 0) ev(orderId, 'notes_keys_revoked', { count: active.length });
      return Promise.resolve(active.length);
    },
    listNotes: (roundId) => Promise.resolve(notes.filter((x) => x.round_id === roundId).sort((a, b) => a.position - b.position)),
    getNote: (noteId) => Promise.resolve(notes.find((x) => x.id === noteId) ?? null),
    markTestOrder(orderId) {
      const o = orders.find((x) => x.id === orderId);
      if (!o || o.test) return Promise.resolve(false);
      o.test = true;
      ev(orderId, 'test_order', {});
      return Promise.resolve(true);
    },
    claimCancelRefund(orderId) {
      const no = (outcome: CancelOutcome) => Promise.resolve({ outcome, holdIntent: null, feeIntent: null, attempt: 0 });
      const o = orders.find((x) => x.id === orderId);
      if (!o) return no('wrong_stage');
      if (isOpen(orderId)) return no('busy');
      if (!['approved', 'testing'].includes(o.stage) || o.delivered_at) return no('wrong_stage');
      if (o.payment_state === 'captured') {
        o.payment_state = 'refunding';
        ev(orderId, 'refund_started', { from: 'captured', to: 'refunding' });
      } else if (o.payment_state === 'refunding') {
        ev(orderId, 'refund_retry', {});
      } else {
        return no('not_paid');
      }
      const attempt = orderEvents.filter((e) => e.order_id === orderId && (e.kind === 'refund_started' || e.kind === 'refund_retry')).length;
      return Promise.resolve({ outcome: 'claimed' as const, holdIntent: o.hold_intent, feeIntent: o.fee_intent, attempt });
    },
    completeCancelRefund(orderId, feeToo) {
      const o = orders.find((x) => x.id === orderId);
      if (!o || o.payment_state !== 'refunding') return Promise.resolve(false);
      if (!['approved', 'testing'].includes(o.stage) || o.delivered_at) {
        ev(orderId, 'cancel_refund_refused', { stage: o.stage, delivered: !!o.delivered_at });
        return Promise.resolve(false);
      }
      for (const b of builds) {
        if (b.order_id !== orderId || (b.status !== 'starting' && b.status !== 'running')) continue;
        b.status = 'stopped';
        b.finished_at = now().toISOString();
        ev(orderId, 'build_stopped', { build: b.id, reason: 'cancel_refund' });
      }
      o.stage = 'declined';
      o.payment_state = 'refunded';
      ev(orderId, 'cancel_refund', { fee_too: feeToo });
      if (o.app_slug) queueCleanup(o.app_slug, 'refunded');
      return Promise.resolve(true);
    },
    deleteTestOrder(orderId) {
      const o = orders.find((x) => x.id === orderId);
      if (!o) return Promise.resolve({ outcome: 'not_found' as const, slug: null });
      if (!o.test) return Promise.resolve({ outcome: 'not_test' as const, slug: null });
      if (isOpen(orderId)) return Promise.resolve({ outcome: 'busy' as const, slug: null });
      const counted = o.payment_state !== null;
      if (counted) settings.paid_orders_count = Math.max(settings.paid_orders_count - 1, 0);
      if (o.app_slug) queueCleanup(o.app_slug, 'deleted');
      // the ON DELETE CASCADE rows
      const drop = <T extends { order_id: string | null }>(list: T[]) => {
        for (let i = list.length - 1; i >= 0; i--) if (list[i]!.order_id === orderId) list.splice(i, 1);
      };
      drop(orderEvents);
      drop(ownerAlerts);
      drop(briefs);
      drop(builds);
      drop(rounds);
      drop(notes);
      drop(notesKeys);
      drop(pairCodes);
      orders.splice(orders.indexOf(o), 1);
      ev(null, 'test_order_deleted', { number: o.number, slug: o.app_slug ?? null, counted });
      return Promise.resolve({ outcome: 'deleted' as const, slug: o.app_slug ?? null });
    },
    cleanupsDue() {
      const hourAgo = now().getTime() - HOUR;
      return Promise.resolve(cleanups
        .filter((c) => c.status === 'pending'
          || ((c.status === 'failed' || c.status === 'running') && c.attempts < 5 && !!c.tried_at && new Date(c.tried_at).getTime() < hourAgo))
        .filter((c) => !slugBuildOpen(c.slug))
        .sort((a, b) => a.id - b.id)
        .map(({ tried_at: _t, ...c }) => ({ ...c })));
    },
    claimCleanup(id) {
      const c = cleanups.find((x) => x.id === id);
      const stuck = !!c && c.status === 'running' && c.attempts < 5 && !!c.tried_at && new Date(c.tried_at).getTime() < now().getTime() - HOUR;
      if (!c || !(c.status === 'pending' || (c.status === 'failed' && c.attempts < 5) || stuck) || slugBuildOpen(c.slug)) {
        return Promise.resolve(false);
      }
      c.status = 'running';
      c.attempts++;
      c.tried_at = now().toISOString();
      return Promise.resolve(true);
    },
    finishCleanup(id, ok) {
      const c = cleanups.find((x) => x.id === id);
      if (!c || c.status !== 'running') return Promise.resolve(false);
      c.status = ok ? 'done' : 'failed';
      return Promise.resolve(true);
    },
    getCleanup: (id) => Promise.resolve(cleanups.find((x) => x.id === id) ?? null),
    getCleanupBySlug: (slug) => Promise.resolve(cleanups.find((x) => x.slug === slug) ?? null),
    removeOrderObjects(orderId) {
      let n = 0;
      for (const p of [...objects]) if (p.startsWith(`orders/${orderId}/`)) n += objects.delete(p) ? 1 : 0;
      for (const p of [...briefObjects.keys()]) if (p.startsWith(`${orderId}/`)) n += briefObjects.delete(p) ? 1 : 0;
      for (const p of [...notePhotos]) if (p.startsWith(`${orderId}/`)) n += notePhotos.delete(p) ? 1 : 0;
      for (const p of [...mockupObjects.keys()]) if (p.startsWith(`${orderId}/`)) n += mockupObjects.delete(p) ? 1 : 0;
      return Promise.resolve(n);
    },
    createHandoverUrl: (path) => Promise.resolve(`https://signed.test/handovers/${path}?expiresIn=600`),
    activeNotesKeys: (orderId) => Promise.resolve(notesKeys.filter((k) => k.order_id === orderId && !k.revoked_at).length),
    getHandoverExtra: () => Promise.resolve(settings.handover_extra),
    ping: () => Promise.resolve(),
    // Mirror the 0029 draft functions (pgTAP tests the real ones).
    queueBriefDraft(orderId, note) {
      const o = orders.find((x) => x.id === orderId);
      const out = (outcome: DraftQueueOutcome, draftId: number | null = null) => Promise.resolve({ outcome, draftId });
      if (!o) return out('not_found');
      if (!['submitted', 'brief'].includes(o.stage)) return out('wrong_stage');
      const mine = briefDrafts.filter((d) => d.order_id === orderId);
      const first = mine.find((d) => d.n === 1);
      if (note === null && first) return out('busy', first.id);
      const open = mine.filter((d) => d.status === 'queued' || d.status === 'running').sort((a, b) => a.n - b.n)[0];
      if (open) return out('busy', open.id);
      const n = mine.reduce((m, d) => Math.max(m, d.n), 0) + 1;
      if (n > 5) return out('limit');
      if (note !== null && [...note].length > 500) return Promise.reject(new Error('db_error')); // the owner_note check
      const row: BriefDraftRow = {
        id: briefDrafts.reduce((m, d) => Math.max(m, d.id), 0) + 1, order_id: orderId, n, status: 'queued', brief_md: null,
        build_plan: null, fit: null, fit_note: null, title: null, owner_note: note, model: null, error_code: null, attempts: 0,
        created_at: now().toISOString(), started_at: null, finished_at: null, estimate_hours: null, suggestions: null, deck: null,
        mockup_status: 'none', mockup_build_id: null, mockup_pdf_path: null, mockup_shots: null, mockup_theme: null,
      };
      briefDrafts.push(row);
      ev(orderId, 'draft_queued', { draft: row.id, n, redraft: note !== null });
      return out('queued', row.id);
    },
    claimBriefDraft(id) {
      const d = briefDrafts.find((x) => x.id === id);
      if (!d || d.status !== 'queued') return Promise.resolve(false);
      if (!draftAlertDue(d)) {
        // nobody needs it any more (declined or closed, or a brief sent since it was queued): failed, never claimed
        Object.assign(d, { status: 'failed', error_code: 'not_needed', finished_at: now().toISOString() });
        ev(d.order_id, 'draft_failed', { draft: id, n: d.n, error: 'not_needed', model: d.model });
        return Promise.resolve(false);
      }
      Object.assign(d, { status: 'running', attempts: d.attempts + 1, started_at: now().toISOString() });
      ev(d.order_id, 'draft_started', { draft: id, attempt: d.attempts });
      return Promise.resolve(true);
    },
    finishBriefDraft(id, r) {
      const d = briefDrafts.find((x) => x.id === id);
      if (!d || d.status !== 'running') return Promise.resolve('already' as const);
      d.finished_at = now().toISOString();
      d.model = r.model;
      if ('error' in r) {
        Object.assign(d, { status: 'failed', error_code: r.error });
        ev(d.order_id, 'draft_failed', { draft: id, n: d.n, error: r.error, model: r.model });
      } else {
        Object.assign(d, {
          status: 'ready', brief_md: r.brief, build_plan: r.buildPlan, fit: r.fit, fit_note: r.fitNote, title: r.title, error_code: null,
          estimate_hours: r.estimateHours, suggestions: [...r.suggestions], deck: structuredClone(r.deck),
        });
        ev(d.order_id, 'draft_ready', { draft: id, n: d.n, fit: r.fit, model: r.model });
      }
      return Promise.resolve(draftAlertDue(d) ? 'alert' as const : 'quiet' as const);
    },
    staleBriefDrafts() {
      const out: StaleDraft[] = [];
      const cutoff = now().getTime() - 15 * MINUTE;
      for (const d of [...briefDrafts].sort((a, b) => a.id - b.id)) {
        if ((d.status !== 'queued' && d.status !== 'running') || new Date(d.started_at ?? d.created_at).getTime() >= cutoff) continue;
        if (!draftAlertDue(d)) {
          Object.assign(d, { status: 'failed', error_code: 'not_needed', finished_at: now().toISOString() });
          ev(d.order_id, 'draft_failed', { draft: d.id, n: d.n, error: 'not_needed', model: d.model });
          out.push({ id: d.id, orderId: d.order_id, attempts: d.attempts, failed: true, alert: false });
          continue;
        }
        const failed = rekicked.has(d.id) || d.attempts >= 2;
        if (failed) {
          Object.assign(d, { status: 'failed', error_code: 'stale', finished_at: now().toISOString() });
          ev(d.order_id, 'draft_failed', { draft: d.id, n: d.n, error: 'stale', model: d.model });
        } else {
          ev(d.order_id, 'draft_retry', { draft: d.id, n: d.n, attempts: d.attempts, from: d.status });
          Object.assign(d, { status: 'queued', started_at: now().toISOString() });
          rekicked.add(d.id);
        }
        out.push({ id: d.id, orderId: d.order_id, attempts: d.attempts, failed, alert: failed && draftAlertDue(d) });
      }
      return Promise.resolve(out);
    },
    latestBriefDrafts: (orderId, limit) => Promise.resolve(briefDrafts.filter((d) => d.order_id === orderId)
      .sort((a, b) => b.n - a.n).slice(0, limit).map((d) => ({ ...d }))),
    getBriefDraft: (id) => Promise.resolve(structuredClone(briefDrafts.find((d) => d.id === id) ?? null)),
    setBriefExample(briefId, on) {
      const b = briefs.find((x) => x.id === briefId);
      if (!b || b.markdown === null) return Promise.resolve(false);
      b.example = on;
      ev(b.order_id, 'brief_example', { version: b.version, on });
      return Promise.resolve(true);
    },
    exampleBriefs: (limit) => Promise.resolve(briefs.filter((b) => b.example && b.markdown !== null)
      .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id).slice(0, Math.max(limit, 0))
      .map((b) => {
        const o = orders.find((x) => x.id === b.order_id);
        return { markdown: b.markdown!, build_plan: o?.build_plan ?? '', first_name: o?.first_name ?? null };
      })),
    setPreviewRefund(orderId, state) {
      const o = orders.find((x) => x.id === orderId);
      if (!o) return Promise.resolve(false);
      if (state === 'owed') {
        if (!o.add_preview || o.preview_refund || (o.sketch_url && (o.brief_version ?? 0) > 0)) return Promise.resolve(false);
      } else if (state !== 'refunded' || o.preview_refund !== 'owed') return Promise.resolve(false);
      o.preview_refund = state;
      ev(orderId, 'preview_refund', { state });
      return Promise.resolve(true);
    },
    offerPath2(orderId, briefId, quote, eta) {
      let j = path2Jobs.find((x) => x.order_id === orderId);
      if (j && j.state !== 'offered' && j.state !== 'cancelled') return Promise.resolve(false);
      if (!j) {
        j = { id: path2Jobs.reduce((m, x) => Math.max(m, x.id), 0) + 1, order_id: orderId, brief_id: null, state: 'offered', quote,
          eta, first_session: null, second_session: null, first_paid_at: null, second_paid_at: null };
        path2Jobs.push(j);
      }
      Object.assign(j, { brief_id: briefId, quote: structuredClone(quote), state: 'offered', eta });
      ev(orderId, 'path2_offered', { job: j.id, total: quote.totalCents, eta });
      return Promise.resolve(true);
    },
    cancelPath2Offer(orderId) {
      const j = path2Jobs.find((x) => x.order_id === orderId && x.state === 'offered');
      if (!j) return Promise.resolve(false);
      j.state = 'cancelled';
      ev(orderId, 'path2_cancelled', { job: j.id });
      return Promise.resolve(true);
    },
    path2Job(orderId) {
      const j = path2Jobs.find((x) => x.order_id === orderId);
      return Promise.resolve(j ? structuredClone(toPath2Job(j)) : null);
    },
    path2HoursAhead() {
      return Promise.resolve(path2Jobs.filter((j) => (PATH2_AHEAD as readonly string[]).includes(j.state))
        .reduce((n, j) => n + hoursOf(j.quote), 0));
    },
    // Mirrors SQL choose_full (0030, 'busy' from 0033, plan 'basic' only from 0036, finishing busy from 0038; pgTAP tests the real one).
    chooseFull(orderId) {
      const o = orders.find((x) => x.id === orderId);
      const j = path2Jobs.find((x) => x.order_id === orderId);
      if (!o) return Promise.resolve('no_offer');
      if (o.stage === 'full_build') return Promise.resolve(j ? j.state : 'wrong_stage');
      if (o.stage !== 'brief') return Promise.resolve('wrong_stage');
      if (o.plan !== 'basic') return Promise.resolve('no_offer');
      if (['capturing', 'captured', 'releasing'].includes(o.payment_state ?? '')) return Promise.resolve('busy');
      if (!j || j.state !== 'offered') return Promise.resolve('no_offer');
      const busy = path2Jobs.filter((x) => (PATH2_BUSY as readonly string[]).includes(x.state)).length;
      j.state = busy >= ownerSettings.path2.slots ? 'queued' : 'awaiting_first';
      o.stage = 'full_build';
      ev(orderId, 'full_chosen', { job: j.id, state: j.state });
      return Promise.resolve(j.state);
    },
    setPath2Session(orderId, half, sessionId, prev) {
      const j = path2Jobs.find((x) => x.order_id === orderId);
      const col = half === 'first' ? 'first_session' : 'second_session';
      if (!j || j[col] !== prev || j.state !== WAITS_ON[half]) return Promise.resolve(false);
      j[col] = sessionId;
      return Promise.resolve(true);
    },
    // Mirrors SQL path2_start (0034, finishing busy from 0038; pgTAP tests the real one).
    path2Start(orderId) {
      const j = path2Jobs.find((x) => x.order_id === orderId);
      if (!j) return Promise.resolve('no_job' as const);
      if (j.state === 'awaiting_first') return Promise.resolve('already' as const);
      if (j.state !== 'queued') return Promise.resolve('wrong_state' as const);
      const busy = path2Jobs.filter((x) => (PATH2_BUSY as readonly string[]).includes(x.state)).length;
      if (busy >= ownerSettings.path2.slots) return Promise.resolve('full' as const);
      j.state = 'awaiting_first';
      ev(orderId, 'path2_started', { job: j.id });
      return Promise.resolve('started' as const);
    },
    // Mirrors SQL path2_halfway (0038).
    path2Halfway(orderId, check) {
      if (!path2LinkOk(check.previewUrl) || !path2LinesOk(check.done) || !path2LinesOk(check.left)) return Promise.resolve('bad_input' as const);
      const j = path2Jobs.find((x) => x.order_id === orderId);
      if (!j) return Promise.resolve('no_job' as const);
      if (j.state === 'awaiting_second') return Promise.resolve('already' as const);
      if (j.state !== 'in_progress') return Promise.resolve('wrong_state' as const);
      Object.assign(j, {
        state: 'awaiting_second', halfway_preview: check.previewUrl, halfway_done: [...check.done], halfway_left: [...check.left],
        halfway_at: now().toISOString(),
      });
      ev(orderId, 'path2_halfway', { job: j.id });
      return Promise.resolve('sent' as const);
    },
    // Mirrors SQL path2_stop (0038).
    path2Stop(orderId, shown) {
      const j = path2Jobs.find((x) => x.order_id === orderId);
      if (!j) return Promise.resolve('no_job' as const);
      if (j.state === 'stopped') return Promise.resolve('already' as const);
      if (j.state !== shown) return Promise.resolve('changed' as const);
      if (!PATH2_STOPPABLE.includes(j.state)) return Promise.resolve('wrong_state' as const);
      const from = j.state;
      Object.assign(j, { state: 'stopped', stopped_at: now().toISOString(), stopped_from: from });
      const o = orders.find((x) => x.id === orderId);
      if (o) o.stage = 'complete';
      ev(orderId, 'path2_stopped', { job: j.id, by: 'client', from });
      return Promise.resolve('stopped' as const);
    },
    // Mirrors SQL path2_deliver (0038).
    path2Deliver(orderId, appUrl) {
      if (!path2LinkOk(appUrl)) return Promise.resolve('bad_input' as const);
      const j = path2Jobs.find((x) => x.order_id === orderId);
      if (!j) return Promise.resolve('no_job' as const);
      if (j.state === 'complete') return Promise.resolve('already' as const);
      if (j.state !== 'finishing') return Promise.resolve('wrong_state' as const);
      Object.assign(j, { state: 'complete', app_url: appUrl, delivered_at: now().toISOString() });
      const o = orders.find((x) => x.id === orderId);
      if (o) o.stage = 'complete';
      ev(orderId, 'path2_delivered', { job: j.id });
      return Promise.resolve('delivered' as const);
    },
    // Mirrors SQL path2_cancel (0034).
    path2Cancel(orderId) {
      const j = path2Jobs.find((x) => x.order_id === orderId);
      if (!j) return Promise.resolve('no_job' as const);
      if (j.state === 'cancelled') return Promise.resolve('already' as const);
      if (!['offered', 'queued', 'awaiting_first'].includes(j.state)) return Promise.resolve('wrong_state' as const);
      const from = j.state;
      j.state = 'cancelled';
      const o = orders.find((x) => x.id === orderId);
      if (o && o.stage === 'full_build') o.stage = 'declined';
      ev(orderId, 'path2_cancelled', { job: j.id, by: 'owner', from });
      return Promise.resolve('cancelled' as const);
    },
    // Mirrors SQL path2_paid (0034; the second half -> finishing, the stage left at full_build, from 0038).
    path2Paid(orderId, half, amountCents, sessionId) {
      if (half !== 'first' && half !== 'second') return Promise.resolve('bad_half' as const);
      const j = path2Jobs.find((x) => x.order_id === orderId);
      if (!j) return Promise.resolve('no_job' as const);
      const paidAt = half === 'first' ? j.first_paid_at : j.second_paid_at;
      const session = half === 'first' ? j.first_session : j.second_session;
      if (paidAt && session === sessionId) return Promise.resolve('already' as const);
      const due = half === 'first' ? j.quote.halfCents : j.quote.totalCents - j.quote.halfCents;
      if (j.state !== (half === 'first' ? 'awaiting_first' : 'awaiting_second')) {
        ev(orderId, 'path2_paid_unexpected', { job: j.id, half, state: j.state, amount: amountCents, session: sessionId });
        return Promise.resolve('wrong_state' as const);
      }
      if (amountCents !== due) {
        ev(orderId, 'path2_amount_mismatch', { job: j.id, half, amount: amountCents, due, session: sessionId });
        return Promise.resolve('mismatch' as const);
      }
      const at = now().toISOString();
      if (half === 'first') {
        Object.assign(j, { first_paid_at: at, first_session: sessionId, state: 'in_progress' });
        ev(orderId, 'path2_first_paid', { job: j.id, amount: amountCents });
      } else {
        Object.assign(j, { second_paid_at: at, second_session: sessionId, state: 'finishing' });
        ev(orderId, 'path2_second_paid', { job: j.id, amount: amountCents });
      }
      return Promise.resolve('paid' as const);
    },
    path2Busy() {
      return Promise.resolve(path2Jobs.filter((x) => (PATH2_BUSY as readonly string[]).includes(x.state)).length);
    },
    // Mirrors SQL brief_auto_due (0031, the brief_auto_since cutoff from 0035; pgTAP tests the real one).
    briefAutoDue() {
      const out: BriefAutoDue[] = [];
      for (const o of orders) {
        if (o.stage !== 'submitted' || !['held', 'hold_failed', 'hold_expired'].includes(o.payment_state ?? '')) continue;
        if (o.add_preview && !o.sketch_url && !o.preview_refund) continue; // the owner chooses "Send without the preview?"
        const d = briefDrafts.filter((x) => x.order_id === o.id).sort((a, b) => b.n - a.n)[0];
        if (!d || d.status !== 'ready' || !d.finished_at) continue;
        if (new Date(d.finished_at).getTime() < new Date(settings.brief_auto_since).getTime()) continue; // 0035: ready before the deploy
        if (briefs.some((b) => b.order_id === o.id && b.created_at >= d.created_at)) continue;
        const due = new Date(d.finished_at).getTime() + ownerSettings.briefAutoHours * HOUR;
        if (due - HOUR > now().getTime()) continue; // 0039: from 1 hour before
        out.push({ orderId: o.id, number: o.number, plan: o.plan, draftId: d.id, finishedAt: new Date(d.finished_at).toISOString(), dueAt: new Date(due).toISOString() });
      }
      return Promise.resolve(out.sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.number - b.number));
    },
  };
}
