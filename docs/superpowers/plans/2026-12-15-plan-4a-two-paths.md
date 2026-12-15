# Plan 4a: the $39 start and two paths (this repo) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the three plans with one $39 start, send every bigger idea's Path 2 quote with its brief, and let the client pick the full version, the $39 version or neither from the order page.

**Architecture:** Path 1 rides the existing order path as a new plan id `basic` ($15 fee + $24 hold; approve = "Build the $39 version", decline = "No thanks"; one "Something's broken" round via the existing round machinery with `roundsMax: 1`). Path 2 is new: a pure quote module (`_shared/quote.ts`), a `path2_jobs` table holding the quote, queue state and half payments, an `order-full` endpoint, Stripe Checkout sessions for each half, and a Floor section to quote, queue and charge.

**Tech Stack:** Supabase (Postgres migrations, Deno edge functions, `deno test`), React + Vite apps (`apps/client`, `apps/floor`, vitest + Playwright), Stripe Checkout and PaymentIntents (existing `_shared/stripe.ts`).

**Spec:** `docs/superpowers/specs/2026-12-15-pricing-two-paths-design.md`

**Not in this plan (Plan 4b, studio repo `AMXTH/ninthwindow-studio`):** the starter app (notes harness, voice mind dump, Send to my AI, security basics, the Claude Code mod), pinning Sonnet for builds with the Opus rescue, and the handover's "Keep building with your own AI" section. 4b needs the studio repo in the session (add_repo). This plan only has to send `plan: 'basic'` to the robot as it sends any plan today.

## Global Constraints

- One start price: **$39** = **$15** brief fee (charged) + **$24** card hold. Same in both tiers (`founding` and `standard` keep their shape; both get these numbers).
- Brief promise: **24 hours** everywhere a client or the owner reads it (was 72).
- Brief auto-send: **3 hours** after a draft is ready (Floor setting `brief_auto_hours`, 1 to 23, default 3), with owner reminders at **2 hours left** and **30 minutes left**. Auto-build and auto-handover defaults drop from 6 to **3** hours.
- The order page follows the approved mockup `/mnt/project-files/plan-4a/three-options-mockup-v2.png` (screens 1-3), with the real NinthWindow logo (`Cube` line art + `Wordmark`).
- Every brief offers a quoted option: **"The full version"** for a trimmed idea (top card, then the $39 card), **"The recommended version"** for an idea that fits (the $39 card first, the recommended card in the middle with an **"Our pick"** badge). Its button: **"Build the recommended version ($X)"**.
- Path 2 price = (Claude use + hosting + hours × rate) × (1 + margin), less the **$24** credit. Defaults: rate **$40/h** (4000 cents), margin **15%**. The total is rounded to the nearest whole dollar; the first half is rounded up to the whole dollar.
- Path 2 payment: **half when the job starts, half when the client is happy**. A client who says yes while slots are full joins the queue; nothing is charged until their job starts.
- Path 2 jobs in progress limit: Floor setting, default **2**, allowed 1 to 5. Owner weekly hours: default **15**, allowed 1 to 60. A pause switch hides Path 2 from new briefs.
- Quotes over **$1,000** are refused by the Floor ("past our line").
- Path 1: no revision rounds; one "Something's broken" fix round (`roundsMax: 1`), then the handover.
- The order page's three buttons, exact copy: **"Build the full version ($X)"** or **"Build the recommended version ($X)"**, **"Build the $39 version"**, **"No thanks, I'll keep my brief"**. No "Get a quote" anywhere.
- The Clickable preview leaves the client site (no tick box, checkout refuses `preview: true` with 400 `no_preview`). The Floor's sketch tool stays as an owner-only tool (Claude's call: it costs nothing to keep and helps the owner check a plan).
- Old plans (`starter`, `two_weeks`, `thirty_days`) stay valid in SQL checks and `PLAN_RULES` so existing orders keep working; only checkout stops selling them.
- Every date a person reads is Eastern time, labelled ET (existing `deadline`/`dayLine`).
- The repo is public: no secrets in files.

## Review Focus

