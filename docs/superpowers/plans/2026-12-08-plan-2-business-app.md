# Plan 2: the business app, from request to approval — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner runs every order from request to the client's approval from an installable app at
`ninthwindow.app/floor/`. The app has sound-coded Pushover alerts, brief sending with up to 3 client changes, optional
texts to clients, and one client-confirmed second chance when a card hold lapses.

**Architecture:** A second Vite/React app, `apps/floor`, is built into the same GitHub Pages site and reuses the
client's UI primitives through a path alias. Every owner read and write goes through new owner-only Deno edge
functions, checked against the owner's Supabase Auth session (passkey, with an email-link recovery). Alerts are rows in
`owner_alerts`, delivered to Pushover (with email fallback) by the functions that cause them and by a new hourly job.

**Tech Stack:** Vite 5, React 18, TypeScript, zustand, Playwright, Vitest; Supabase (Postgres, pgTAP, Auth with
passkeys beta, Storage, pg_cron); Deno edge functions; Stripe; Resend; Pushover; Twilio; `npm:pdf-lib`.

**Spec:** `docs/superpowers/specs/2026-12-08-plan-2-business-app-design.md` (read it with this plan; § numbers below
refer to it). Rulings from Plan 1 that still bind: `docs/decisions.md`.

## Global Constraints

- The repo is public. New secrets go only in Supabase function secrets: `OWNER_USER_ID`, `PUSHOVER_APP_TOKEN`,
  `PUSHOVER_USER_KEY`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`. `OWNER_EMAIL` already exists. Vault
  holds `hourly_url` next to the existing `daily_url` and `cron_secret`.
- Every SQL function: `security invoker`, `set search_path = public, pg_temp`, executable by `service_role` only
  (revoke from public, anon, authenticated), each write paired with an `order_events` row. pgTAP test per migration
  in `supabase/tests/`.
- Every new `Db` method is added to the `Db` interface, `createDb` and `createFakeDb` in `supabase/functions/_shared/db.ts`.
- Functions use `endpoint`, `json` and `readJson` (`_shared/http.ts`), rate-limit with `rateLimit`, log reason codes
  only (never bodies, emails, phones, tokens), and export `makeHandler(deps: Deps)`.
- Money rules from Plan 1 hold: nothing beyond the brief fee is charged before the client's own Hold to approve. The
  owner never captures, and never places a hold.
- Alerts and Pushover payloads carry the alert kind, order number and plan only: no names, emails, phones or answers.
- Client-facing copy: brief fee and hold amounts always come from the order (`fee_cents`, `hold_cents`), never written
  in code. Founding prices are $15 fee, standard $19 (`settings.prices`).
- Screens fit 360×640 and 640×360 with no sideways scroll, 44 px targets, and reduced motion respected (the global
  rule in `theme.css`).
- Test commands:
  - functions: `deno test --config supabase/functions/deno.json --allow-read=supabase/functions supabase/functions`
  - db: `supabase test db`
  - client: `npm test -w apps/client && npm run e2e -w apps/client`
  - floor: `npm test -w apps/floor && npm run e2e -w apps/floor`
  - all: `npm run typecheck`
- Commits end with the session's attribution lines. Never commit to `main`.

## Review Focus

1. **The owner's session expires, or a non-owner signs in** (a stolen magic link to another invited user, an expired
   JWT): every owner function answers 401/403, and the Floor sends the owner back to the login screen without losing
   a brief they were typing. Tests: Task 5 (`requireOwner`) and Task 12 (draft brief kept in local storage).
2. **Send brief tapped twice, or on two devices at once:** the change counter goes up once, one email goes out, and
   the second tap gets `409 stale`. Test: Task 8, the `send_brief` pgTAP test with the same `expected_version`
   twice, and the owner-brief function test.
3. **A pasted brief with characters a PDF font lacks** (emoji, Chinese, smart quotes, a very long line or table):
   the PDF still builds, and the client's page shows the text intact. Test: Task 8, `briefPdf` with emoji, CJK, a
   2 000-character line, and a 40 000-character brief.
4. **The client's phone number typed in any common US way** ("(555) 123-4567", "555.123.4567", "+1 555 123 4567",
   "1-555-123-4567") normalises to `+15551234567`, and non-US numbers are refused. Test: Task 7, `normaliseUsPhone`.
5. **The client is in the middle of Confirm your card when the 3-day window closes:** the hourly job must not close an
   order whose new hold is already `requires_capture`. Test: Task 13, the hourly close guard reads the PaymentIntent.

---

### Task 1: Alerts and settings schema, the hourly cron, M-6 and N-2

**Files:**
- Create: `supabase/migrations/0013_owner_alerts.sql`
- Create: `supabase/tests/0013_owner_alerts.test.sql`
- Modify: `supabase/functions/_shared/db.ts` (interface, `createDb`, `createFakeDb`)

**Interfaces:**
- Produces, table `owner_alerts`:
  - `id bigserial pk`, `order_id uuid null references orders`, `kind text not null`, `dedupe_key text unique not null`
  - `priority smallint not null check (priority between -1 and 2)`, `title text not null`
  - `created_at timestamptz default now()`, `sent_at timestamptz`, `send_attempts int default 0`, `dismissed_at timestamptz`
  - RLS on, no policies.
- Produces, `settings` columns:
  - `sms_enabled boolean not null default false`
  - `key_dates jsonb not null default '[]'`: an array of `{key: string, label: string, expires: 'YYYY-MM-DD', doc: string}`. Seed the Supabase token (2027-03-07, `setup.md §3.6 and §8d`) and the Anthropic key (2027-12-07, `setup.md §7 and §8b`).
  - `alert_sounds jsonb not null default '{}'`
- Produces, SQL functions:
  - `add_owner_alert(p_order uuid, p_kind text, p_dedupe text, p_priority smallint, p_title text) returns bigint`: the new id, or null when the dedupe key exists.
  - `mark_alert_sent(p_id bigint)`
  - `note_alert_attempt(p_id bigint)`
  - `unsent_alerts() returns setof owner_alerts`: `sent_at is null`, `send_attempts < 5`, created within 2 days.
  - `dismiss_alerts(p_order uuid, p_kinds text[]) returns int`
  - `dismiss_alert(p_id bigint) returns boolean`
  - `invoke_hourly()`, the same shape as `invoke_daily` but reading Vault `hourly_url`.
  - Cron `ninthwindow-hourly` at `'41 * * * *'`.
- Produces, `Db` methods:
  - `addOwnerAlert(a: { orderId: string | null; kind: AlertKind; dedupeKey: string; priority: -1|0|1|2; title: string }): Promise<number | null>`
  - `markAlertSent(id: number): Promise<void>`
  - `noteAlertAttempt(id: number): Promise<void>`
  - `unsentAlerts(): Promise<OwnerAlertRow[]>`
  - `dismissAlerts(orderId: string, kinds: AlertKind[]): Promise<number>`
  - `dismissAlert(id: number): Promise<boolean>`
  - `getOwnerSettings(): Promise<OwnerSettings>`
  - `updateOwnerSettings(p: Partial<OwnerSettings>): Promise<void>`
- Produces, types in `db.ts`:
  - `AlertKind = 'new_order'|'approved'|'declined'|'brief_due'|'hold_ending'|'hold_lapsed'|'stuck'|'refund_needed'|'test'`
  - `OwnerAlertRow`
  - `OwnerSettings = { smsEnabled: boolean; keyDates: KeyDate[]; alertSounds: Partial<Record<AlertKind,string>>; briefHours: number }`
- M-6: drop `hold_pending` from the `orders.payment_state` CHECK.
- N-2: `flag_stuck_orders` gains reason `hold_orphaned` (an event `hold_orphaned` with `detail->>'cancelled' = 'false'`, once per order per UTC day). `StuckOrder.reason` gains `'hold_orphaned'`.

- [ ] **Step 1:** Write pgTAP tests in `0013_owner_alerts.test.sql`:
  - `add_owner_alert` twice with one dedupe key returns an id, then null;
  - `dismiss_alerts` only touches the given order and kinds;
  - `unsent_alerts` skips rows with `send_attempts = 5` and rows older than 2 days;
  - inserting `payment_state='hold_pending'` fails;
  - `flag_stuck_orders()` returns `hold_orphaned` once per day for a `cancelled:false` event, and nothing for `cancelled:true`;
  - anon and authenticated cannot execute any new function.
- [ ] **Step 2:** Run `supabase test db`. Expected: FAIL (functions missing).
- [ ] **Step 3:** Write `0013_owner_alerts.sql` with the above. `flag_stuck_orders` is replaced with `create or replace`, keeping its existing reasons.
- [ ] **Step 4:** Run `supabase test db`. Expected: PASS, including the 0010 tests.
- [ ] **Step 5:** Add the `Db` methods, with fakes that keep the same dedupe and filter rules. Run the functions tests. Expected: PASS.
- [ ] **Step 6:** Commit: "Owner alerts, owner settings, hourly cron; drop hold_pending; hold_orphaned is stuck".

### Task 2: Sending alerts (Pushover, then email)

**Files:**
- Create: `supabase/functions/_shared/alerts.ts`, `supabase/functions/_shared/alerts.test.ts`
- Modify: `supabase/functions/_shared/email.ts` (template `owner_alert_one`)

**Interfaces:**
- Consumes: Task 1 `Db` alert methods and `getOwnerSettings`.
- Produces:
  - `ALERT_STYLE: Record<AlertKind, { sound: string; priority: -1|0|1|2 }>`, with the spec §8 table as Pushover sounds:
    - `new_order`: `cashregister` / 0
    - `approved`: `magic` / 0
    - `declined`: `gamelan` / 0
    - `brief_due`, `hold_ending` and `hold_lapsed`: `climb` / 1
    - `stuck` and `refund_needed`: `siren` / 2
    - `test`: `pushover` / 0
  - `alertTitle(kind: AlertKind, o: { number: number; plan: string | null } | null, extra?: string): string`, for example `"New order #12 · 2 weeks"` and `"Hold ends in under a day · #12 · final brief, not approved"`.
  - `raiseAlert(deps: Deps, a: { orderId: string|null; kind: AlertKind; dedupeKey: string; order: {number:number; plan:string|null} | null; extra?: string }): Promise<'sent'|'emailed'|'duplicate'|'failed'>`: inserts through `addOwnerAlert` (null → `'duplicate'`), then delivers.
  - `deliverAlert(deps: Deps, row: OwnerAlertRow): Promise<'sent'|'emailed'|'failed'>`:
    - POST `https://api.pushover.net/1/messages.json` (form fields `token`, `user`, `title` "NinthWindow", `message` = row.title, `sound` from `settings.alert_sounds[kind] ?? ALERT_STYLE[kind].sound`, `priority`, `url` = `https://ninthwindow.app/floor/#order-<orderId>` or `#floor`, `url_title` "Open").
    - Priority 2 adds `retry=60` and `expire=3600`.
    - On a non-2xx or network error, send `owner_alert_one` (internal) to `OWNER_EMAIL`, and on success return `'emailed'`.
    - `markAlertSent` on either success, `noteAlertAttempt` on failure.
  - `RESOLVED_BY: Record<'brief_sent'|'approved'|'declined'|'closed'|'hold_confirmed', AlertKind[]>`:
    - `brief_sent`: `['new_order','brief_due']`
    - `approved`, `declined` and `closed`: `['new_order','brief_due','hold_ending','hold_lapsed']`
    - `hold_confirmed`: `['hold_ending','hold_lapsed']`

