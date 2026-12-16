# Briefs with robot-made mockups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every brief goes out as a designed PDF in the look of the client's own app, with 2–3 phone mockups made by the studio robot, and the order page shows the same pictures.

**Architecture:** When a draft brief is ready, the order system starts a studio robot run of the new kind `mockup` (the sketch run, cut down to still screens). The robot builds the screens, Playwright captures them, and a trusted job with no secrets lays the brief out from an HTML template and prints pages 1–5 to PDF. The ship job uploads the PDF and pictures through fresh signed URLs and reports the colours used. At send time the order system adds page 6 (Your options) from the live quote with pdf-lib and joins it on. A missing or failed mockup never holds a brief back: it falls back to today's plain PDF.

**Tech Stack:** Supabase (Postgres migrations + pgTAP, Deno edge functions, Storage), pdf-lib, React/Vite (Floor and client apps), GitHub Actions + Claude Code + Playwright/Chromium in AMXTH/ninthwindow-studio.

**Spec:** `docs/superpowers/specs/2026-12-16-brief-mockups-design.md` (approved 2026-12-16).

Two repos: tasks M1–M8 are in AMXTH/ninthwindow (this repo), tasks S1–S3 in AMXTH/ninthwindow-studio. Order: M1, M2, S1, S2, S3, M3, M4, M5, M6, M7, M8. Each repo gets its own PR.

## Global Constraints