1. **The client taps "Build the full version" after the hold expired** (day 7+). Expect: the choice still works (nothing to release), stage moves to `full_build`, no error. Test in Task 6.
2. **Two taps on "Build the full version" (double tap or two tabs).** Expect: one `path2_jobs` row, one Checkout session; the second call answers 200 with the same state. Test in Task 6.
3. **The owner changes rate, margin or hours after a brief went out.** Expect: the client's price stays what the brief said (the quote is frozen on the job row at Send brief). Test in Task 5.
4. **A queued client's job starts weeks later.** Expect: the first-half link email goes out at Start, and the order page shows "Pay the first half" only then. Test in Task 8.
5. **A brief for an idea that fits Path 1 (`fit: 'fits'`).** Expect: a "recommended version" quote with the draft's suggestions, shown in the middle with "Our pick"; with the pause switch on, only "Build the $39 version" and "No thanks". Test in Task 7.

---

### Task 1: Database: the basic plan, 24-hour briefs, Path 2 settings and jobs

**Files:**
- Create: `supabase/migrations/0030_two_paths.sql`
- Test: `supabase/tests/0030_two_paths.test.sql` (follow the existing SQL test pattern used by the `db` CI job; if tests live elsewhere, put it beside them)

**Interfaces:**
- Produces:
  - `orders.plan` accepts `'basic'`; `orders.stage` check adds `'full_build'`.
  - `settings.prices` gains `plans.basic = 3900` and `fee = 1500` in both tiers.
  - `owner_settings` (the table behind `OwnerSettings`; same table `brief_hours` lives in): `brief_hours` default and current value 24; new columns `path2_rate_cents int not null default 4000 check (between 1000 and 50000)`, `path2_margin_pct int not null default 15 check (between 0 and 100)`, `path2_slots int not null default 2 check (between 1 and 5)`, `path2_weekly_hours int not null default 15 check (between 1 and 60)`, `path2_paused boolean not null default false`.
  - Table `path2_jobs(id bigserial pk, order_id uuid unique references orders on delete cascade, brief_id bigint references briefs, quote jsonb not null, state text not null check (state in ('offered','queued','awaiting_first','in_progress','awaiting_second','complete','cancelled')), eta date, first_session text, second_session text, first_paid_at timestamptz, second_paid_at timestamptz, created_at timestamptz default now(), updated_at timestamptz default now())`. RLS on, service role only, as the other tables (0011 pattern).
  - SQL `choose_full(p_order uuid) returns text`: locks the order; stage `brief` and a `path2_jobs` row in `offered` → stage `full_build`, state `queued` when in-progress jobs (`awaiting_first`, `in_progress`, `awaiting_second`) ≥ `path2_slots`, else `awaiting_first`; returns the new state. Already `full_build` → returns the current state (idempotent). Anything else → `'wrong_stage'` or `'no_offer'`.

- [ ] **Step 1: Write the SQL tests**: `choose_full` returns `awaiting_first` with 0 jobs in progress and slots 2; returns `queued` with 2 in progress; a second call returns the same state and leaves one row; `wrong_stage` for a `submitted` order; `no_offer` without a job row; `settings.prices #>> '{standard,plans,basic}' = '3900'`; `brief_hours = 24`.
- [ ] **Step 2: Run** the db CI job's command locally (as in `.github/workflows`, the `db` job). Expected: FAIL (no migration).
- [ ] **Step 3: Write `0030_two_paths.sql`.**
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "0030: basic plan, 24-hour briefs, Path 2 settings and jobs"`

### Task 2: Pricing: the basic plan in shared and function code

**Files:**
- Modify: `packages/shared/src/pricing.ts`, `supabase/functions/_shared/pricing.ts` (the drift-checked copy), `supabase/functions/_shared/orders.ts`, `supabase/functions/_shared/db.ts` (`PLAN_RULES`, `OwnerSettings`, the fake's defaults)
- Test: `supabase/functions/_shared/pricing.test.ts`, `supabase/functions/_shared/orders.test.ts`

**Interfaces:**
- Produces: `PlanId = 'basic' | 'starter' | 'two_weeks' | 'thirty_days'`; `SELLING_PLANS: readonly PlanId[] = ['basic']` in `orders.ts` (checkout uses it); `PLAN_RULES.basic = { hours: 7 * 24, roundsMax: 1, roundsPerDay: null }`; `DEFAULT_PRICES` both tiers `{ fee: 1500, preview: 2000, plans: { basic: 3900, starter, two_weeks, thirty_days unchanged } }`; `OwnerSettings` gains `path2: { rateCents: number; marginPct: number; slots: number; weeklyHours: number; paused: boolean }`.

- [ ] **Step 1: Tests**: `quote('basic', 0, DEFAULT_PRICES)` → `{ tier: 'founding', fee: 1500, total: 3900, hold: 2400 }`; same numbers at `paidOrdersCount = 50` with tier `standard`; `readPrices` returns null when `basic` is missing; `isSellingPlan('starter') === false`, `isSellingPlan('basic') === true`.
- [ ] **Step 2: Run** `cd supabase/functions && deno test _shared/pricing.test.ts _shared/orders.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the types and values above; `readPrices` requires every id in `PLANS` (now including `basic`).
- [ ] **Step 4: Run** the same tests and the drift test. Expected: PASS.
- [ ] **Step 5: Commit** `"Pricing: the $39 basic plan"`