- [ ] **Step 1:** Write `alerts.test.ts`:
  - `raiseAlert` posts the exact form fields (assert `sound=cashregister`, `priority=0`, the url ends `#order-<id>`, and the message has no client name);
  - priority 2 carries `retry=60&expire=3600`;
  - a Pushover 500 sends one Resend email to `OWNER_EMAIL` and returns `'emailed'`;
  - both failing returns `'failed'` and notes an attempt;
  - the same dedupe key twice returns `'duplicate'` with one fetch;
  - an `alert_sounds` override changes the sound.
- [ ] **Step 2:** Run the functions tests. Expected: FAIL.
- [ ] **Step 3:** Implement the module and the `owner_alert_one` template (subject `NinthWindow: <title>`, one line, internal).
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: "Owner alerts through Pushover with email fallback".

### Task 3: Raise alerts where things happen; the hourly job

**Files:**
- Modify: `supabase/functions/stripe-webhook/index.ts` (+ test), `order-approve/index.ts` (+ test), `order-decline/index.ts` (+ test), `daily/index.ts` (+ test)
- Create: `supabase/functions/hourly/index.ts`, `supabase/functions/hourly/index.test.ts`
- Modify: `supabase/functions/_shared/db.ts`
- Create: `supabase/migrations/0014_hourly.sql`, `supabase/tests/0014_hourly.test.sql`

