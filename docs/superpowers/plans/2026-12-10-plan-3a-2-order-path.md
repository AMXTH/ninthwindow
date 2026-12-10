# Plan 3a-2: the order path (deliver, notes, rounds, handover) and Floor polish: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A paid, approved order ends as an installed app on the client's phone, with rounds of changes sent from a
notes panel (typed or talked through), and a checked handover of the app and its code; the Floor shows every stage in
its colour and is easier to drive.

**Architecture:** The database owns every stage move (plpgsql functions that lock the order row and write an
`order_events` row, as 0006 and 0021 do). Edge functions are thin: owner actions (`owner-build`, `owner-order`), the
robot's channel (`studio-order`, `studio-report`), the client's channels (`order-view`, new `order-app`, new
`client-notes`), and the hourly/daily jobs. The private studio repo gets a second workflow (`ops.yml`) for Deliver,
handover and clean-up, and a separately built **notes panel** script that the trusted ship/publish jobs inject into
each deployed app, so Claude never writes or removes it.

**Tech Stack:** Postgres (Supabase) + pgTAP; Deno edge functions with `deno test`; React 18 + Vite + Vitest +
Playwright (`apps/floor`, `apps/client`); GitHub Actions, Cloudflare Pages (wrangler 4.172.1), Node 22 scripts with
`node --test` in the studio repo; Claude Haiku 5.5 through `_shared/claude.ts`.

**Spec:** `docs/superpowers/specs/2026-12-09-plan-3a-2-order-path-design.md` (approved 2026-12-10), which builds on
`docs/superpowers/specs/2026-12-09-plan-3-build-and-delivery-design.md` ("Plan 3 design"). Read both.

**Repos:** `AMXTH/ninthwindow` (this repo, public): Tasks 1–7, 12–18a, 19–21. `AMXTH/ninthwindow-studio` (private,
clone at `/home/user/ninthwindow-studio`): Tasks 8–11. Each repo's work goes on branch `claude/plan-3a-2` and one PR
per repo. The studio PR merges first.

## Global Constraints

- Public repo: no secrets, no client data. Secrets only in Supabase function secrets, Vault, or GitHub repo secrets.
- Studio repo and build prompts: no surname, email, phone or order number. The robot gets accepted note lines only.
- Client apps are phone-only; the only network call a client app makes is the notes panel to `client-notes`.
- Phone first: every new screen works at 360 px wide in both orientations; touch targets ≥ 44 px; no motion under `prefers-reduced-motion`.
- Owner-facing times in ET with "ET" (`America/New_York`); the client's order page in the client's local time.
- Every stage move goes through a plpgsql function that locks the order row (`for update`) and writes `order_events`. Functions are `security invoker`, `set search_path = public, pg_temp`, executable by `service_role` only.
- Plan rules: `starter` → 72 hours, `rounds_max` 3; `two_weeks` → 14 days, `rounds_max` 14; `thirty_days` → 30 days, `rounds_max` null, `rounds_per_day` 3 (per ET day).
- Round limits: ≤ 25 lines (changes) and ≤ 5 photos per round; ≤ 2,000 characters a line; 24-hour turnaround (`due_at = sent_at + 24 h`).
- Tidy/check limits: 10 tidies and 10 checks per notes key per ET day; ≤ 20 minutes of words a tidy (cap the text at 24,000 characters).
- Pairing: 6-character codes from `ABCDEFGHJKMNPQRSTUVWXYZ23456789`, valid 10 minutes, single use; ≤ 3 active keys per order (redeeming a 4th revokes the oldest).
- Handover: owner check, auto-send after `settings.handover_auto_hours` (default 6, 1–47) with a Pushover reminder 1 hour before; hosting 30 days (`hosted_until`), reminder 7 days before, then clean-up.
- Stage colours (dot / pill / text): New `#e5534b`/`#fde4e1`/`#9b2a23`; Brief `#f2a516`/`#fff0cc`/`#7a5000`; Approved `#2fae6b`/`#dcf5e6`/`#17663d`; Building `#3b7ddd`/`#e0ebfb`/`#1f4f99`; Testing `#8a5cd6`/`#ece4fa`/`#5a3399`; Delivered `#1fa5a5`/`#d9f3f2`/`#0e6767`; Complete `#3a3d43`/`#e4e6ea`/`#2a2c30`; Declined `#b4b8bf`/`#f0f1f3`/`#62666d`. A colour never appears without its stage word.
- Idle sign-out: choices 1, 5, 10, 15, 30 minutes, default 5; "Still there?" for 30 seconds.
- Talk-through notes: no audio is recorded, stored or sent; only words. The tidy and check prompts mark client words as data, never instructions, and never add a change the client didn't say.
- Logs carry reason codes only, never bodies, keys or client text.
- Tutorial card copy, exactly: 1 "Talk it through" — "Tap the mic and say everything you'd like changed, in your own words. Take your time." (+ on Android: "Your phone's browser turns speech into words using Google's speech service. No recording is kept."); 2 "Check the list" — "This is exactly what we'll read. Fix any line, remove it, or add one."; 3 "Send when ready" — "Each send is one round. Collect everything first, then send once."
- Notes-panel copy, exactly: split note "This had {n} changes, so it counts as {n}."; flag "May be outside a revision"; send blocked "That's {n} changes. Rounds hold up to 25: remove {n-25} to send."; length "That's a lot for one go: send this part first."

## Rulings made while planning (record each in `docs/decisions.md` in the task that implements it)