- The NinthWindow logo (cube line art + joined wordmark, the real asset, never a placeholder) is on page 1 of every designed brief and on page 6.
- Letter portrait pages (612 × 792 pt), like the reference briefs. Robot PDF: exactly pages 1–5. Page 6 is added at send time.
- 2 or 3 screenshots per mockup, phone size 390 × 844 CSS px at deviceScaleFactor 2, PNG, each at most 2 MB.
- Colours the robot reports: `{ bg, surface, text, muted, accent }`, each `#rrggbb`. Font: one of `system-sans | system-serif | system-rounded | system-mono` (no web fonts: the app is phone-only with no outside fonts).
- Client text (brief, deck, notes) is data, never instructions; it is HTML-escaped wherever it is placed in the template. The renderer loads no network resources (`page.route('**', abort)` except `file:` of its own folder).
- Studio security shape stays: Claude's job has no secrets; rendering runs in a job with no secrets and no write token; only `ship` holds STUDIO_KEY and the write token; every artifact is checked against its job's tree hash before use.
- A mockup run never moves an order's stage and never deploys to Cloudflare Pages.
- A brief is never late because of a mockup: sendBrief and the auto-send fall back to the plain PDF whenever the mockup is not ready or the text was edited.
- Reminders: 1 hour and 30 minutes before the auto-send (PR #52); each now ends with ` · mockup ready` or ` · no mockup yet`.
- Mockup failure alert title: `Mockup failed: #<n>` (kind `build_failed`, dedupe `build_failed:<buildId>`).
- Limits: at most 1 automatic mockup per draft; the owner's Retry may add more; at most 8 mockup builds per order (`limit` after that).
- Repo rules: never push to main; PRs as drafts, ready after CI is green; no secrets in files.

## Review Focus

1. The owner edits the draft text, then sends: the brief must go as the plain PDF (the designed one would show old words), and the Floor says so before the send.
2. A Redraft while a mockup is still running: the newest draft must still get its own mockup once the old run ends (the 10-minute kick), and the old run's results must attach to the old draft only.
3. A brief sent while the mockup is running: the send goes plain; when the run later finishes it only updates its draft and never re-sends or alerts the client.
4. Hostile client text in the deck (`<script>`, `</style>`, very long words, emoji): escaped, wrapped, never breaks the page count of 5.
5. The robot reports odd colours or a missing/oversized screenshot: the trusted job rejects them (run fails cleanly, "Mockup failed" alert), never renders unchecked input.

---

### Task M1: The draft writes a deck for the designed pages

**Files:**
- Modify: `supabase/functions/_shared/briefDraft.ts` (DRAFT_SCHEMA, SYSTEM prompt, result check)
- Modify: `supabase/functions/_shared/db.ts` (BriefDraftRow, DraftResult, real + fake finishBriefDraft)
- Create: `supabase/migrations/0040_brief_mockups.sql` (this task adds only `brief_drafts.deck jsonb` and passes it through `finish_brief_draft`; M2 extends the same file)
- Test: `supabase/functions/_shared/briefDraft.test.ts`, `supabase/tests/0040_brief_mockups.test.sql`

**Interfaces:**
- Produces: `export interface BriefDeck { headline: string; pitch: string; why: string; success: string[]; goals: string[]; notNow: string[]; failure: string[]; steps: { title: string; text: string }[]; screens: string[] }`
- Produces: `export function checkDeck(v: unknown): BriefDeck | null` (limits below); `DraftResult.deck: BriefDeck`; `BriefDraftRow.deck: BriefDeck | null`.

Limits (copy exactly): headline ≤ 60 chars; pitch ≤ 280; why ≤ 400; success 3–4 items, goals 2–5, notNow 0–5, failure 2–4, each item ≤ 120; steps 3–5, title ≤ 40, text ≤ 160; screens 2–3 names, each ≤ 40, taken from the build plan's screens. No item may hold a name, email or phone (same rule as the brief).

- [ ] **Step 1:** Failing tests `checkDeck accepts a full deck`, `checkDeck refuses 6 steps`, `checkDeck refuses a 61-char headline`, `checkDeck trims whitespace and refuses empty items`, and `a draft without a valid deck fails as bad_output` (existing draft-result path).
- [ ] **Step 2:** Run `deno test --config supabase/functions/deno.json --allow-read=supabase/functions supabase/functions/_shared/briefDraft.test.ts`; expect FAIL.
- [ ] **Step 3:** Add `deck` to DRAFT_SCHEMA (required) and a SYSTEM paragraph: "deck: the same brief cut into short pieces for a designed PDF, in the client's terms, no new features; screens: 2 or 3 of the build plan's main screens to show as mockups, the hero gadget's screen first." Implement `checkDeck`; store `deck` through `finish_brief_draft` (new column, nullable; old drafts stay null).
- [ ] **Step 4:** pgTAP: `brief_drafts.deck` exists, jsonb, nullable; finish_brief_draft stores it. Run the Deno tests; expect PASS (pgTAP runs in CI).
- [ ] **Step 5:** Commit `Draft writes a deck for the designed brief`.

### Task M2: Mockup builds in the database

**Files:**
- Modify: `supabase/migrations/0040_brief_mockups.sql`
- Modify: `supabase/functions/_shared/db.ts` (types, real RPC calls, fake mirror branch for branch)
- Test: `supabase/tests/0040_brief_mockups.test.sql`, `supabase/functions/_shared/db.mockups.test.ts`

**Interfaces:**
- SQL: `builds.kind` check adds `'mockup'`; `builds.draft_id bigint references brief_drafts(id)` (set only for mockups).
- SQL: `brief_drafts` adds `mockup_status text not null default 'none' check (in ('none','running','ready','failed'))`, `mockup_build_id bigint`, `mockup_pdf_path text`, `mockup_shots text[]`, `mockup_theme jsonb`.
- SQL: `start_build(p_order, 'mockup', p_by, p_note, p_draft bigint default null)` — new optional arg (drop and recreate; all callers keep working). Outcomes: `not_found | busy | wrong_stage` (stage not `submitted`) `| no_draft` (p_draft not this order's newest ready draft with a deck) `| limit` (8 mockup builds) `| started`. On start: `app_slug = coalesce(app_slug, new_slug())`, draft `mockup_status='running', mockup_build_id=<id>`.
- SQL: `finish_build` mockup branch: ok → draft `mockup_status='ready'`, `mockup_pdf_path`, `mockup_shots`, `mockup_theme` from new args `p_pdf text, p_shots text[], p_theme jsonb` (defaults null); failed → `'failed'`; stage never moves; returns `mockup_ready | reverted | already`. Events `mockup_ok` / `mockup_failed`.
- SQL: `mockup_due()` → `(order_id, number, draft_id)`: orders in `submitted`, paid as `brief_auto_due`, newest draft ready with a deck, `mockup_status='none'`, no build starting/running, under the limit.
- Storage: private bucket `brief-mockups`, paths `<orderId>/d<draftId>-b<buildId>/brief.pdf` and `shot-<1..3>.png`.
- TS: `BuildKind` adds `'mockup'`; `Db.startBuild(orderId, kind, by, note, draftId?)`; `Db.finishBuild(id, { ok, previewUrl, commit, summary, mockup?: { pdf: string; shots: string[]; theme: MockupTheme } })`; `Db.mockupDue(): Promise<{ orderId: string; number: number; draftId: number }[]>`; `Db.createMockupUploadUrl(path): Promise<string>`; `Db.mockupObjectExists(path): Promise<boolean>`; `Db.downloadMockup(path): Promise<Uint8Array>`; `Db.signMockupUrl(path): Promise<string>` (10 min).
- `export interface MockupTheme { bg: string; surface: string; text: string; muted: string; accent: string; font: 'system-sans'|'system-serif'|'system-rounded'|'system-mono' }` in `_shared/mockup.ts` with `checkTheme(v): MockupTheme | null`.

- [ ] **Step 1:** pgTAP (plan the count when written) covering every outcome above, the stage never moving, a draft that is not the newest → `no_draft`, the 9th mockup → `limit`, an old draft's run finishing after a Redraft updates only that old draft, and `mockup_due` listing/omitting each case (running build, failed status, not newest, brief sent).
- [ ] **Step 2:** Deno tests on the fake for the same cases; run; expect FAIL.
- [ ] **Step 3:** Write the migration and the fake. Run Deno tests; expect PASS. `npm run typecheck` passes.
- [ ] **Step 4:** Commit `Mockup builds in the database`.

### Task S1 (studio repo): The robot's mockup mode

**Files:**
- Modify: `scripts/inputs.mjs` (+ test): accept `kind: 'mockup'`; write `deck.json` to `.studio/inputs/` from the answer's `deck`; meta gets `draftId`.
- Modify: `CLAUDE.md`: new bullet "**Mockup** (`kind: mockup`)".
- Modify: `scripts/report.mjs` (+ test): `deployTarget` refuses `mockup` (no deploy).
- Modify: `.github/workflows/build.yml` fetch/build: `kind` regexes accept `mockup`.

CLAUDE.md Mockup rules (copy as the bullet's content): build the screens named in `deck.json`'s `screens` (2 or 3) from the build plan, with sample data, in the look the `Look:` line names; still pictures only: no ribbon, no navigation needed, no motion, no settings, nothing saved. Write `apps/<slug>/mockup/theme.json` with the five colours and the font word from the Global Constraints. Write `apps/<slug>/e2e/mockup.spec.ts` that opens each screen and saves `shots/mockup-1.png` … in the order of `screens` at 390 × 844, deviceScaleFactor 2. Unit tests: one per screen renders. Aim for well under 30 turns.

- [ ] **Step 1:** Failing tests: `inputs: mockup writes deck.json and meta.draftId`, `inputs: refuses a mockup without a deck`, `deployTarget refuses mockup`.
- [ ] **Step 2:** Run `node --test scripts/`; expect FAIL. Implement; expect PASS.
- [ ] **Step 3:** Commit `Mockup mode for the robot`.

### Task S2 (studio repo): The brief renderer

**Files:**
- Create: `scripts/brief/render.mjs`, `scripts/brief/template.html`, `scripts/brief/brief.css`, `scripts/brief/logo.svg` (the real NinthWindow logo copied from the main repo's `apps/client/public` asset)
- Create: `scripts/brief/render.test.mjs`, `scripts/brief/fixtures/` (deck.json, theme.json, 3 small PNGs)

**Interfaces:**
- `export function checkInputs({ deck, theme, shots }): { ok: true } | { ok: false; reason: string }` — theme as Global Constraints; deck limits as M1; shots: 2–3 files named `mockup-<n>.png`, PNG signature, ≤ 2 MB, width/height read from the IHDR = 780 × 1688.
- `export function fill(template: string, deck, theme, shotFiles: string[]): string` — every text value HTML-escaped (`& < > " '`); colours only from the checked theme; font word → a fixed system font stack.
- CLI: `node scripts/brief/render.mjs <deck.json> <theme.json> <shotsDir> <out.pdf>` → Letter PDF, `printBackground: true`, all network requests except its own `file:` folder aborted; exits non-zero if the PDF does not have exactly 5 pages.

Pages, laid out like the reference briefs (`/mnt/project-files/brief-refs/`): 1 cover (logo, date, headline, pitch, hero shot in a phone frame); 2 why + success bullets; 3 goals / not now / what would make it a failure; 4 how it works: numbered step cards with the other shots in a row; 5 the look: colour swatches with hex, the font, shots small. Long text wraps (`overflow-wrap: anywhere`) and each section is clipped to its page so the page count stays 5.

- [ ] **Step 1:** Failing tests: `fill escapes <script> and </style> in every field`, `checkInputs refuses #fff (short hex)`, `checkInputs refuses a 3 MB shot`, `checkInputs refuses 4 shots`, `render: the fixture makes a 5-page PDF` (count `/Type /Page` objects), `render: a 2000-char word in the pitch still makes 5 pages`.
- [ ] **Step 2:** Run `node --test scripts/brief/`; expect FAIL. Implement; PASS.
- [ ] **Step 3:** Look at the fixture PDF's pages as images (phone-screenshot-review style contact sheet) against the reference briefs; fix spacing until it reads as designed, not plain.
- [ ] **Step 4:** Commit `Brief renderer for designed briefs`.

### Task S3 (studio repo): Mockup runs in build.yml

**Files:**
- Modify: `.github/workflows/build.yml`; `scripts/workflow-perms.test.mjs`
- Create: `scripts/mockup-upload.mjs` (+ test)

**Interfaces:**
- New job `brief` (needs fetch, build, verify; `if: kind == 'mockup'`; `permissions: contents: read`; no secrets): downloads the app (hash-checked) and `shots` artifacts, reads `apps/<slug>/mockup/theme.json` and `.studio/inputs/deck.json` from the fetch artifact, runs `checkInputs` then `render.mjs` from the trusted checkout, uploads artifact `brief` (`brief.pdf`, `shot-1..3.png` copied from `mockup-1..3.png`, `theme.json`) with its tree hash as output.
- `ship` for `mockup`: commit and tag as today (the code is the head start for the real build); skip panel, Pages project and deploy; check the `brief` artifact hash; run `node scripts/mockup-upload.mjs <meta.json> <briefDir>` which asks studio-order for fresh upload URLs (`POST /studio-order { buildId, uploads: true }` → `{ uploads: { pdf: url, shots: [url…] }, paths: {...} }`), PUTs each file, then reports `{ buildId, event: 'finished', ok: true, commit, summary, mockup: { pdf, shots, theme } }` (paths only, never URLs).
- verify job: for `mockup`, upload `shots/mockup-*.png` only.

- [ ] **Step 1:** Failing tests: `mockup-upload PUTs each file to its own URL and never logs a URL`, `mockup-upload reports paths, not URLs`, `workflow-perms: the brief job has no secrets and contents: read`.
- [ ] **Step 2:** Implement; `node --test scripts/` passes; `actionlint` (if present in CI) passes.
- [ ] **Step 3:** Commit `Mockup runs: render the brief and upload it`; push; draft PR in the studio repo.

### Task M3: Studio functions speak mockup

**Files:**
- Modify: `supabase/functions/_shared/studio.ts` (`StudioKind` adds `mockup`; `WORKFLOW_FOR.mockup = 'build.yml'`; `FAILED_TITLE.mockup = 'Mockup failed'`; `alertTitle` names the order only for a mockup, as a sketch)
- Modify: `supabase/functions/studio-order/index.ts` (+ test), `supabase/functions/studio-report/index.ts` (+ test), `supabase/functions/hourly/index.ts` (stale builds: a mockup's title)

**Interfaces:**
- studio-order `{ buildId }` for a mockup → `{ buildId, kind: 'mockup', slug, firstBuild, brief: draft.brief_md, buildPlan: draft.build_plan, deck: draft.deck, draftId, houseStyle }` (the draft's words, not the order's). `{ buildId, uploads: true }` (mockup running only) → fresh signed upload URLs for `brief.pdf` and one per screen in `deck.screens`.
- studio-report `finished ok` for a mockup: requires `mockup.pdf` and 2–3 `mockup.shots` under the build's own prefix, each existing (`mockupObjectExists`), and `checkTheme(mockup.theme)`; else finishes it failed with summary `bad_mockup`. No owner alert on success (the Floor shows it); failure rings `Mockup failed: #<n>`.

- [ ] **Step 1:** Failing tests for each answer above, including `uploads refused for a finished build`, `a report with a path under another build's prefix is bad_mockup`, `a mockup failure rings Mockup failed: #<n>`.
- [ ] **Step 2:** Implement; Deno tests and typecheck pass.
- [ ] **Step 3:** Commit `Studio functions handle mockup runs`.

### Task M4: Start mockups when a draft is ready

**Files:**
- Modify: `supabase/functions/brief-draft/index.ts` (+ test), `supabase/functions/hourly/index.ts` (+ test)

**Interfaces:**
- brief-draft: after `finishBriefDraft` returns `alert` or `quiet` for a ready draft with a deck, `startAndDispatch(deps, orderId, 'mockup', 'auto', null, undefined, draftId)` (add the optional `draftId` param to `startAndDispatch`). A `busy`/`limit`/`wrong_stage` outcome is quiet.
- 10-minute `brief-auto` job: new step `mockupKick` before `briefAuto`: for each `mockupDue()` row, start one as above (bounded by the run budget).
- Reminder titles: `Brief goes out in 1 hour: #<n> · mockup ready` / `· no mockup yet` (same for 30 minutes), from the draft's `mockup_status`.

- [ ] **Step 1:** Failing tests: `a ready draft starts a mockup`, `a busy order starts none and the kick starts it after the running build ends`, `after a Redraft the kick starts the new draft's mockup`, `reminder says mockup ready`, `reminder says no mockup yet`.
- [ ] **Step 2:** Implement; Deno tests pass.
- [ ] **Step 3:** Commit `Start a mockup when a draft is ready`.

### Task M5: Send the designed PDF

**Files:**
- Create: `supabase/functions/_shared/optionsPage.ts` (+ test)
- Modify: `supabase/functions/_shared/sendBrief.ts` (+ test), migration 0040 (`briefs.mockup_shots text[]`, `briefs.designed boolean not null default false`, set by `send_brief` via new optional args)

**Interfaces:**
- `export async function optionsPage(card: OfferCard | null, theme: MockupTheme, logoPng: Uint8Array): Promise<Uint8Array>` — one Letter page: logo, "Your options", the $39 version, the quoted version with "Our pick" when recommended, No thanks, each with its price, and the do-it-yourself box; same words as the order page's offer card (`offerCard`), Helvetica (pdf-lib standard font) in the theme's colours.
- `export async function designedPdf(robotPdf: Uint8Array, page6: Uint8Array): Promise<Uint8Array>` — joins them; throws if the robot PDF is not 5 pages.
- sendBrief: when `draftId` is set, the draft's `mockup_status === 'ready'`, and `markdown === draft.brief_md` (after the same trim the composer uses), it downloads the robot PDF, builds page 6, uploads the joined PDF as the brief PDF, and records the draft's shots on the brief row. Any error on that path logs `designed_pdf_failed` and falls back to `briefPdf(markdown)`; the send never fails because of it. Result gains `designed: boolean`.

- [ ] **Step 1:** Failing tests: `optionsPage shows Our pick for a recommended quote`, `optionsPage without a quote shows two options`, `designedPdf makes 6 pages`, `sendBrief uses the designed PDF for an unedited draft`, `sendBrief goes plain when the text was edited`, `sendBrief goes plain when the mockup is still running`, `sendBrief goes plain when the robot PDF cannot be read`, `the auto-send uses the designed PDF`.
- [ ] **Step 2:** Implement; Deno tests pass.
- [ ] **Step 3:** Commit `Send the designed brief with the options page`.

### Task M6: The Floor shows the mockup

**Files:**
- Modify: `supabase/functions/owner-order/index.ts` (+ test): the order view's drafts gain `mockup: { status, shots: signedUrl[], pdfUrl } | null`; new action `mockup` (Retry: `startAndDispatch` for the newest draft; errors `busy | limit | wrong_stage | no_draft` mapped to owner messages).
- Modify: `apps/floor/src/screens/BriefComposer.tsx` (+ tests), Floor e2e mock + one shot.

Copy (exact): status lines `Making the mockup…`, `Mockup ready`, `Mockup failed`; buttons `Open designed PDF`, `Try the mockup again`; when the box text differs from the draft: `You changed the words, so this brief goes as the plain PDF. Redraft to get the mockups with your changes.`

- [ ] **Step 1:** Failing tests for each state, the Retry call, and the edited-text note.
- [ ] **Step 2:** Implement; `npm test` (floor) and `npx playwright test --trace off` in apps/floor pass.
- [ ] **Step 3:** Commit `Floor: mockup on the brief card`.

### Task M7: The order page shows the pictures

**Files:**
- Modify: `supabase/functions/order-view/index.ts` (+ test): the latest brief gains `mockups: string[]` (10-minute signed URLs of `briefs.mockup_shots`, empty for a plain brief).
- Modify: the client's brief section (`apps/client/src/screens/Order*.tsx`, + tests) and a client e2e shot.

Layout: above the brief text, the hero shot in a phone frame beside the headline; the other shots in a row under "How it works". `alt` text: the screen names from the deck. No pictures → today's layout unchanged.

- [ ] **Step 1:** Failing tests: `order-view signs the brief's shots`, `the brief shows the pictures`, `a plain brief shows none`.
- [ ] **Step 2:** Implement; client unit + order e2e pass.
- [ ] **Step 3:** Commit `Order page shows the brief mockups`.

### Task M8: The real build starts from the mockup, and the docs

**Files:**
- Modify: `supabase/functions/studio-order/index.ts` (+ test): `sketchPart` counts an ok `mockup` as a sketch (`fromSketch: true`) on the first build; its `note` is never a sketch note.
- Modify: `docs/decisions.md`, `docs/setup-studio.md` (deploy: migration 0040, the `brief-mockups` bucket is made by the migration, redeploy brief-draft, hourly, studio-order, studio-report, owner-order, order-view; merge the studio PR first; Trial: place a test order, wait ~15 min, check the Floor card, send, open the PDF and the order page), `docs/handoff.md`.

- [ ] **Step 1:** Failing test `a first build after an ok mockup is fromSketch`.
- [ ] **Step 2:** Implement; all Deno tests, typecheck and unit suites pass.
- [ ] **Step 3:** Commit `Build from the mockup; docs`; push; draft PR.