**Interfaces:**
- Consumes: Task 2 `raiseAlert`, `deliverAlert`, `RESOLVED_BY`.
- Produces, SQL and `Db`:
  - `briefs_due_soon(p_hours int) returns table(id uuid, number int, plan text)`: stage `submitted`, paid, `created_at + brief_hours < now() + p_hours`. Maps to `Db.briefsDueSoon(hours: number)`.
  - `holds_ending_soon() returns table(id, number, plan, final boolean)`: held, stage submitted/brief, ends within 24 h. Maps to `Db.holdsEndingSoon()`.
  - `alertable_events(p_since timestamptz) returns table(event_id bigint, order_id uuid, number int, plan text, kind text)`. It covers kinds `stuck_fee_paid`, `stuck_order_email`, `stuck_hold_orphaned`, `checkout_rejected`, `duplicate_payment`, `release_failed`, `release_failed_captured`, `capture_unexpected` and `hold_needs_owner`, from the last 2 days. Maps to `Db.alertableEvents()`.
- Raise points:
  - Webhook, order created: `new_order`, dedupe `new_order:<orderId>`.
  - Every `completeApprove` success (webhook and order-approve): `approved`, dedupe `approved:<orderId>`, then `dismissAlerts(order, RESOLVED_BY.approved)`.
  - order-decline success: `declined`, dedupe `declined:<orderId>`, then dismiss.
  - Alert failures never change a function's answer (catch, log `alert_failed`).
- The hourly function (POST, `x-cron-secret` = `DAILY_CRON_SECRET`, the same check as daily, with `secretMatches` moved to `_shared/cron.ts`) runs these steps:
  - `briefDue`: `brief_due:<orderId>` for briefs due within 12 h.
  - `holdEnding`: `hold_ending:<orderId>:<hold_expires_at>`, with extra "final brief, not approved" when `final`.
  - `events`: `stuck` or `refund_needed` per event, dedupe `event:<event_id>`. `checkout_rejected`, `duplicate_payment` and `release_failed_captured` map to `refund_needed`; the rest map to `stuck`.
  - `retry`: `deliverAlert` for each of `unsentAlerts()`.
  - The answer is `{ ok, steps }` with counts only.
- The daily `stuck` step keeps writing events. Its owner email is replaced by the hourly `events` step, which repeats once a day because the stuck events are written once per day.

- [ ] **Step 1:** Write the tests:
  - webhook: a created order raises one `new_order` alert;
  - a replayed event raises none (fake Db has the dedupe);
  - order-approve and order-decline raise and dismiss;
  - a failing Pushover and email still returns 200;
  - hourly answers 401 without the secret;
  - each hourly step raises the right kind with the right dedupe key;
  - a second hourly run raises nothing new;
  - the daily response no longer sends `owner_alert`;
  - pgTAP for the three SQL functions, including the 72 h boundary using `brief_hours`.
- [ ] **Step 2:** Run the functions and db tests. Expected: FAIL.
- [ ] **Step 3:** Implement `0014_hourly.sql`, the `Db` methods, `_shared/cron.ts`, the hourly function and the raise points.
- [ ] **Step 4:** Run the functions and db tests. Expected: PASS.
- [ ] **Step 5:** Add `hourly` to `.github/workflows/deploy-supabase.yml`'s function list, mirroring `daily` (no JWT verify). Add the Vault `hourly_url` step to `docs/setup.md`.
- [ ] **Step 6:** Commit: "Alerts for new, approved, declined, due, ending and stuck orders; hourly job".

### Task 4: Health check, Pushover and uptime setup

**Files:**
- Create: `supabase/functions/health/index.ts`, `supabase/functions/health/index.test.ts`
- Modify: `.github/workflows/deploy-supabase.yml`, `docs/setup.md` (new §12 "Business app")

**Interfaces:**
- Produces: `GET /health` → `200 {ok:true}` when `db.ping()` works, `503 {ok:false}` otherwise. Rate limit 120/min per IP. No CORS needed.
- `setup.md §12` has these numbered steps:
  1. Pushover: install the app, make the "NinthWindow" application, and set the `PUSHOVER_*` secrets. Note the one-off price.
  2. An uptime checker that checks `https://ninthwindow.app/`, `https://ninthwindow.app/floor/` and the `health` URL every 5 minutes. It alerts Pushover at emergency priority and sends the all-clear. Pick a checker whose free plan integrates with Pushover, and write its exact steps. Verify this at build time and name it in decisions.md.
  3. A Gmail filter that labels mail to team@ as "NinthWindow · client mail".

- [ ] **Step 1:** Write tests: 200 when the ping works, 503 when it throws, 429 over the limit.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement the function, the deploy entry and the setup steps.
- [ ] **Step 4:** Run them. Expected: PASS.
- [ ] **Step 5:** Commit: "Health check and alert setup steps".

### Task 5: Owner sign-in, server side

**Files:**
- Create: `supabase/functions/_shared/owner.ts`, `supabase/functions/_shared/owner.test.ts`
- Create: `supabase/functions/owner-login-link/index.ts` (+ test)
- Modify: `supabase/functions/_shared/http.ts` (nothing to change if `authorization` is already allowed; verify)
- Modify: `docs/setup.md §12` (invite the owner, set `OWNER_USER_ID`)

**Interfaces:**
- Produces:
  - `requireOwner(deps: Deps, req: Request, origin: string|null): Promise<{ userId: string } | Response>`:
    - reads `Authorization: Bearer <jwt>` and calls `GET ${SUPABASE_URL}/auth/v1/user` (headers `authorization`, `apikey: SUPABASE_ANON_KEY`);
    - 401 `{error:'signed_out'}` when the header is missing or Supabase says not valid;
    - 403 `{error:'not_owner'}` when the user id is not `OWNER_USER_ID`;
    - 500 when `OWNER_USER_ID` is unset;
    - rate limit 120/min per user id.
  - The function `owner-login-link`, `POST {}`:
    - rate limit 3 per 10 minutes per IP and 6 per hour globally (key `ownerlink:all`);
    - calls `POST ${SUPABASE_URL}/auth/v1/otp` with `{ email: OWNER_EMAIL, create_user: false, options: { email_redirect_to: 'https://ninthwindow.app/floor/' } }` and the anon key;
    - always answers `200 {sent:true}`, so a stranger learns nothing;
    - logs `owner_link_failed` on errors.