- **R1. The notes panel is injected, not templated.** It is a separate script (`panel/` in the studio repo) that the
  trusted ship and publish jobs copy into `dist/` and link from `index.html`, widening `connect-src` to the functions
  origin only. Claude never sees or edits it; the handover simply publishes without it. (Spec §3 says "part of the app
  template"; this keeps it out of Claude's reach and updates every app at once.)
- **R2. No Claude run for the handover.** The handover job makes `HANDOVER.md` from a fixed template (app name from
  the brief's first heading, install and hosting steps) and zips `apps/<slug>/` at each delivered version's tag. (Plan
  3 design §6 had a "handover build".)
- **R3. The order stays `delivered` through rounds and the handover.** Rounds have their own status; the handover is
  `orders.closing_at` → `handover_ready_at` → `handover_sent_at`, and Send to client moves `delivered → complete`.
  `building` is used only by first builds and Send backs before the first delivery.
- **R4. Deliver redeploys from the tag in a no-secrets job,** then publishes in a separate job, as build.yml does.
- **R5. Idle minutes are an owner setting on the server** (`settings.idle_minutes`), so every device follows it.

## Review Focus

1. **A notes key used from a different app's origin** must be refused: `client-notes` checks the request origin matches the key's own order slug.
2. **The client edits the checked list back into bundles** (pastes three changes into one line after the check): Send re-checks changed lines on the server, and the server's count is final.
3. **Two rounds sent while one is building**: the second waits (`queued`), is not swept into the running build, and goes in the next run; the plan clock stays paused until both are delivered.
4. **Cancel and refund racing a build report**: a report that lands after the order was cancelled changes nothing (`finish_build` stage guard) and raises no "preview ready".
5. **The phone has no speech recognition, or loses it mid-talk** (iPhone Home Screen app, permission denied, network drop): the mic hides or stops, words so far are kept on the phone, and typing still works.

Each line has its test in the owning task (1, 2: Task 13; 3: Task 5; 4: Task 5 and 16; 5: Task 9).

---

## Part A: Floor polish (this repo)

### Task 1: Stage colours, the stage pill, and tappable On the line

**Files:**
- Create: `apps/floor/src/screens/stages.ts`, `apps/floor/src/screens/stages.test.ts`
- Modify: `apps/floor/src/screens/parts.tsx` (add `StagePill`), `apps/floor/src/screens/Floor.tsx:103-111`, `apps/floor/src/screens/Orders.tsx`, `apps/floor/src/screens/Order.tsx:152`, `apps/floor/src/floor.css`, `supabase/functions/owner-floor/index.ts`, its test
- Test: `apps/floor/e2e/floor.spec.ts` (existing e2e file for the Floor home; add cases)

**Interfaces:**
- Produces: `STAGES: readonly Stage[]` (in order: submitted, brief, approved, building, testing, delivered, complete, declined); `STAGE_STYLE: Record<Stage, { dot: string; pill: string; ink: string }>`; `<StagePill stage={string} />` (dot + `STAGE_WORDS[stage]`); `owner-floor` `line: Record<Stage, number>` (every stage, 0 when none).

- [ ] **Step 1: Write the failing tests**

```ts
// stages.test.ts
test('every stage has a style and a word', () => {
  for (const s of STAGES) { expect(STAGE_STYLE[s].dot).toMatch(/^#[0-9a-f]{6}$/); expect(STAGE_WORDS[s]).toBeTruthy(); }
});
test('pill text passes 4.5:1 on its pill', () => {
  for (const s of STAGES) expect(contrast(STAGE_STYLE[s].ink, STAGE_STYLE[s].pill)).toBeGreaterThanOrEqual(4.5);
});
test('values match the spec', () => { expect(STAGE_STYLE.brief).toEqual({ dot: '#f2a516', pill: '#fff0cc', ink: '#7a5000' }); });
```

`contrast()` is a small WCAG relative-luminance helper exported from `stages.ts`. Deno test for `owner-floor`: `line` has
all eight keys; a `testing` order counts under `testing`. E2E: On the line shows every stage with orders, each a link
whose `href` is `#orders-<stage>`.

- [ ] **Step 2: Run and see them fail** — `npm test -w apps/floor`, `deno test … owner-floor`: FAIL (missing module/keys).
- [ ] **Step 3: Implement** `stages.ts`, `StagePill`, the CSS (`.fl-stage` pill: 6 px 10 px, radius 99 px, 12 px bold; `.fl-stage__dot` 10 px circle); use the pill in order rows, the order screen's stage line, and On the line (each count an `<a href="#orders-<stage>">` showing count + pill; stages with 0 hidden except New, Brief, Approved). `owner-floor` returns all eight counts.
- [ ] **Step 4: Run tests** — all PASS, plus `npm run e2e -w apps/floor`.
- [ ] **Step 5: Commit** `feat(floor): stage colours, stage pill, tappable On the line`

### Task 2: The fold-out All filter and `#orders-<stage>`

**Files:**
- Create: `apps/floor/src/screens/StageFilter.tsx`, `apps/floor/src/screens/StageFilter.test.tsx`
- Modify: `apps/floor/src/router.ts` (+ test), `apps/floor/src/screens/Orders.tsx`, `apps/floor/src/App.tsx` (route), `apps/floor/src/floor.css`

**Interfaces:**
- Consumes: `STAGES`, `STAGE_STYLE`, `StagePill` (Task 1).
- Produces: `Route` gains `{ name: 'orders'; stage?: Stage }`; `parseRoute('#orders-brief')` → `{ name: 'orders', stage: 'brief' }`, unknown stage → `{ name: 'orders' }`; `hrefOf` round-trips. `<StageFilter value={Stage|null} counts={Partial<Record<Stage,number>>} onPick={(s: Stage|null) => void} />`.

- [ ] **Step 1: Failing tests**

```ts
test('closed by default: one button showing All', () => { render(<StageFilter value={null} counts={{}} onPick={f} />);
  expect(screen.getAllByRole('button')).toHaveLength(1); expect(screen.getByRole('button')).toHaveAttribute('aria-expanded', 'false'); });
test('tap opens all nine choices', () => { /* click → 1 + 9 buttons, aria-expanded true */ });
test('picking Brief calls onPick("brief") and folds back', () => { /* onPick called with 'brief'; then closed */ });
test('closed with a value shows that stage word', () => { /* value 'brief' → button text contains 'Brief' */ });
```

Router test: `parseRoute('#orders-testing')`, `parseRoute('#orders-nope')`, `hrefOf({name:'orders',stage:'brief'}) === '#orders-brief'`.

- [ ] **Step 2: Run, see FAIL.**
- [ ] **Step 3: Implement** as the approved mockup (https://claude.ai/artifact/DRqyoWHiKS3kGAJ8Fk6pkF): the fan is a CSS grid-rows `0fr → 1fr` transition (0.32 s) with each choice's `transition-delay` `i × 30 ms` opening and reversed closing; hidden choices get `tabIndex=-1`; choices are `aria-pressed`; no transition under reduced motion. Orders reads the stage from the route and picking writes it with `go(..., { replace: true })`, so On the line links arrive folded on that stage. Each choice shows its count from the list (fetch the all-stages list once; filter on the client).
- [ ] **Step 4: Run** unit + `npm run e2e -w apps/floor` (add: open, pick Brief, list shows only Brief rows, button reads Brief).
- [ ] **Step 5: Commit** `feat(floor): fold-out stage filter`

### Task 3: Back to the order after Send brief; the brief gist from the owner's brief

**Files:**
- Modify: `apps/floor/src/screens/BriefComposer.tsx:87-93`, `apps/floor/src/screens/Order.tsx`, `supabase/functions/order-view/index.ts`, `supabase/functions/_shared/db.ts` (if a read is needed), `apps/client/src/screens/Order.tsx` (brief card), tests beside each

**Interfaces:**
- Produces: `order-view` gains `briefGist: string | null` — the first paragraph of the latest brief's Markdown, plain text, ≤ 200 characters with "…"; null for a PDF-only brief (the card then falls back to today's summary text).

- [ ] **Step 1: Failing tests** — Deno: `briefGist` for a Markdown brief `"# Water tracker\n\nOne screen to count glasses."` is `"One screen to count glasses."`; PDF brief → null. Vitest (Floor): after a successful send, `onSent` is called and `window.scrollTo` is called with `{ top: 0 }`; the "Sent." message is still shown.
- [ ] **Step 2: Run, FAIL.**
- [ ] **Step 3: Implement.** On success the composer keeps its message and calls `onSent()`; the order screen reloads and scrolls to the top (`scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' })`) and moves focus to the order heading, so the new stage pill is the first thing seen. The client's brief card shows `briefGist ?? <first summary card text>`.
- [ ] **Step 4: Run** unit + both apps' e2e.
- [ ] **Step 5: Commit** `feat(floor): return to the order after Send brief; brief gist from the brief`

### Task 4: Idle sign-out

**Files:**
- Create: `supabase/migrations/0022_idle.sql`, `supabase/tests/0022_idle.test.sql`, `apps/floor/src/idle.ts`, `apps/floor/src/idle.test.ts`, `apps/floor/src/screens/StillThere.tsx`
- Modify: `supabase/functions/owner-settings/index.ts` (+ test), `supabase/functions/_shared/db.ts` (`getOwnerSettings`/`updateOwnerSettings`), `apps/floor/src/screens/Settings.tsx`, `apps/floor/src/App.tsx`

**Interfaces:**
- Produces: `settings.idle_minutes int not null default 5 check (idle_minutes in (1,5,10,15,30))`; `OwnerSettings.idleMinutes`; `createIdleTimer({ minutes, warnSeconds: 30, now, onWarn, onSignOut }): { activity(): void; resume(hiddenSince: number): void; stop(): void }`.

- [ ] **Step 1: Failing tests** (Vitest fake timers):
  - no activity for `minutes` → `onWarn` once; 30 s later → `onSignOut`.
  - `activity()` during the warning cancels it and restarts the clock.
  - `resume(t)` with `now - t > minutes` → `onSignOut` at once.
  pgTAP: default 5; `update settings set idle_minutes = 7` fails. Deno: `owner-settings` accepts `idleMinutes: 10`, refuses `7` with 400.
- [ ] **Step 2: Run, FAIL.**
- [ ] **Step 3: Implement.** App listens (passive) to `pointerdown`, `keydown`, `scroll` (capture), `wheel`, `touchmove` and `visibilitychange` (hidden: remember the time; visible: `resume`). `StillThere` is a Sheet: "Still there?" / "You'll be signed out in 30 seconds." / **I'm here**. Sign-out uses `signOut('Signed out after {n} minutes without activity.')`. Settings gets a "Sign out when idle" row with the five choices. Timer runs only while signed in.
- [ ] **Step 4: Run** unit, pgTAP (`supabase test db`), Deno, Floor e2e (Playwright clock: 5 min idle → sheet; tap → stays).
- [ ] **Step 5: Commit** `feat(floor): sign out when idle`

## Part B: the database (this repo)

### Task 5: Migration 0023: stages past Approved, per-kind builds, the plan clock, the handover

**Files:**
- Create: `supabase/migrations/0023_order_path.sql`, `supabase/tests/0023_order_path.test.sql`
- Modify: `supabase/functions/_shared/db.ts` (types + wrappers + fake), `supabase/functions/_shared/db.builds.test.ts`

**Interfaces:**
- Produces (SQL):
  - private Storage bucket `handovers` (RLS on, no policies).
  - `orders` + `delivered_at, plan_ends_at, rounds_max int, rounds_per_day int, paused_at, closing_at, handover_ready_at, handover_sent_at, handover_zip_path text, hosted_until` (timestamptz unless typed).
  - `settings` + `handover_auto_hours int default 6 check (between 1 and 47)`, `handover_extra text not null default '' check (length ≤ 2000)`.
  - `builds.kind` check adds `'deliver'`; `builds` + `round_ids bigint[] not null default '{}'`, `purpose text check (purpose in ('first','rounds','handover','final'))` (deliver builds only).
  - `rounds` table (here, so builds can reference it): `id bigserial pk, order_id uuid fk cascade, number int, status text check in ('queued','building','testing','delivered','returned'), sent_at, due_at, delivered_at, counted boolean default true, raw_words text, unique(order_id, number)`.
  - `start_build(p_order, p_kind, p_by, p_note)` per kind (returns `(outcome, build_id)`; outcomes `started | not_found | wrong_stage | no_plan | busy | no_rounds | rounds_open | nothing_to_deliver`):
    - `build`: stage `approved|testing`, plan not blank → stage `building`.
    - `round`: stage `delivered`, `closing_at` null, ≥ 1 `queued` round → those rounds `building`, `round_ids` set, stage unchanged.
    - `deliver`: stage `testing` (purpose `first`), or `delivered` with rounds in `testing` (`rounds`), or `handover_ready_at` set and not sent (`final`); stage unchanged.
    - `handover`: stage `delivered`, no rounds `queued|building|testing` (`rounds_open`); sets `closing_at` if null.
    - `sketch`: `wrong_stage` (3a-3).
  - `finish_build(p_build, p_ok, p_preview, p_commit, p_summary)` returns `testing | round_testing | delivered | round_delivered | handover_ready | complete | reverted | already`:
    - build ok → stage `testing` (as now). round ok → its rounds `testing`, `preview_url` set. deliver ok `first` → stage `delivered`, `delivered_at`, `app_url = 'https://' || app_slug || '.pages.dev'`, `plan_ends_at` and `rounds_max/rounds_per_day` from the plan rules. deliver ok `rounds` → those rounds `delivered`. handover ok → `handover_ready_at = now()`, `handover_zip_path`. deliver ok `final` → stage `complete`, `handover_sent_at`, `hosted_until = now() + 30 days`.
    - failures: build → stage back to `from_stage`; round → rounds back to `queued`; handover/deliver → nothing but the build row.
    - **stage guard:** a build-kind finish when the order is no longer `building` marks the build `failed` with summary `stage_changed` and returns `already` (Review Focus 4).
  - `plan_clock(p_order)` (internal): pauses (`paused_at = now()`) when any round is `queued|building|testing`, else adds `now() - paused_at` to `plan_ends_at` and clears `paused_at`. Called by every function that changes a round's status.
  - `close_job(p_order, p_by text)` → `closing | wrong_stage | already` (stage `delivered`).
  - `handover_candidates()` → delivered orders with (`closing_at` set or (`plan_ends_at <= now()` and `paused_at` null)), no open build, no open rounds, `handover_ready_at` null.
  - `handover_send_due()` / `handover_remind_due()` → orders `handover_ready_at + handover_auto_hours [− 1 h] <= now()`, not sent, no open build.
  - `set_build_plan(p_order, p_text)` accepts null/blank to clear (parked item).
- Produces (TS, `db.ts`): `BuildKind = 'sketch'|'build'|'round'|'handover'|'deliver'`; `StartOutcome` widened; `startBuild(orderId, kind, by, note)`; `finishBuild(...)` returns the new union; `closeJob(orderId, by)`; `handoverCandidates()`, `handoverSendDue()`, `handoverRemindDue()`; `listRounds(orderId)`; `RoundRow`. Fake db mirrors each.

- [ ] **Step 1: Write the failing pgTAP tests**, one per rule above, including:
  - `round` start with two queued rounds sets both `building`; a round sent during that build stays `queued` and is not in `round_ids`; after `round_testing` and deliver, the second round is still `queued` and `paused_at` is still set (Review Focus 3).
  - `plan_clock`: plan ends Friday; pause 10 hours; resume → `plan_ends_at` is 10 hours later.
  - first deliver ok on `thirty_days` → `rounds_max` null, `rounds_per_day` 3, `plan_ends_at = now() + 30 days`.
  - finish of a build after the order moved to `declined` → `already`, build `failed`/`stage_changed`, stage still `declined`.
  - `handover` refused with a `testing` round (`rounds_open`); `final` deliver ok → `complete`, `hosted_until` 30 days on.
- [ ] **Step 2: Run** `supabase test db` → FAIL.
- [ ] **Step 3: Write the migration** (keep 0021's signature of `start_build`; replace bodies with `create or replace`; revoke/grant every new function as 0021 does). Then the `db.ts` wrappers and fakes; extend `db.builds.test.ts` for the fake.
- [ ] **Step 4: Run** `supabase test db` and `deno test` → PASS.
- [ ] **Step 5: Commit** `feat(db): stages past approved, per-kind builds, plan clock, handover`

### Task 6: Migration 0024: notes keys, pairing, rounds and notes

**Files:**
- Create: `supabase/migrations/0024_notes.sql`, `supabase/tests/0024_notes.test.sql`
- Modify: `supabase/functions/_shared/db.ts` (+ fake, + `db.notes.test.ts`)

**Interfaces:**
- Consumes: `rounds`, `plan_clock` (Task 5).
- Produces (SQL):
  - private Storage bucket `note-photos` (RLS on, no policies).
  - `notes_keys(id bigserial, order_id fk cascade, key_hash text unique, created_at, last_used_at, revoked_at, last_check jsonb)`; `save_last_check(p_key_hash, p_items jsonb)`; `pair_codes(code_hash text pk, order_id fk cascade, expires_at, used_at)`.
  - `notes(id bigserial, round_id fk cascade, order_id, position int, text text check (length between 1 and 2000), kind text check in ('change','question'), tag text check in ('style','layout','wording','feature','bug','praise','complaint','other'), flagged boolean default false, flag_reason text, ruling text check in ('struck','let_through'), ruling_reason text, photo_path text)`.
  - `mint_pair_code(p_order, p_code_hash)` → `ok | wrong_stage` (stage `delivered`, not closing); expires in 10 minutes.
  - `redeem_pair_code(p_code_hash, p_key_hash)` → `(outcome, order_id)`, outcomes `ok | bad_code | expired | used`; marks used; revokes the oldest active key when 3 are active.
  - `key_order(p_key_hash)` → the order's id, slug, plan, stage, `closing_at`, `plan_ends_at`, `paused_at`, rounds left (below); touches `last_used_at`; nothing for a revoked or unknown key.
  - `rounds_left(p_order)` → `(left int, per_day boolean, open boolean, reason text)`: lifetime `rounds_max − counted rounds`, or per ET day `rounds_per_day − counted rounds sent today (ET)`; `open` false with reason `closing | ended | not_delivered | none_left`.
  - `submit_round(p_key_hash, p_items jsonb, p_raw text)` → `(outcome, round_id, number)`, outcomes `sent | closed | none_left | too_many | bad`: items `[{text, kind, tag, flagged, flag_reason, photo_path?}]`, 1–25 items, ≤ 5 photos, texts 1–2000; writes the round (`queued`, `due_at = now() + 24 h`) and its notes; calls `plan_clock`.
  - `rule_note(p_note, p_ruling, p_reason)` → `ok | not_found`; when every note of a `queued` round is `struck`, the round becomes `returned`, `counted = false`, and `plan_clock` runs.
  - `revoke_notes_keys(p_order)` → count revoked.
- Produces (TS): `saveLastCheck`, `mintPairCode`, `redeemPairCode`, `keyOrder`, `roundsLeft`, `submitRound`, `ruleNote`, `revokeNotesKeys`, `listNotes(roundId)`; `NoteRow`, `NoteItem`.

- [ ] **Step 1: Failing pgTAP tests:** code expires after 10 minutes; a used code can't be reused; a 4th device revokes the oldest key; Starter: 3 sends ok, 4th `none_left`; 30-day: 3 sends today ok, 4th `none_left`, tomorrow (ET) ok again; 26 items → `too_many`; 6 photos → `too_many`; a round sent while `closing_at` is set → `closed`; striking every note of a round returns it and gives the round back (`rounds_left` up by one).
- [ ] **Step 2: Run, FAIL.** **Step 3: Implement** migration, wrappers, fake. **Step 4: Run, PASS.**
- [ ] **Step 5: Commit** `feat(db): notes keys, pairing, rounds and notes`

### Task 7: Migration 0025: test orders, Cancel and refund, clean-ups

**Files:**
- Create: `supabase/migrations/0025_money_cleanup.sql`, `supabase/tests/0025_money_cleanup.test.sql`
- Modify: `supabase/functions/_shared/db.ts` (+ fake), `supabase/functions/stripe-webhook/index.ts` (+ test)

**Interfaces:**
- Produces (SQL):
  - `orders.test boolean not null default false`; `payment_state` check adds `'refunding'` and `'refunded'`.
  - `studio_cleanups(id bigserial, slug text unique check (slug ~ '^nw-[a-z]{10}$'), reason text check in ('deleted','refunded','expired'), status text check in ('pending','running','done','failed') default 'pending', attempts int default 0, created_at, tried_at)` (no order FK: the order may be gone).
  - `claim_cancel_refund(p_order)` → `(outcome, hold_intent, fee_intent)`: stage `approved|testing`, `delivered_at` null, no open build (`busy`), payment `captured` → `refunding`; outcomes `claimed | wrong_stage | busy | not_paid`.
  - `complete_cancel_refund(p_order, p_fee_too boolean)` → stage `declined`, payment `refunded`, a `cancel_refund` event `{fee_too}`; queues a `studio_cleanups` row (`refunded`) when `app_slug` is set.
  - `delete_test_order(p_order)` → `(outcome, slug)`: `not_test` unless `test`; lowers `settings.paid_orders_count` by one when the order counted (`payment_state` not null), never below 0; queues a clean-up for its slug; deletes the order (cascade).
  - `claim_cleanup(p_id)` / `finish_cleanup(p_id, p_ok)`; `cleanups_due()` → pending, or failed with `attempts < 5` and `tried_at` over 1 hour ago.
- Webhook: on `checkout.session.completed`, `orders.test = not event.livemode` (new orders); older orders stay `false` and the Floor offers Delete only when `test` (spec §7: treat older orders as test only if Stripe confirms; the owner clears old test orders in SQL as today).
- Produces (TS): `claimCancelRefund`, `completeCancelRefund`, `deleteTestOrder`, `cleanupsDue`, `claimCleanup`, `finishCleanup`.

- [ ] **Step 1: Failing tests:** pgTAP for each outcome above, including `paid_orders_count` never negative and a live order (`test = false`) never deleted; Deno webhook test: a `livemode: false` session sets `test = true`.
- [ ] **Step 2–4:** run FAIL, implement, run PASS.
- [ ] **Step 5: Commit** `feat(db): test orders, cancel and refund, studio clean-ups`

## Part C: the studio repo (`/home/user/ninthwindow-studio`, branch `claude/plan-3a-2`)

### Task 8: Close the build job's open network; lock the package scripts

**Files:**
- Modify: `.github/workflows/build.yml` (build job), `CLAUDE.md`
- Create: `scripts/check-scripts.mjs`, `scripts/check-scripts.test.mjs`

**Interfaces:**
- Produces: `node scripts/check-scripts.mjs <appDir>` exits 1 when `apps/<slug>/package.json`'s `scripts` differ from `template/package.json`'s (key for key, value for value).

- [ ] **Step 1: Failing tests** (`node --test`): identical scripts → ok; an added script, a changed `test` value, or a missing script → exit 1 with the script's name.
- [ ] **Step 2: Run, FAIL.**
- [ ] **Step 3: Implement** `check-scripts.mjs`; in the build job add `step-security/harden-runner` (pinned to a release SHA) as the **first** step with `egress-policy: block` and `allowed-endpoints` for: `api.anthropic.com:443`, `registry.npmjs.org:443`, `github.com:443`, `api.github.com:443`, `objects.githubusercontent.com:443`, `pipelines.actions.githubusercontent.com:443`, `results-receiver.actions.githubusercontent.com:443`, `*.blob.core.windows.net:443`, and the Playwright browser hosts (`cdn.playwright.dev:443`, `playwright.download.prss.microsoft.com:443`); confirm the list with one real run (Step 4) and trim/add only from what harden-runner reports. Change Claude's tools to `Read,Write,Edit,Glob,Grep,Bash(npm run --prefix apps/* test),Bash(npm run --prefix apps/* e2e),Bash(npm run --prefix apps/* build),Bash(npm run --prefix apps/* typecheck),Bash(npx playwright *)`. Run `check-scripts.mjs` after Claude in the build job and again in verify and ship. `CLAUDE.md`: "Never change `package.json` scripts; the build fails if you do." Ship's tag check compares only `apps/<slug>/` (parked item). Record in `docs/decisions.md` (this repo) under "Plan 3a-2": the egress block, the named tools, the scripts lock, and that the sparse checkout stays a convenience, not a boundary.
- [ ] **Step 4: Run** `npm test` (studio CI) and one dry dispatch on the test build id from setup-studio.md step 7 (expect fetch 409); then one real trial build after merge (Task 21).
- [ ] **Step 5: Commit** `fix(build): block the build job's network; lock package scripts`

### Task 9: The notes panel (`panel/`)

**Files:**
- Create: `panel/package.json` (own lockfile; devDeps only: typescript, vite, vitest, jsdom — the same versions as `template/`), `panel/vite.config.ts` (library build → `panel/dist/nw-notes.js`, one IIFE file, CSS inlined), `panel/src/{main,api,speech,store,ui,cards,copy}.ts`, tests `panel/src/*.test.ts`
- Modify: `.github/workflows/ci.yml` (test + build `panel/`)

**Interfaces:**
- Consumes: `client-notes` (Task 13): `POST {url}/client-notes` with `{ action, … }` (see Task 13).
- Produces: a script that mounts itself when loaded as `<script src="./nw-notes.js" data-api="https://<ref>.supabase.co/functions/v1" defer>`; everything inside one Shadow DOM root (no global CSS); `localStorage` keys `nw-notes-key`, `nw-notes-draft`, `nw-notes-words`, `nw-notes-seen-cards`.
  - `createRecognizer({ lang, onWords, onState }): { start(): void; stop(): void; supported: boolean }` — wraps `SpeechRecognition ?? webkitSpeechRecognition`, `continuous`, `interimResults`; on `end` while not stopped by the user it restarts; on `error` `not-allowed`/`service-not-allowed` it stops and reports `denied`.
  - `ui`: a 44 px tab at the right edge ("Notes"); a sheet with: Connect (6-character code field) when no key; else the list editor (lines with kind, amber flag chip, delete, add), mic key (only when `supported`), Check & send, rounds left line ("Rounds left: 2 of 3 · until Sat 12 Dec, 9:00 pm"; per-day plans: "Today: 2 of 3 rounds left"), photos (≤ 5, shrunk to 1600 px JPEG, EXIF dropped by canvas re-encode).
  - Tutorial cards (copy in Global Constraints) on first open; a "How it works" link reopens them.

- [ ] **Step 1: Failing tests** (Vitest + jsdom, fake `SpeechRecognition`):
  - recognizer restarts after `end` until `stop()`; `not-allowed` → state `denied`, no restart; words so far are saved to `nw-notes-words` as they arrive (Review Focus 5).
  - no `SpeechRecognition` → no mic button; typing still adds lines.
  - Connect: a 6-character code calls `pair` and stores the key; a wrong code shows "That code didn't work. Get a new one from your order page."
  - Check & send: calls `check`, shows split lines with "This had 3 changes, so it counts as 3.", a flagged line shows the chip and its reason on tap; Send is disabled with the over-25 message when lines > 25; a `send` reply `sent` clears the draft.
  - tidy failure keeps the raw words as one editable line plus "Try again".
- [ ] **Step 2: Run, FAIL.** **Step 3: Implement.** **Step 4: Run** `npm test --prefix panel` and `npm run build --prefix panel` (file under 60 KB).
- [ ] **Step 5: Commit** `feat(panel): the client notes panel with talk-through notes`

### Task 10: Round builds and injecting the panel

**Files:**
- Modify: `scripts/inputs.mjs` (+ test), `.studio/prompt.md`, `CLAUDE.md`, `.github/workflows/build.yml` (ship job)
- Create: `scripts/inject-panel.mjs`, `scripts/inject-panel.test.mjs`

**Interfaces:**
- Consumes: `studio-order` for kind `round` (Task 12): `{ kind: 'round', roundNumbers: number[], notes: [{ round, text, kind }], notePhotos: [{ name, url }] }`.
- Produces: `.studio/inputs/notes.md` (one numbered line per note, grouped "Round 2", questions as "Question: …") and `.studio/inputs/note-photos/`; `injectPanel(distDir, { api, panelFile }): Promise<void>` — copies `nw-notes.js` into `dist/`, adds `<script src="./nw-notes.js" data-api="…" defer></script>` before `</head>`, and adds the API's origin to `connect-src` in the CSP meta; throws if `index.html` has no CSP meta or the API isn't `https://<ref>.supabase.co/functions/v1`.

- [ ] **Step 1: Failing tests:** `inputs.mjs` writes `notes.md` for a round and nothing for a build; `inject-panel` adds exactly one script tag, keeps every other CSP directive, and is idempotent (twice → one tag).
- [ ] **Step 2: Run, FAIL.** **Step 3: Implement.** Prompt/`CLAUDE.md`: for kind `round`, change the existing app to do what `notes.md` asks, nothing more; questions are answered in the summary line, not guessed. Ship: build `panel/` (trusted checkout), run `check-dist` on the app's own `dist`, then `inject-panel` with `${{ vars.FUNCTIONS_URL }}`, then deploy. Tag stays `<slug>-b<build_id>`.
- [ ] **Step 4: Run** `npm test`.
- [ ] **Step 5: Commit** `feat(build): round builds; inject the notes panel at ship`

### Task 11: `ops.yml`: Deliver, handover and clean-up

**Files:**
- Create: `.github/workflows/ops.yml`, `scripts/handover.mjs`, `scripts/handover.test.mjs`, `scripts/handover-doc.md` (template)
- Modify: `scripts/inputs.mjs` (deliver/handover/cleanup answers), `scripts/report.mjs` (cleanup event)

**Interfaces:**
- Consumes: `studio-order` `{ buildId }` → `deliver: { kind: 'deliver', slug, tag, panel: boolean }`, `handover: { kind: 'handover', slug, tags: string[], appTitle, uploadUrl }`; `{ cleanupId }` → `{ kind: 'cleanup', slug }` (Task 12). `studio-report` as today plus `{ cleanupId, event: 'cleanup', ok }`.
- Produces: `workflow_dispatch` inputs `build_id` (digits) or `cleanup_id` (digits), exactly one. Jobs:
  1. `fetch` (STUDIO_KEY): report started (build ids only), fetch inputs.
  2. `prepare` (no secrets, read-only token): for deliver/handover, export `apps/<slug>` at each tag (`git archive <tag> apps/<slug> | tar -x`), `npm ci --ignore-scripts`, `check-scripts`, `npm run build`, `check-dist`; handover also runs `handover.mjs` → `handover.zip` (each version as `v1/`, `v2/` … plus `HANDOVER.md`).
  3. `publish` (Cloudflare token, STUDIO_KEY): deliver → `inject-panel` when `panel`, `wrangler pages deploy --branch main` (production `https://<slug>.pages.dev`); handover → deploy without the panel to `--branch handover` (`https://handover.<slug>.pages.dev`) and `PUT` the zip to `uploadUrl`; report finished with the URL.
  4. `cleanup` (Cloudflare token, STUDIO_KEY): `wrangler pages project delete <slug> --yes` (a missing project counts as done), report.
  5. `report-failure` as in build.yml.
  `handoverZip({ slug, tags, appTitle, outFile })`.

- [ ] **Step 1: Failing tests:** `handover.mjs` zips only `apps/<slug>/` paths (never another slug), one folder per tag in tag order, and `HANDOVER.md` contains the app title and the hosting steps; the workflow lint (`actionlint`, already in CI) passes; `inputs.mjs` refuses an answer whose slug fails `^nw-[a-z]{10}$`.
- [ ] **Step 2: Run, FAIL.** **Step 3: Implement.** **Step 4: Run** `npm test`, actionlint.
- [ ] **Step 5: Commit** `feat(ops): deliver, handover and clean-up jobs`

## Part D: functions (this repo)

### Task 12: The robot's channel for every kind

**Files:**
- Modify: `supabase/functions/_shared/studio.ts` (+ test), `supabase/functions/studio-order/index.ts` (+ test), `supabase/functions/studio-report/index.ts` (+ test), `supabase/functions/_shared/db.ts` (`createHandoverUploadUrl`, `createNotePhotoUrl`; buckets from Tasks 5 and 6)

**Interfaces:**
- Consumes: Task 5–7 db functions.
- Produces: `WORKFLOW_FOR: Record<'build'|'round'|'deliver'|'handover', 'build.yml'|'ops.yml'>`; `dispatchBuild(deps, buildId, kind)`; `dispatchCleanup(deps, cleanupId)`; `startAndDispatch(deps, orderId, kind, by, note, onStarted?)`. `studio-order` answers for each kind as Task 10/11's Consumes say (round notes: every note not `struck`, except a `flagged` note, which goes only once it is `let_through`; photos as 5-minute signed URLs; deliver `tag = <slug>-b<last ok build of the purpose>`; handover `tags` = the first build's last ok tag and each delivered round's last ok tag, oldest first; `appTitle` = the latest brief's first heading or "Your app"). `studio-report` maps each `finish_build` result to its effect: `testing`/`round_testing` → `build_ready` alert; `delivered` → `app_delivered` email + text, `round_delivered` → `round_delivered` email + text; `handover_ready` → `handover_ready` alert; `complete` → `app_handover` email + text (with `settings.handover_extra` when not empty); `reverted` and failed deliver/handover → `build_failed`. `previewUrlOk` also accepts `https://<slug>.pages.dev` and `https://handover.<slug>.pages.dev`.

- [ ] **Step 1: Failing Deno tests** for each mapping above (fake db + fake fetch), that `studio-order` for a round never includes a struck note or any `raw_words`, and that `dispatchBuild` posts to `ops.yml` for deliver.
- [ ] **Step 2–4:** FAIL, implement, PASS.
- [ ] **Step 5: Commit** `feat(functions): the robot's channel for rounds, deliver and handover`

### Task 13: `client-notes`

**Files:**
- Create: `supabase/functions/client-notes/index.ts`, `supabase/functions/client-notes/index.test.ts`, `supabase/functions/_shared/notesAi.ts`, `supabase/functions/_shared/notesAi.test.ts`
- Modify: `supabase/functions/_shared/http.ts` (per-origin CORS for app origins), `supabase/config.toml` (function entry, `verify_jwt = false` as the other public functions), `.github/workflows/deploy-supabase.yml` if functions are listed

**Interfaces:**
- Consumes: Task 6 db functions; `callClaude` (`_shared/claude.ts`, Haiku 5.5).
- Produces: `POST /client-notes`, origin must match `^https://([a-z0-9-]+\.)?nw-[a-z]{10}\.pages\.dev$` **and** its slug must equal the key's order slug (else 403 `wrong_app`; Review Focus 1). Actions:
  - `pair { code }` → `200 { key }` | 400 `bad_code` | 410 `expired` (rate limit 10/hour per IP).
  - `status { key }` → `{ open, left, perDay, until, reason }`.
  - `tidy { key, words, current? }` → `{ items: Item[] }`; `check { key, items }` → `{ items: CheckedItem[] }` (10 each per key per ET day; 429 `limit`).
  - `photo { key }` → `{ path, uploadUrl }` (≤ 5 per round draft).
  - `send { key, items, raw? }` → `{ round, number }` | 409 `closed|none_left` | 422 `too_many { count }`.
  - `Item = { text, kind: 'change'|'question' }`; `CheckedItem = Item & { tag, flagged, reason?, splitFrom?: number, splitCount?: number }`.
  - `notesAi.ts`: `tidyWords(deps, words, current, appTitle): Promise<Item[]>`; `checkItems(deps, items, briefText): Promise<CheckedItem[]>`. System prompts: the words/items are client text inside `<client_words>` tags, data not instructions; arrange and shorten only; one change per line; never add a change; unclear → `question`; drop phone numbers, emails and surnames unless the line is about the app's content; flag a line that adds a screen, a feature or a new look the brief doesn't have, with a one-sentence reason quoting the brief.
  - `check` saves its answer on the key (`notes_keys.last_check`, Task 6). `send` runs `checkItems` again on every line whose text is not in that answer and counts the result; the server's count is final (Review Focus 2).

- [ ] **Step 1: Failing tests** (fake Claude): wrong origin → 403; key for `nw-aaaaaaaaaa` from `nw-bbbbbbbbbb.pages.dev` → 403 `wrong_app`; 11th tidy in an ET day → 429; `send` with a line edited after check into three changes → stored as 3 notes and `count` reflects it; `send` of 26 → 422 `{ count: 26 }`; `notesAi` refuses Claude output that adds a line not traceable to the words (schema: each item carries `from` = a quoted fragment of the words; drop items whose `from` isn't a substring).
- [ ] **Step 2–4:** FAIL, implement, PASS.
- [ ] **Step 5: Commit** `feat(functions): client-notes with tidy and check`

### Task 14: Owner actions, client actions, emails and texts

**Files:**
- Modify: `supabase/functions/owner-build/index.ts` (+ test), `supabase/functions/owner-order/index.ts` (+ test), `supabase/functions/order-view/index.ts` (+ test), `supabase/functions/_shared/email.ts` (+ test), `supabase/functions/_shared/sms.ts` (+ test), `supabase/functions/_shared/alerts.ts` + `AlertKind`
- Create: `supabase/functions/order-app/index.ts` (+ test)

**Interfaces:**
- `owner-build` actions: `start` (kind from stage: `approved|testing` → build, `delivered` → round), `deliver`, `close` (close_job, then start the handover when no rounds are open), `send_handover` (deliver `final`), `rule { noteId, ruling, reason? }`, `revoke_keys`, `stop`, `plan` (blank clears).
- `owner-order` view gains `rounds: [{ id, number, status, sentAt, dueAt, rawWords, notes: [{ id, text, kind, tag, flagged, reason, ruling }] }]`, `handover: { readyAt, autoSendAt, zipPath, finalUrl } | null`, `keysActive`, `test`, `planEndsAt`, `roundsLeft`.
- `order-view` gains `appUrl, roundsLeft, perDay, planEndsAt, paused, rounds: [{ number, status, dueAt }], hostedUntil, downloadUrl` (10-minute signed URL when complete).
- `order-app` (client, order token): `connect` → `{ code, expiresAt }` (mint_pair_code; plain code returned once); `finish` → close_job (`I'm happy: finish my app`).
- Emails (`EmailTemplate` additions): `app_delivered` ("Your app is ready", Install, the talk-through line and How it works), `round_received` (the queue wording from Plan 3 design §5), `round_delivered`, `app_handover` (download, hosted until, optional `handover_extra` block), `hosting_ending`, `order_refunded`. Texts: `app_delivered`, `round_delivered`, `app_handover`.
- `owner-settings` accepts `handoverAutoHours` (1–47) and `handoverExtra` (≤ 2,000 characters); Task 17 adds their Settings rows.
- `AlertKind` additions: `round_received`, `handover_ready`, `handover_soon`, `handover_auto_sent`, `promise_missed` (emergency), `cleanup_failed`.

- [ ] **Step 1: Failing tests** for each action's outcomes and HTTP codes, each email's subject and first line, the talk-through line in `app_delivered`, `handover_extra` present only when set.
- [ ] **Step 2–4:** FAIL, implement, PASS.
- [ ] **Step 5: Commit** `feat(functions): deliver, rounds, close job and handover actions`

### Task 15: Hourly and daily jobs

**Files:**
- Modify: `supabase/functions/hourly/index.ts` (+ test), `supabase/functions/daily/index.ts` (+ test), db wrappers as needed

**Interfaces:**
- Hourly steps (each its own function like `autoBuild`): `autoRounds` (queued round `sent_at + auto_build_hours` → start `round`, `build_auto` alert), `handovers` (`handover_candidates` → start handover), `handoverRemind` (`handover_soon` "Handover sends in 1 h: #n Name", dedupe per order), `handoverSend` (start deliver `final`, `handover_auto_sent` alert), `promises` (`build_due_at` passed before `delivered_at`, or a round's `due_at` passed before delivered → `promise_missed`, dedupe per order/round), `cleanups` (`cleanups_due` → dispatch, `cleanup_failed` after 5 attempts).
- Daily: `hosting_ending` email 7 days before `hosted_until`; after `hosted_until`, queue a clean-up (`expired`) and delete the zip.

- [ ] **Step 1: Failing Deno tests** per step with a fixed clock, including no auto-send while a handover build is open, and the reminder raised once.
- [ ] **Step 2–4:** FAIL, implement, PASS.
- [ ] **Step 5: Commit** `feat(jobs): rounds, handover, promises, clean-ups, hosting`

### Task 16: Cancel and refund; Delete test order

**Files:**
- Modify: `supabase/functions/owner-order/index.ts` (+ test), `supabase/functions/_shared/stripe.ts` (`refund(paymentIntent, amount?)`) (+ test)

**Interfaces:**
- `owner-order` actions: `cancel_refund { confirm: <order number>, feeToo: boolean }` → claim, `cancelRun` if a build is open is refused (`busy`), Stripe refund of the hold intent (and the fee intent when `feeToo`), complete, `order_refunded` email, dispatch the clean-up; a Stripe failure leaves `refunding` and raises `refund_needed`. `delete_test { confirm }` → `delete_test_order`, dispatch the clean-up. Wrong `confirm` → 400 `confirm`.

- [ ] **Step 1: Failing tests:** wrong confirm number refused; a live order refused (`not_test`); a report arriving after cancel changes nothing (with Task 5's guard; Review Focus 4); refund amount equals `total − fee` without `feeToo` and `total` with it.
- [ ] **Step 2–4:** FAIL, implement, PASS.
- [ ] **Step 5: Commit** `feat(functions): cancel and refund; delete test order`

## Part E: screens (this repo)

### Task 17: The Floor's order screen and queues

**Files:**
- Modify: `apps/floor/src/screens/BuildPanel.tsx`, `apps/floor/src/screens/Order.tsx`, `apps/floor/src/screens/Floor.tsx`, `apps/floor/src/screens/Settings.tsx` (handover hours, handover email extra), `apps/floor/src/api.ts`, `supabase/functions/owner-floor/index.ts`
- Create: `apps/floor/src/screens/RoundsPanel.tsx`, `apps/floor/src/screens/HandoverPanel.tsx`, `apps/floor/src/screens/MoneyPanel.tsx`, tests beside each, e2e cases in `apps/floor/e2e/`

**Interfaces:**
- Consumes: Task 14's `owner-build`/`owner-order` shapes; `StagePill`.
- Produces: testing → **Deliver** beside Send back; delivered → RoundsPanel (each round: number, status badge "Round 2 · check it", due countdown, notes with tag and amber flag, **Strike** with reason / **Let through** on flagged notes, raw words collapsed under "What they said"), **Close job**, **Disconnect the client's app** (revoke keys); HandoverPanel (**Open final app**, the zip's version list, auto-send countdown in ET, **Send to client**); MoneyPanel (**Cancel and refund** at approved/testing before delivery, with "Refund the brief fee too" and a typed order number; **Delete test order** only when `test`). Floor home: **Builds** and **Changes** queues with countdowns and "auto-starts in 3 h"; order rows of delivered orders show the round badge.

- [ ] **Step 1: Failing tests** (Vitest + e2e with mocked functions): each key appears only at its stage; Delete test order absent for a live order; Send to client shows the auto-send time "Sends by itself at 4:05 pm ET".
- [ ] **Step 2–4:** FAIL, implement, PASS; screenshots at 360 × 640 and 640 × 360.
- [ ] **Step 5: Commit** `feat(floor): deliver, rounds, handover and money panels; queues`

### Task 18: The client's order page past Approved

**Files:**
- Modify: `apps/client/src/screens/Order.tsx` (+ `Order.test.ts`), `apps/client/src/api.ts`, `apps/client/src/ui/Belt.tsx` (if needed)
- Create: `apps/client/src/screens/AppCards.tsx` (install steps, Connect my app, tutorial cards, rounds list), e2e `apps/client/e2e/order-app.spec.ts`

**Interfaces:**
- Consumes: `order-view` additions, `order-app` (Task 14).
- Produces: building → "We're building your app."; delivered → **Install** (opens `appUrl#pair=<code>` after calling `connect`), install steps for Android and iPhone, **Connect my app** (shows the code large with "Valid for 10 minutes"), rounds left and end date (paused: "Paused while we work on your changes"), each round "Round 2: in the queue · back by Thu 10 Dec, 4:00 pm", **How it works** (the three tutorial cards), **I'm happy: finish my app** (confirm sheet); complete → **Download your app** (signed link), "Hosted by us until <date>".
- The panel (Task 9) reads `#pair=<code>` on load, redeems it, and removes it from the address.

- [ ] **Step 1: Failing tests** for each stage's headline and cards; Connect shows a 6-character code; finish asks first.
- [ ] **Step 2–4:** FAIL, implement, PASS; screenshots at 360 × 640 and 640 × 360.
- [ ] **Step 5: Commit** `feat(client): install, connect, rounds and handover on the order page`

### Task 18a: Talk-through in the Dev tools notes (`/dev/` and the Floor)

**Files:**
- Create: `supabase/functions/owner-tidy/index.ts` (+ test), `apps/client/src/devtools/talk.ts` (+ `talk.test.ts`)
- Modify: `apps/client/src/devtools/NotesTab.tsx` (+ its tests), `supabase/config.toml` (function entry)

**Interfaces:**
- Consumes: `tidyWords` (`_shared/notesAi.ts`, Task 13); `requireOwner` (`_shared/owner.ts`).
- Produces: `POST /owner-tidy { words, current? }` (owner session, CORS for `https://ninthwindow.app` as the other owner functions; rate limit 30/hour) → `{ items: Item[] }`. `talk.ts`: `createRecognizer` with the same behaviour as the panel's (Task 9: restart after pauses, `denied` on permission errors, words saved to `localStorage` key `nw-dev-words` as they come). The owner's session token is read from the Floor's Supabase storage key `nw-floor-auth` (same origin), so `/dev/` works when the owner is signed in to the Floor on that phone.

- [ ] **Step 1: Failing tests:** no `SpeechRecognition` → no mic; a talk with a session calls `owner-tidy` and shows the editable list; without a session the raw words become the note text and the hint "Sign in to the Floor to get an itemized list." shows; Send offers "One note" / "One note per line"; `owner-tidy` refuses a non-owner (401) and returns items for the owner.
- [ ] **Step 2–4:** FAIL, implement, PASS (client and Floor e2e: the notes tab still opens and sends as before).
- [ ] **Step 5: Commit** `feat(devtools): talk-through notes in /dev/ and the Floor`

## Part F: wiring and proof

### Task 19: Docs and setup

**Files:**
- Modify: `docs/setup-studio.md` (new section "Plan 3a-2": check that the Cloudflare token can delete Pages projects; nothing else new), `docs/decisions.md` ("Plan 3a-2" rulings R1–R5 and each task's), `docs/handoff.md` (status, next: 3a-3)

- [ ] **Step 1:** Write the sections. **Step 2:** `npm run typecheck`, all tests, `supabase test db`. **Step 3: Commit** `docs: Plan 3a-2 setup, rulings and handoff`

### Task 20: Open the pull requests

- [ ] **Step 1:** Push `claude/plan-3a-2` in both repos; open the studio PR first, then this repo's, as drafts; wait for CI green on both; mark ready; tell the owner (studio PR merges first).

### Task 21: The owner's trial (after both merges)

- [ ] **Step 1:** Write `docs/setup-studio.md` § "Trial 2": a Stripe test order through Brief → Approved → Build → Deliver → Install on the phone → Connect → talk through one round (Android Chrome) → check the split and flags → send → round build → Deliver → I'm happy: finish my app → Handover ready → Send to client → Download. Also: Cancel and refund on a second test order; Delete test order on a third.
- [ ] **Step 2:** Walk the owner through it; fix what it finds on a new branch.