### Task 3: Checkout and the Plan screen sell only $39, no preview

**Files:**
- Modify: `supabase/functions/checkout/index.ts`, `supabase/functions/prices/index.ts`, `apps/client/src/screens/Plan.tsx`
- Test: `supabase/functions/checkout/*.test.ts`, `apps/client/src/screens/Plan.test.tsx`, `apps/client/e2e/summary-pay.spec.ts`

**Interfaces:**
- Consumes: `SELLING_PLANS`, `quoteNow` (Task 2).
- Produces: checkout answers 400 `bad_plan` for any plan not in `SELLING_PLANS`, 400 `no_preview` for `preview: true`. `prices` returns `{ tier, feeCents, plans: { basic: { totalCents, holdCents } } }`.

- [ ] **Step 1: Tests**: checkout with `plan: 'starter'` → 400 `bad_plan`; with `preview: true` → 400 `no_preview`; with `basic` → Stripe session line is the $15 fee only and metadata `hold: 2400`. Plan screen: no dial, no preview tick; the readout reads `$39`; the line under it is exactly `Today: $15 brief fee (credited) · Held, not charged: $24 · Brief in up to 24 hours`; Continue sends `plan: 'basic'`.
- [ ] **Step 2: Run** `deno test checkout/` and `npm test -w apps/client -- Plan`. Expected: FAIL.
- [ ] **Step 3: Implement.** The Plan screen keeps its glass readout and the founding label rule; it loses `PlanDial` and the preview box (leave the component files; drop their use).
- [ ] **Step 4: Run** the same, plus `npm run test:e2e -w apps/client -- summary-pay --trace off` (update the spec's plan and price expectations). Expected: PASS.
- [ ] **Step 5: Commit** `"Checkout and Plan: one $39 start, no preview"`

### Task 4: 24-hour brief promise in every word

**Files:**
- Modify: `apps/client/src/screens/Plan.tsx`, `Order.tsx`, `Paid.tsx` (`BRIEF_HOURS = 24`, copy), `supabase/functions/_shared/email.ts` (line "Your brief will be ready in up to 24 hours, often sooner."), anything else `grep -rn "72 hours"` finds outside tests and docs history
- Test: the matching `*.test.ts(x)` and `email.test.ts`

- [ ] **Step 1: Tests**: update every expectation containing "72 hours" to "24 hours"; add `Order.test.ts` case: an order created at 10:00 ET shows its brief "by" the next day 10:00 ET.
- [ ] **Step 2: Run** `npm test -w apps/client` and `deno test _shared/email.test.ts`. Expected: FAIL.
- [ ] **Step 3: Change** the constants and copy. The Floor's overdue clock already reads `briefHours` from settings (24 after Task 1).
- [ ] **Step 4: Run** the same. Expected: PASS. `grep -rn "72 hours" apps supabase/functions --include=*.ts --include=*.tsx | grep -v test` prints nothing.
- [ ] **Step 5: Commit** `"Briefs in up to 24 hours"`

### Task 5: The quote module

**Files:**
- Create: `supabase/functions/_shared/quote.ts`, copy to `apps/floor/src/quote.ts` with a drift test (same pattern as `alerts.ts`)
- Test: `supabase/functions/_shared/quote.test.ts`

**Interfaces:**
- Produces:
  - `type QuoteInput = { claudeCents: number; hostingCents: number; hours: number; rateCents: number; marginPct: number; creditCents: number }`
  - `type Quote = QuoteInput & { laborCents: number; subtotalCents: number; marginCents: number; totalCents: number; halfCents: number; pastLine: boolean }`
  - `priceQuote(i: QuoteInput): Quote`. `laborCents = round(hours × rateCents)`; `subtotal = claude + hosting + labor`; `margin = round(subtotal × marginPct / 100)`; `total = roundToDollar(subtotal + margin − credit)`; `halfCents = ceilToDollar(total / 2)` (the first half; the second is `total − halfCents`); `pastLine = total > 100000`.
  - `etaDate(now: Date, hoursAhead: number, jobHours: number, weeklyHours: number): string`. The ET date (YYYY-MM-DD) `ceil((hoursAhead + jobHours) / weeklyHours × 7)` days after `now`'s ET date, never before tomorrow. `hoursAhead` is the sum of `quote.hours` of jobs in `queued`, `awaiting_first`, `in_progress`.
  - `quoteLines(q: Quote): string[]`. Exact copy, in order: `Claude build work: $A`, `Hosting: $B` (only when hosting > 0), `Review and setup, N hours: $C`, `Margin (P%): $D`, `Your $24 start, credited: −$E`, `Total: $T (half to start, half when you're happy)`.
- [ ] **Step 1: Tests**: the spec's worked example `{ claudeCents: 1500, hostingCents: 0, hours: 6, rateCents: 4000, marginPct: 15, creditCents: 2400 }` → `totalCents: 26900`, `halfCents: 13500` ((1500 + 24000) × 1.15 = 29325 − 2400 = 26925 → 26900); 12 hours → `totalCents: 54500` ((1500 + 48000) × 1.15 = 56925 − 2400 = 54525 → 54500); `pastLine` true at 30 hours; `etaDate(2026-12-15T15:00Z, 0, 6, 15)` → `2026-12-18`; `etaDate` with 30 hours ahead, 6 hours, 15 per week → `2027-01-01`; `quoteLines` for the worked example equals the exact six (five, no hosting) strings.
- [ ] **Step 2: Run** `deno test _shared/quote.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `quote.ts`; copy to the Floor with the drift test.
- [ ] **Step 4: Run** the same and `npm test -w apps/floor -- quote`. Expected: PASS.
- [ ] **Step 5: Commit** `"Quote module: price lines and finish dates"`

### Task 6: The brief draft estimates hours; Send brief freezes the quote

**Files:**
- Modify: `supabase/functions/_shared/briefDraft.ts` (schema + prompt + `checkDraft`), `supabase/functions/owner-brief/index.ts`, `supabase/functions/_shared/db.ts` (+ fake), `supabase/functions/_shared/briefPdf.ts`, `supabase/functions/_shared/email.ts` (brief email)
- Test: `briefDraft.test.ts`, `owner-brief` tests, `briefPdf.test.ts`, `email.test.ts`, `db.briefs.test.ts`

**Interfaces:**
- Consumes: `priceQuote`, `etaDate`, `quoteLines` (Task 5); `OwnerSettings.path2` (Task 2); `path2_jobs` (Task 1).
- Produces:
  - Draft output gains `estimateHours: number` (1 to 60) and `suggestions: string[]` (exactly 2 or 3 items, each at most 120 characters; empty array when `trimmed`). Prompt lines: "estimateHours: for a trimmed idea, the owner's hours to build the whole idea as a quoted job (sign-in, sync, sharing as asked); for an idea that fits, the hours to build the brief plus your suggestions. 1 to 60." and "suggestions: when the idea fits, 2 or 3 additions of your own that would make the app clearly better and still fit one phone app (each a bold name and a short reason, in the client's terms); keep them moderate: aim for 1 to 3 hours of extra work. Empty when trimmed."
  - The quote stored on the job row carries `kind: 'full' | 'recommended'` and `items: string[]` (the full version's headline features or the suggestions).
  - `owner-brief` body gains `quote?: { hours: number; claudeCents: number; hostingCents: number }`. With it, and `path2.paused` false: compute `priceQuote` with today's rate, margin and `creditCents: 2400`; refuse 400 `past_line` when `pastLine`; save `db.offerPath2(orderId, briefId, quote, eta)` (upsert: a later brief update replaces an `offered` row, never a row past `offered`); the brief email and PDF add a "The full version" card with `quoteLines` and "Estimated finish: <dayLine(eta)>". Without it, or when paused: no Path 2 card, and any `offered` row is set `cancelled`.
  - `Db.offerPath2(orderId: string, briefId: number, quote: Quote, eta: string): Promise<void>`; `Db.path2Job(orderId: string): Promise<Path2Job | null>`; `Db.path2HoursAhead(): Promise<number>`; `type Path2Job = { id: number; orderId: string; state: string; quote: Quote; eta: string | null; firstSession: string | null; secondSession: string | null }`.
- [ ] **Step 1: Tests**: `checkDraft` accepts `estimateHours` and rejects 0 with `trimmed`, 61, and a missing key; owner-brief with a quote stores `totalCents: 26900` for the worked example; owner-brief after the owner changes the rate to 5000 keeps an already-sent job's quote (Review Focus 3: second send on a job in `queued` leaves it untouched); `past_line` at 30 hours; paused → no card in the email and the row `cancelled`; PDF text contains `Total: $269.00`.
- [ ] **Step 2: Run** `deno test _shared/ owner-brief/`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same. Expected: PASS.
- [ ] **Step 5: Commit** `"Briefs carry the Path 2 quote"`

### Task 6b: Brief auto-send after 3 hours, with two reminders

**Files:**
- Create: `supabase/migrations/0031_brief_auto.sql`
- Modify: `supabase/functions/hourly/index.ts` (or a new `brief-auto` function), `supabase/functions/owner-brief/index.ts` (extract the send into `_shared/sendBrief.ts` so both callers share it), `supabase/functions/_shared/alerts.ts` (+ Floor mirror), `apps/floor/src/screens/Settings.tsx`
- Test: `sendBrief.test.ts`, the job's test, `alerts.test.ts`

**Interfaces:**
- Consumes: Task 6's send path and `offerPath2`.
- Produces:
  - `settings.brief_auto_hours int not null default 3 check (between 1 and 23)`; `auto_build_hours` and `handover_auto_hours` defaults and current values set to 3.
  - A 10-minute cron `ninthwindow-brief-auto` (`*/10 * * * *`) calling the job, because the hourly job cannot hit a 30-minute reminder.
  - SQL `brief_auto_due()` returns ready drafts of orders still in `submitted` with no brief sent since the draft, with `due_at = draft finished_at + brief_auto_hours`.
  - Job: at `due_at − 2h` ring `brief_auto_soon` "Brief goes out in 2 hours: #<n>" (dedupe `brief_auto_soon:2h:<draft>`); at `due_at − 30m` the same with "30 minutes" (dedupe `…:30m:…`); at `due_at` call `sendBrief(deps, { orderId, draftId, auto: true })` with the draft's brief, plan and quote (`hours = estimateHours`, `claudeCents = 1500`, `hostingCents = 0`); if the quote is past our line, send without it and ring `brief_auto_sent` "Sent without the full version (past our line): #<n>"; otherwise ring `brief_auto_sent` "Brief sent by itself: #<n>". The order event records `auto: true`.
  - A draft that is not ready (failed or running) is never auto-sent; the existing `draft_failed` alert covers it.
- [ ] **Step 1: Tests**: with the fake clock, a draft finished at 12:00 rings at 13:00 and 14:30 and sends at 15:00, once each; an owner send at 13:30 stops the 14:30 reminder and the auto-send; a 30-hour estimate sends with no Path 2 card and the "past our line" alert; a failed draft sends nothing.
- [ ] **Step 2: Run** `deno test _shared/ hourly/` (or the new function's folder). Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same. Expected: PASS.
- [ ] **Step 5: Commit** `"Briefs send themselves after 3 hours, with reminders at 2 hours and 30 minutes"`

### Task 7: Order page: the three buttons

**Files:**
- Modify: `supabase/functions/order-view/index.ts` (adds `path2`), `apps/client/src/screens/Order.tsx`, `apps/client/src/api.ts` (or wherever order calls live)
- Create: `supabase/functions/order-full/index.ts`
- Test: `order-full/index.test.ts`, `order-view` tests, `apps/client/src/screens/Order.test.ts`, an e2e case in `apps/client/e2e/`

**Interfaces:**
- Consumes: `choose_full` (Task 1), `Db.path2Job` (Task 6), the hold release used by `order-decline`, `createStripe`.
- Produces:
  - `order-view` adds `path2: { state, totalCents, halfCents, lines: string[], eta: string | null, payUrl: string | null } | null` (null when no job row or `cancelled`).
  - `order-full` POST `{ orderToken }` → `choose_full`; on a new `awaiting_first` or `queued`: cancel the hold (as `order-decline` does; an expired or missing hold is fine, Review Focus 1), set `payment_state 'released'`, raise alert `full_chosen` "Full version chosen: #<n>" (new kind, priority 0, Needs you; add to the Floor mirror). On `awaiting_first`: create a Checkout session for `halfCents` with metadata `{ kind: 'path2_half', half: 'first', orderId }`, save it in `first_session`, answer `{ state, payUrl }`. On `queued`: answer `{ state, eta }`. A repeat call answers the same, creating no second session (Review Focus 2). 409 `wrong_stage` / `no_offer`.
  - Order page, stage `brief` with `path2`: three buttons, top to bottom, "Build the full version ($X)" (hold to confirm, like approve), "Build the $39 version" (the existing approve), "No thanks" (the existing decline); the quote lines and estimated finish above them. With `path2.kind === 'recommended'` the order is: "Build the $39 version" card, then the recommended card with the "Our pick" badge and the suggestions, then "No thanks". Without `path2`: only the $39 card and "No thanks" (Review Focus 5). `order-full` works the same for both kinds. Stage `full_build`: "Pay the first half ($H)" when `payUrl`, else "You're in the queue. Estimated finish: <date>".
- [ ] **Step 1: Tests**: order-full on a held order → hold cancelled, one session, state `awaiting_first`; with two jobs in progress → `queued`, no session; twice → one session; expired hold → 200; wrong stage → 409. Client: three buttons with the exact copy when `path2` is set; two when null; queue copy on `full_build` without `payUrl`.
- [ ] **Step 2: Run** `deno test order-full/ order-view/` and `npm test -w apps/client -- Order`. Expected: FAIL.
- [ ] **Step 3: Implement.** Deploy note for the final task: new function `order-full` (client-facing JWT setting like `order-approve`).
- [ ] **Step 4: Run** the same plus the new e2e case. Expected: PASS.
- [ ] **Step 5: Commit** `"Order page: build the full version, the $39 version, or no thanks"`

### Task 8: Path 2 payments and the queue on the Floor

**Files:**
- Modify: `supabase/functions/stripe-webhook/index.ts` (`onCheckoutCompleted` branches on `metadata.kind === 'path2_half'`), `supabase/functions/owner-order/index.ts` (new actions), `supabase/functions/owner-settings/index.ts`, `supabase/functions/_shared/email.ts`, `apps/floor/src/screens/Order.tsx`, `apps/floor/src/screens/Settings.tsx`, `apps/floor/src/screens/stages.ts`
- Create: `apps/floor/src/screens/Path2Panel.tsx`
- Test: webhook tests, `owner-order` tests, `email.test.ts`, `Path2Panel.test.tsx`, `stages.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 5, 6, 7.
- Produces:
  - Webhook: `path2_half` first paid → `first_paid_at`, state `in_progress`, alert `path2_paid` "First half paid: #<n>"; second paid → `second_paid_at`, state `complete`, stage `complete`, alert `path2_paid` "Second half paid: #<n>". Amount must equal the half on the row, else event `path2_amount_mismatch` and no state change.
  - `owner-order` actions: `path2_start` (queued → `awaiting_first`, creates the first-half session, emails the client "Your full build is starting" with the pay link; 409 `full` when slots are taken, Review Focus 4), `path2_ready` (in_progress → `awaiting_second`, creates the second-half session, emails "Your app is ready: pay the second half when you're happy"), `path2_cancel` (any state before `in_progress` → `cancelled`, stage `declined`).
  - Floor order screen: a Path 2 panel (quote lines, state, ETA, the three actions as allowed). The brief composer gets a "Full version quote" fold beside the draft: hours (prefilled with the draft's `estimateHours`), Claude use (prefilled $15), hosting ($0), and the live total via `priceQuote`; it sends `quote` with Send brief; disabled with "Past our line" when `pastLine`.
  - Floor settings: rate, margin, jobs at once, weekly hours, "Pause full-version offers".
  - `stages.ts`: `full_build` label "Full build", its own colour, grouped after Approved.
- [ ] **Step 1: Tests**: webhook first half → `in_progress` and alert; wrong amount → no change; `path2_start` on a queued job with a free slot → session + email; with no free slot → 409 `full`; settings out of range → 400; Path2Panel shows the right buttons per state; composer total updates when hours change and disables Send at 30 hours.
- [ ] **Step 2: Run** `deno test stripe-webhook/ owner-order/ owner-settings/ _shared/email.test.ts` and `npm test -w apps/floor`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same. Expected: PASS.
- [ ] **Step 5: Commit** `"Floor: quote with the brief, queue and Path 2 payments"`

### Task 9: Path 1 ends with one check

**Files:**
- Modify: `apps/client/src/screens/Order.tsx` (delivered stage for `plan === 'basic'`), `supabase/functions/order-app/index.ts` (no change expected; `roundsMax: 1` comes from `PLAN_RULES`), `supabase/functions/_shared/email.ts` (delivery email copy for basic)
- Test: `Order.test.ts`, `email.test.ts`, an `order-app` test for basic

- [ ] **Step 1: Tests**: a delivered basic order shows exactly "Works for me" (the existing finish) and "Something's broken" (opens the existing round notes, with the hint "Tell us what doesn't work or doesn't match your brief. For new ideas, use your notes and your own AI."); after one round the button is gone; the delivery email for basic says "Check it works. If something's broken, tell us once and we'll fix it."; `order-app` refuses a second round for basic with the existing limit error.
- [ ] **Step 2: Run** `npm test -w apps/client -- Order` and `deno test order-app/ _shared/email.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same. Expected: PASS.
- [ ] **Step 5: Commit** `"Path 1: one check, one fix, then the handover"`

### Task 10: Docs, deploy notes and the owner's trial

**Files:**
- Modify: `docs/decisions.md` (section "Plan 4a"), `docs/handoff.md`, `docs/setup-studio.md` (a "Plan 4a" deploy list and "Trial 4" checks), `docs/house-style.md` and `_shared/houseStyle.ts` only if Path 1 copy appears there

- [ ] **Step 1:** Write the deploy list: migrations 0030 and 0031 (the new 10-minute cron); new function `order-full`; redeploy `checkout`, `prices`, `order-view`, `owner-brief`, `owner-order`, `owner-settings`, `stripe-webhook`, `brief-draft`; deploy client and Floor together with `checkout` (an old client sends `plan: 'starter'` and gets 400).
- [ ] **Step 2:** Write Trial 4: a fits-in-Path-1 order (two buttons, $24 captured, one "Something's broken", handover); a bigger order (quote in the brief and PDF, full version chosen, hold released, first half paid in Stripe test mode, Ready, second half paid, complete); a queued order with jobs-at-once set to 1; pause switch on (no quote card).
- [ ] **Step 3: Run** `npm run typecheck && npm test` and `cd supabase/functions && deno test .`. Expected: all PASS.
- [ ] **Step 4: Commit** `"Plan 4a: decisions, deploy list and Trial 4"`