- Decision (spec §2 left to the builder): use **Supabase Auth's passkeys (beta)**, the `auth.passkey` API in `@supabase/supabase-js` with its experimental flag, pinned to an exact version in `apps/floor/package.json`. The email link is the recovery path. Record this in `docs/decisions.md` with the beta caveat. If the beta API cannot be enabled on the project, stop and tell the controller (the fallback is a WebAuthn edge function, which is a plan change).

- [ ] **Step 1:** Write tests: no header → 401; Supabase 401 → 401; another user id → 403; the owner → `{userId}`; and owner-login-link always 200, posts only `OWNER_EMAIL` whatever the body holds, and answers 429 over the limits.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement both, add the deploy entry for `owner-login-link`, and write the setup steps: invite the owner's email in Supabase Auth, copy the user id into `OWNER_USER_ID`, turn on passkeys in Auth settings, and add `https://ninthwindow.app/floor/` to the redirect URLs.
- [ ] **Step 4:** Run them. Expected: PASS.
- [ ] **Step 5:** Commit: "Owner-only sign-in checks and recovery link".

### Task 6: A safe Markdown subset, shared

**Files:**
- Create: `packages/shared/src/markdown.ts`, `packages/shared/src/markdown.test.ts`; export it from `packages/shared/src/index.ts`
- Create: `supabase/functions/_shared/markdown.ts` (a verbatim copy, like `questions.ts`); add it to the existing drift test (`pins.test.ts` or the drift test the copies already use)

**Interfaces:**
- Produces:
  - `type MdInline = { text: string; bold?: boolean; italic?: boolean }`
  - `type MdBlock = { t: 'h'; level: 1|2|3; inl: MdInline[] } | { t: 'p'; inl: MdInline[] } | { t: 'ul' | 'ol'; items: MdInline[][] } | { t: 'hr' }`
  - `parseMarkdown(src: string): MdBlock[]`:
    - handles `#` to `###`, paragraphs, `-`/`*`/`1.` lists, `---`, `**bold**`, `*italic*` and `_italic_`;
    - everything else, raw HTML and links included, stays as literal text;
    - input is cut at 60 000 characters.
  - `MAX_BRIEF_CHARS = 60000`

- [ ] **Step 1:** Write tests: each construct; `<script>` stays as text; an unclosed `**` stays as text; CRLF line endings; 60 001 characters are cut; an empty input gives `[]`.
- [ ] **Step 2:** Run `npm test -w packages/shared`. Expected: FAIL.
- [ ] **Step 3:** Implement it, copy it into `_shared`, and register the drift check.
- [ ] **Step 4:** Run the shared tests and the functions tests. Expected: PASS.
- [ ] **Step 5:** Commit: "Shared safe Markdown parser for briefs".

### Task 7: Texts to clients (opt-in at checkout)

**Files:**
- Create: `supabase/migrations/0015_sms.sql`, `supabase/tests/0015_sms.test.sql`
- Create: `supabase/functions/_shared/sms.ts`, `supabase/functions/_shared/sms.test.ts`
- Create: `packages/shared/src/phone.ts`, `packages/shared/src/phone.test.ts`, plus a `_shared/phone.ts` copy in the drift test
- Modify: `supabase/functions/checkout/index.ts` (+ test), `prices/index.ts` (+ test), `_shared/db.ts`
- Modify: `apps/client/src/screens/Plan.tsx`, `apps/client/src/api.ts`, `apps/client/e2e/summary-pay.spec.ts`

**Interfaces:**
- Produces, columns:
  - `drafts` and `orders`: `phone text`, `sms_consent_at timestamptz`, `sms_consent_version text`
  - `orders` only: `sms_opted_out_at timestamptz`
  - `create_order_from_checkout` copies the three draft columns onto the order.
- Produces:
  - `normaliseUsPhone(raw: string): string | null`: E.164 `+1XXXXXXXXXX`; it accepts 10 digits, or 11 starting with 1, with any spaces, dots, dashes or brackets, and refuses anything else.
  - `SMS_CONSENT_V1 = 'Order updates only, never marketing. Msg & data rates may apply. Reply STOP to opt out.'` and `SMS_CONSENT_VERSION = 'v1'`.
- Produces, checkout: an optional body `phone?: string; smsConsent?: boolean`:
  - only when `settings.sms_enabled`, `smsConsent === true` and `normaliseUsPhone` passes are they stored on the draft;
  - a bad phone gives 400 `bad_phone`;
  - a phone sent while texts are off is ignored.
- Produces, prices: the answer gains `smsEnabled: boolean`.
- Produces, `sendText(deps: Deps, o: { orderId: string; phone: string|null; consentAt: string|null; optedOutAt: string|null }, body: string): Promise<'sent'|'skipped'|'opted_out'|'failed'>`:
  - skipped when texts are off, there is no phone or consent, or the client has opted out;
  - POST `https://api.twilio.com/2010-04-01/Accounts/<SID>/Messages.json` with basic auth and form `To`, `From`, `Body`;
  - Twilio error code 21610 → `Db.markSmsOptedOut(orderId)` and `'opted_out'`;
  - every outcome writes an event `sms_<outcome>` with no phone or body.
- Produces, `textBody(kind: 'brief_ready'|'brief_updated'|'hold_lapsed', link: string): string`:
  - `brief_ready`: "NinthWindow: your brief is ready. Read and approve it here: <link>"
  - `brief_updated`: "NinthWindow: your brief was updated. Read it here: <link>"
  - `hold_lapsed`: "NinthWindow: your card hold ran out. Confirm your card to keep your order: <link>"
- Client: on Plan, when `prices.smsEnabled`:
  - below email, an unticked checkbox "Text me order updates (optional)";
  - ticking it shows a "Mobile number (US)" field (`type="tel"`, `autoComplete="tel"`) and the consent line `SMS_CONSENT_V1`;
  - a bad number shows "Check the mobile number." and focuses the field;
  - when the setting is off, nothing shows.

- [ ] **Step 1:** Write the tests:
  - `normaliseUsPhone` with the Review Focus 4 inputs, plus `+44 20 7946 0958` → null and `555-1234` → null;
  - checkout stores the phone only when consent is ticked and texts are on;
  - checkout gives `bad_phone`;
  - prices includes `smsEnabled`;
  - `sendText` skip cases, the Twilio form, 21610 → opted out, 500 → failed;
  - pgTAP: the columns are copied onto the order;
  - e2e: the box is hidden when `smsEnabled:false`; visible, ticked and sent in the checkout body when true; a bad number shows the error.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement the migration, the phone helper, `sms.ts`, checkout, prices and Plan.tsx.
- [ ] **Step 4:** Run the functions, db, client and e2e tests. Expected: PASS.
- [ ] **Step 5:** Add the Twilio steps to `setup.md §12`: account, toll-free number, verification, secrets, then switch on in Settings. Commit: "Optional order-update texts, off until Twilio approves".

### Task 8: Briefs: versions, PDF, send and update

**Files:**
- Create: `supabase/migrations/0016_briefs.sql`, `supabase/tests/0016_briefs.test.sql`
- Create: `supabase/functions/_shared/briefPdf.ts`, `supabase/functions/_shared/briefPdf.test.ts`
- Create: `supabase/functions/owner-brief/index.ts` (+ test)
- Modify: `supabase/functions/_shared/email.ts` (+ test), `_shared/db.ts`, `deno.json` (pin `npm:pdf-lib@1.17.1`)

**Interfaces:**
- Produces, table `briefs`:
  - `id bigserial`, `order_id uuid not null`, `version int not null`, unique `(order_id, version)`
  - `markdown text`, `pdf_path text not null`, `counted boolean not null`, `created_at timestamptz default now()`
  - RLS on, no policies.
- Produces, `orders` columns: `brief_version int not null default 0` and `brief_changes int not null default 0`. `brief_path` keeps pointing at the current PDF.
- Produces, `send_brief(p_order uuid, p_expected_version int, p_markdown text, p_pdf_path text, p_force boolean) returns table(outcome text, version int, changes int)`. It locks the row first, then:
  - `version <> expected` → `stale`;
  - stage not in (submitted, brief) → `wrong_stage`;
  - payment_state not in (held, hold_failed, hold_expired) → `not_paid`;
  - at version 0: stage → brief, `brief_sent` event, outcome `sent`;
  - else, when changes < 3: changes + 1, `counted=true`, `brief_updated` event, outcome `updated`;
  - else, when `p_force`: no count, `brief_updated` with `extra:true`, outcome `updated`;
  - otherwise `limit`.
  - It inserts the `briefs` row and sets `brief_path` and `brief_version`.
- Produces: `Db.sendBrief(...)` and `Db.listBriefs(orderId)`.
- Produces: `briefPdf(md: string, meta: { number: number; firstName: string|null; date: string }): Promise<Uint8Array>`:
  - pdf-lib, Helvetica, Letter size, 54 pt margins, word wrap, page breaks;
  - the header reads "NinthWindow · Brief for order #N";
  - characters outside WinAnsi are replaced with `?` in the PDF only.
- Produces, the function `owner-brief`, `POST { orderId: string; expectedVersion: number; markdown?: string; pdfBase64?: string; force?: boolean }`:
  1. `requireOwner`.
  2. Exactly one of `markdown` (1..`MAX_BRIEF_CHARS`) or `pdfBase64` (up to 8 MB decoded, must start with `%PDF-`); otherwise 400.
  3. Upload to `briefs/<orderId>/v<expectedVersion+1>.pdf`, using `x-upsert: true`, so a retry overwrites the same version.
  4. `sendBrief`; then:
     - `stale` → 409 `{error:'stale', version}`;
     - `limit` → 409 `{error:'limit'}`;
     - `wrong_stage` and `not_paid` → 409.
  5. On `sent` or `updated`: an email (`brief_ready` or `brief_updated`) to the client with the PDF attached, then `sendText`, then `dismissAlerts(RESOLVED_BY.brief_sent)`. An email or text failure is logged and reported as `{emailed:false}`, never a 500.
  6. Answer `{ outcome, version, changes, emailed, texted }`.
- Produces, `sendEmail` gains `attachments?: { filename: string; content: Uint8Array }[]` in `opts`, sent as base64 to Resend.
- Produces, templates:
  - `brief_ready`: subject "Your NinthWindow brief is ready", the order number, the approve-by date (var `date`), "<n> of 3 brief changes left", "Want something changed? Just reply to this email.", the CTA "Read and approve your brief", and the attachment `NinthWindow-brief-<number>.pdf`.
  - `brief_updated`: subject "Your NinthWindow brief was updated". The same lines, or when `changes = 3` the spec §6 final wording: "This is your final brief. Approve it, and small tweaks can still happen in your build rounds. Or decline, and you keep the brief."
  - When the order's hold is `hold_expired`, both templates add "Your card hold ran out. Confirm your card on your order page to keep your order." (Task 13 opens the window.)

- [ ] **Step 1:** Write the tests:
  - pgTAP `send_brief`: first send, three updates, `limit`, `force`, `stale` for a repeated `expected_version` (Review Focus 2), `wrong_stage`, `not_paid`;
  - `briefPdf` with emoji, CJK, a 2 000-character line and a 40 000-character brief (Review Focus 3), giving a valid `%PDF-` with at least 1 page;
  - owner-brief: 401/403 through `requireOwner`; the path and upsert; the email has the attachment and the right template; a text is sent when consented; a Resend failure gives `emailed:false` and 200; a second identical call gives `stale`; a non-PDF upload gives 400;
  - email tests for both templates and the final wording.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement the migration, the PDF, the function and the email changes. Add the deploy entry.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: "Send and update briefs: versions, 3 changes, PDF copy, email and text".

### Task 9: The brief on the client's order page

**Files:**
- Modify: `supabase/functions/order-view/index.ts` (+ test), `apps/client/src/api.ts`, `apps/client/src/screens/Order.tsx`, `apps/client/src/theme.css`
- Create: `apps/client/src/ui/Markdown.tsx`, `apps/client/src/ui/Markdown.test.tsx`
- Modify: `apps/client/e2e/order.spec.ts`

**Interfaces:**
- Consumes: Task 6 `parseMarkdown`; Task 8 columns.
- Produces, the order-view answer gains:
  - `brief?: { markdown: string | null; pdfUrl: string }`: the current version; `pdfUrl` is the existing 10-minute signed URL. This replaces `briefUrl`, which is kept for one release for cached pages.
  - `briefChanges: number`, `briefChangesMax: 3`.
- Produces: `<Markdown blocks={MdBlock[]} />`, which renders blocks as `h3`/`h4`/`h5`, `p`, `ul`, `ol`, `hr` and `strong`/`em`. It renders text nodes only and never uses `dangerouslySetInnerHTML`.
- Order page at stage brief, in this order:
  - the brief text (or "Read your brief" when there is a PDF only);
  - "Download a copy" (the PDF);
  - the line "`<3-changes>` of 3 brief changes left · Approve by `<hold_expires_at, 'Thu 10 Dec'>`";
  - "Want something changed? Reply to the brief email.";
  - at 3 changes, the final wording in place of the last two lines;
  - Hold to approve and Decline, unchanged.

- [ ] **Step 1:** Write the tests:
  - Markdown component: `<b>` stays text, lists render;
  - order-view: the brief markdown, `pdfUrl` and the counts;
  - e2e: a mocked order at stage brief with markdown shows the heading, "2 of 3 brief changes left · Approve by"; changes 3 shows "This is your final brief."; PDF only shows the "Read your brief" link; no sideways scroll.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: "Client order page shows the brief, changes left and approve-by".

### Task 10: Owner data functions

**Files:**
- Create: `supabase/functions/owner-floor/`, `owner-order/`, `owner-close/`, `owner-alerts/` and `owner-settings/`, each with `index.ts` and `index.test.ts`
- Create: `supabase/migrations/0017_owner_reads.sql`, `supabase/tests/0017_owner_reads.test.sql`
- Modify: `supabase/functions/_shared/db.ts`, `.github/workflows/deploy-supabase.yml`

**Interfaces** (every one starts with `requireOwner`):
- `owner-floor`, `GET`, returns:
  ```
  {
    briefsOwed: number,
    nextDue: { orderId, number, firstName, dueAt } | null,
    line: { submitted, brief, approved, declined },
    needsYou: { id, kind, orderId, number, title, createdAt, priority }[],   // undismissed alerts, priority desc then newest
    keys: { key, label, expires, doc, daysLeft }[]                          // only those within 5 days or past
  }
  ```
- `owner-order`, `POST { orderId, reveal?: boolean }`, returns:
  ```
  {
    order: { id, number, firstName, plan, stage, paymentState, feeCents, holdCents, holdExpiresAt,
             createdAt, dueAt, briefVersion, briefChanges, secondChanceUntil },
    summary, refLinks, photos: { url }[],            // 5-minute signed URLs from the uploads bucket
    briefs: { version, markdown, pdfUrl, counted, createdAt }[],
    timeline: { kind, at, text }[],                  // plain words from timelineText(kind, detail)
    contact?: { email, phone }                       // only when reveal; writes event contact_revealed
  }
  ```
  `POST { list: true, stage?: Stage }` returns the order list instead (number, firstName, plan, stage, paymentState and next deadline; newest first; at most 200).
- `owner-close`, `POST { orderId }`: SQL `close_for_client(order)`. It runs the same claim as `claim_decline`, with the event `order_closed_by_owner`, then cancels the hold exactly as order-decline does. The shared code moves into `_shared/release.ts` as `releaseHold(deps, orderId, claim)`, and order-decline uses it too. It then dismisses with `RESOLVED_BY.closed`.
- `owner-alerts`, `POST { dismiss: id }` → `dismissAlert`. `POST { test: AlertKind }` → `raiseAlert` with kind `test`, title "Test: <kind>", that kind's sound and dedupe `test:<now ms>`.
- `owner-settings`:
  - `GET` → `OwnerSettings`;
  - `POST Partial<OwnerSettings>` validates:
    - `keyDates`: at most 10, ISO dates, labels of at most 60 characters, `doc` of at most 120;
    - sounds: from the Pushover built-in list in `alerts.ts`;
    - `briefHours`: 24..168;
    - `smsEnabled`: may be switched on only when the `TWILIO_*` secrets exist (else 409 `sms_not_configured`).
- `timelineText(kind: string, detail: Record<string, unknown>): string | null` in `_shared/timeline.ts`:
  - covers `order_created`, `hold_placed`/`held`, `brief_sent`, `brief_updated` ("Brief changed (n of 3)" or "Brief updated (extra)"), `approved`, `order_declined`, `order_closed_by_owner`, `hold_expired`, `hold_lapsed_notified`, `brief_only`, `sms_*`, `contact_revealed` and the stuck kinds;
  - unknown kinds → null (hidden).

- [ ] **Step 1:** Write the tests:
  - each function rejects non-owners;
  - the floor counts and needsYou ordering;
  - keys within 5 days only;
  - owner-order without `reveal` has no `contact` key in the JSON at all;
  - `reveal` writes the event;
  - photo URLs are signed for paths under `orders/<id>/` only;
  - owner-close releases like decline (shared tests for `releaseHold`);
  - settings validation and `sms_not_configured`;
  - pgTAP `close_for_client`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement, including the refactor of order-decline onto `releaseHold`, with its existing tests still green.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: "Owner functions: floor, orders, close, alerts, settings".

### Task 11: The Floor app shell: build, deploy, icon, sign-in, Dev tools

**Files:**
- Create in `apps/floor/`:
  - `package.json`, `index.html`, `vite.config.ts`, `tsconfig.json`, `tsconfig.e2e.json`, `vitest.config.ts`, `playwright.config.ts`
  - `public/icons/*`
  - `src/main.tsx`, `src/App.tsx`, `src/api.ts`, `src/auth.ts`, `src/router.ts`
  - `src/screens/SignIn.tsx`
  - `e2e/shell.spec.ts`
- Create: `scripts/icons/floor-icon.mjs` (Playwright render, as the pearl icons were made)
- Modify: `apps/client/src/lib/site.ts` (+ test), `apps/client/src/lib/csp.ts` (+ test), `.github/workflows/deploy-client.yml`, `.github/workflows/ci.yml`

**Interfaces:**
- Path aliases in floor's vite and tsconfig:
  - `@nw/ui/*` → `../client/src/ui/*`
  - `@nw/devtools/*` → `../client/src/devtools/*`
  - `@nw/theme.css` → `../client/src/theme.css`
  - `@nw/lib/*` → `../client/src/lib/*`

  The floor imports the client's `Pill`, `Key`, `Card`, `Sheet`, `Belt`, `Cube` and `HoldButton`, and the theme. It does not copy them.
- `siteFor` gains a second parameter, `app: 'client' | 'floor'`. For the floor it returns:
  - name "NinthWindow Floor", short name "Floor", id and scope `/floor/`;
  - the public site's `navigateFallbackDenylist` becomes `[/^\/dev(\/|$)/, /^\/floor(\/|$)/]`.
- `contentSecurityPolicy(env, { dev, app })`: for the floor, `connect-src` adds `<Supabase origin>` (auth) and `https://api.github.com` (always), and `img-src` adds `<Supabase origin>`. The client's policy stays the same.
- Icon: the pearl cube geometry from `ui/Cube.tsx`, shaded in ink (`#15171a` faces, graphite highlights, one mint pane as on the pearl), on a white tile (`#ffffff`). It's rendered by `scripts/icons/floor-icon.mjs` to `icon.svg`, `icon-192.png`, `icon-512.png`, `maskable-512.png` (cube inside the 80% safe zone) and `apple-touch-icon.png` (180).
- `auth.ts`:
  - `supabase = createClient(VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, { auth: { persistSession: true, storageKey: 'nw-floor-auth' }, ...passkey beta flag })`;
  - `signInWithPasskey(): Promise<void>`;
  - `registerPasskey(): Promise<void>`, offered once after an email-link sign-in, when the account has no passkey;
  - `emailMeALink(): Promise<void>` (owner-login-link);
  - `signOut()`;
  - `useSession()`, a zustand hook.
- `api.ts`: `ownerFetch(path: string, init?: RequestInit)`, which adds the bearer token. On 401 or 403 it signs out and routes to SignIn (Review Focus 1).
- Routes: `#floor` (default), `#orders`, `#order-<id>`, `#settings`.
- Sign-in screen:
  - the wordmark;
  - "Sign in with your fingerprint" (Pill, dark);
  - "Email me a login link" (Key), which then reads "Check your email.";
  - errors in plain words.
- Dev tools panel: always mounted. The floor has its own probe (route, orderId) and its own `reviews.json` (empty).
- Deploy: build the floor with `NW_BASE=/floor/` into `apps/floor/dist`, copy it to `dist-pages/floor`, and `test -f dist-pages/floor/index.html`. CI runs the floor's unit and e2e tests.

- [ ] **Step 1:** Write the tests:
  - `siteFor('/floor/','floor')` gives the manifest and the denylist;
  - the floor CSP has `api.github.com`, the client CSP still has none;
  - e2e shell: signed out → SignIn; a mocked passkey success → Floor route; a 401 from any owner call returns to SignIn; the Dev tools tab is visible; the manifest name is "NinthWindow Floor"; no sideways scroll at both sizes.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement and render the icons. Screenshot the icon at 512 for the owner (`docs/spec/shots/floor-icon.png`).
- [ ] **Step 4:** Run the tests, and `npm run build -w apps/floor`. Expected: PASS. Then grep the client's `dist-pages` to confirm it still has no `api.github.com`.
- [ ] **Step 5:** Commit: "Floor app shell at /floor/: sign-in, icon, Dev tools, deploy".

### Task 12: Floor screens: Floor, Orders, Order, Settings

**Files:**
- Create in `apps/floor/src/screens/`: `Floor.tsx`, `Orders.tsx`, `Order.tsx`, `BriefComposer.tsx`, `Settings.tsx`
- Create in `apps/floor/src/`: `copyForClaude.ts` (+ `copyForClaude.test.ts`), `floor.css`
- Create: `apps/floor/e2e/floor.spec.ts`, `apps/floor/e2e/order.spec.ts`

**Interfaces:**
- Consumes: Task 10 answers; Task 8 `owner-brief`; Task 6 `parseMarkdown` and the client's `<Markdown>` (alias `@nw/ui/Markdown`).
- **Floor** (as `docs/spec/shots/floor.jpg`):
  - "Briefs owed" dark card with an 8-segment meter (lit = owed, amber when due within 12 h) and "Next due: <first name> · #<n> in <h> h";
  - "On the line" with New, Brief and Approved, and "Declined n" in small print;
  - "Needs you" rows (status light: mint normal, amber high, red emergency) that open the order, plus a Done key on `stuck`/`refund_needed`/key rows;
  - the bottom bar with Floor and Orders only, and Settings on a gear at the top right.
- **Orders**: a plain list with a stage filter (All, New, Brief, Approved, Declined).
- **Order**:
  - the client's `<Belt>`, the header, the payment line "<fee> paid · <hold> held · approve by <date>" (or the problem in words);
  - the cards, photos (grid, tap to open full size) and links;
  - **Copy for Claude**;
  - **Save photos** (downloads each signed URL as `order-<n>-photo-<i>.jpg`);
  - the BriefComposer;
  - Contact client (reveal, then `mailto:`, `tel:` and `sms:` links);
  - Close for the client (a HoldButton with the confirm text "Close this order? The hold is released and they keep the brief.");
  - the timeline.
- `copyForClaude(o: OwnerOrder): string` gives Markdown:
  ```
  # Order #<n> · <plan name>
  ## What they asked for
  ### <card.title>
  <card.text>
  > Client note: <card.note>
  ## Links
  - <url> — <note>
  ## Photos
  <n> photo(s): saved separately.
  ```
  When a brief exists, add a last line "Brief: version <v>, <changes> of 3 changes used." Plan names come from `@ninthwindow/shared` pricing labels.
- **BriefComposer**:
  - two tabs: "Paste text" (textarea, live `<Markdown>` preview, character count against `MAX_BRIEF_CHARS`) and "Upload PDF" (a file input, `accept="application/pdf"`, at most 8 MB);
  - the draft text persists in `localStorage` key `nw-floor-brief-<orderId>` until sent (Review Focus 1);
  - the button is **Send brief** at version 0 and **Send updated brief (uses 1 of 3)** after;
  - when changes = 3, the button reads "Send updated brief (beyond the 3 changes)" and asks for a confirm first, then sends `force:true`;
  - `stale` reloads the order and says "This brief changed on another device. Check it and send again.";
  - success shows "Sent. Emailed ✓ · Texted ✓/—".
- **Settings**:
  - Alerts: one row per kind, with a sound select (Pushover built-ins) and a **Test** key;
  - Key dates: rows of label, date and a doc link, with add, edit and remove;
  - "Brief promise (hours)";
  - "Texts to clients" switch, with the note "Switch on once Twilio has approved your number.";
  - Sign out.

- [ ] **Step 1:** Write the tests:
  - `copyForClaude` gives the exact text for a fixture order (with note, links and 0 photos);
  - e2e with all owner functions mocked:
    - the Floor shows the counts and needs-you order; Done dismisses;
    - the Orders filter works;
    - Order: Copy for Claude puts the text on the clipboard (grant permissions); Contact shows only after the tap;
    - composer: preview renders; Send posts `{orderId, expectedVersion:0, markdown}`; the third-change state shows "beyond the 3 changes" and a confirm; `stale` shows the message and reloads;
    - the draft survives a reload and a forced 401 → sign-in → back;
    - Settings Test posts `{test:'new_order'}`;
    - no sideways scroll at both sizes on every screen.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement the screens, in the design brief's look and the Floor mockup.
- [ ] **Step 4:** Run the floor tests and typecheck. Expected: PASS. Take screenshots for the owner at deviceScaleFactor 2: `docs/spec/shots/plan2-floor.png`, `plan2-order.png`, `plan2-settings.png`.
- [ ] **Step 5:** Commit: "Floor screens: floor, orders, order with brief composer, settings".

### Task 13: One second chance when a hold lapses

**Files:**
- Create: `supabase/migrations/0018_second_chance.sql`, `supabase/tests/0018_second_chance.test.sql`
- Modify:
  - `supabase/functions/stripe-webhook/index.ts` (+ test), `hold-confirm/index.ts` (+ test), `hourly/index.ts` (+ test), `owner-brief/index.ts` (+ test)
  - `_shared/email.ts` (+ test), `_shared/db.ts`
  - `apps/client/src/screens/Order.tsx`, `apps/client/src/api.ts`, `apps/client/e2e/order.spec.ts`

**Interfaces:**
- Produces, `orders` columns: `second_chance_until timestamptz` and `second_chance_used boolean not null default false`.
- Produces, SQL:
  - `open_second_chance(p_order) returns timestamptz`:
    - only when stage = brief, payment_state = hold_expired, and the window has never been opened;
    - sets `until = now() + 3 days` and writes `hold_lapsed_notified`;
    - returns null otherwise.
  - `start_second_chance_hold(p_order, p_intent text) returns boolean`:
    - only while `now() < until`, `not used` and `hold_expired`;
    - sets used, `hold_intent = p_intent`, `payment_state = 'hold_failed'`, and the event `second_chance_hold`.
  - `close_brief_only(p_order) returns boolean`:
    - stage brief, `until < now()`, `payment_state in ('hold_expired','hold_failed')`;
    - stage → declined, event `brief_only`.
  - `lapsed_second_chances() returns table(id, number, plan, hold_intent)`.
- The webhook's `payment_intent.canceled` → `hold_expired`, for an order at stage brief that isn't declined:
  - `openSecondChance`;
  - when it opened: email `hold_lapsed` (CTA "Confirm your card", the order link), `sendText(hold_lapsed)`, and `raiseAlert('hold_lapsed', dedupe hold_lapsed:<orderId>)`.
- owner-brief at version 0 on a `hold_expired` order calls `openSecondChance` after sending (spec §13, stage submitted rule).
- `hold-confirm`, extended to `hold_expired`:
  - while the window is open and the chance is unused, it creates a PaymentIntent with `amount = hold_cents`, `currency usd`, `customer`, `payment_method = stripe_payment_method`, `capture_method manual`, `payment_method_types[] card` and `metadata {orderId, kind:'hold'}`, unconfirmed, with Idempotency-Key `rehold-<orderId>`;
  - then `startSecondChanceHold`, and answers `{clientSecret, paymentMethod}`;
  - the client's existing Confirm your card flow finishes it;
  - the webhook's existing `amount_capturable_updated` moves `hold_failed` → `held` and sets the new `hold_expires_at`, then dismisses `RESOLVED_BY.hold_confirmed`.
- The hourly step `secondChance`, for each `lapsedSecondChances()`:
  - when `hold_intent` exists, retrieve it; if `requires_capture`, skip (Review Focus 5), otherwise cancel it (key `cancel-<pi>-brief-only`);
  - then `closeBriefOnly`, the email `brief_only_closed` ("Your order is closed. Your brief is yours to keep. You can start a new order any time."), and `dismissAlerts(RESOLVED_BY.closed)`.
- Client order page:
  - `hold_expired` with the window open: "Your card hold ran out — confirm your card to keep your order. Do this by <until>." and **Confirm your card**;
  - stage declined with a `brief_only` event (order-view gains `closedBriefOnly: boolean`): "This order is closed. Your brief is yours to keep." with the brief still readable.

- [ ] **Step 1:** Write the tests:
  - pgTAP for all four functions: once only, the window, guards;
  - webhook: a cancel at stage brief opens the chance, sends the email, the text and the alert once (a replay sends nothing);
  - hold-confirm: creates the PI with the exact params and key; refuses a used or closed chance (409);
  - hourly: closes the lapsed order and cancels the unconfirmed PI; skips `requires_capture` (Review Focus 5); sends `brief_only_closed`;
  - e2e: both client states and the Confirm button posting hold-confirm.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the functions, db, client and e2e tests. Expected: PASS.
- [ ] **Step 5:** Commit: "One client-confirmed second chance when a hold lapses, then brief-only".

### Task 14: Carry-overs, records and the owner handover

**Files:**
- Modify: `supabase/functions/daily/index.ts` (+ test), `_shared/db.ts`, `stripe-webhook/index.ts` (+ test)
- Modify: `docs/decisions.md`, `docs/handoff.md`, `docs/setup.md`

**Interfaces:**
- M-8, the daily step `orphanUploads`:
  - lists `uploads` bucket folders under `drafts/`; for each folder whose id has no draft row and whose newest object is older than 1 day, it removes the objects;
  - counts only; at most 200 folders a run;
  - `Db.listDraftFolders(): Promise<{ draftId: string; newest: string }[]>` and `Db.draftExists(id): Promise<boolean>`.
- Stale payment method: on `amount_capturable_updated` for the hold, store `pi.payment_method` as `orders.stripe_payment_method` (through the `setPaymentState` patch, which gains `paymentMethod?: string`).
- docs:
  - `decisions.md` gets a "Plan 2" section with one entry per ruling in the spec's "Claude's call" lines plus this plan's decisions: passkeys beta, alias-shared UI, hourly cron, alert dedupe, Helvetica PDF, owner reads through functions, the uptime checker chosen;
  - `handoff.md`: Plan 2 done, the next plans, and the setup checklist items;
  - `setup.md §12`: complete.

- [ ] **Step 1:** Write the tests: an orphan folder older than a day is removed; a folder with a draft row, or newer than a day, is kept; the webhook stores the new payment method.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement and write the docs.
- [ ] **Step 4:** Run every test command in Global Constraints. Expected: all PASS.
- [ ] **Step 5:** Commit: "Plan 2 carry-overs and records".
