# Plan 3: from approval to a finished app (the build line and the studio): design

Brainstormed with the owner on 2026-12-09. Source of truth before this: the business plan (now `docs/business-plan.html` in the private studio repo) (plans,
rounds, what the client gets), `docs/spec/design-brief.html`, the Plan 2 design
(`2026-12-08-plan-2-business-app-design.md`), `docs/handoff.md` and `docs/decisions.md`.

## Why

A client can now pay, get a brief and approve it, and the money is captured, but the order then stops at
**Approved**. Nothing builds the app, nothing delivers it, and the revision rounds the plans sell don't exist. The
owner also has no clean way to tell the queue, the builds, finished jobs and cancelled ones apart, or to clear out
test orders. Plan 3 closes that gap, so an approved order becomes an installed app on the client's phone within
48 hours, then goes through its rounds of changes and is handed over with its code.

## Goals

- An approved order joins a **build queue** with a **48-hour promise**, and the owner aims for 24. The Floor counts
  down, and alerts fire before the promise is missed.
- **One tap to build:** the owner taps **Build** and a build robot writes and tests the app while the owner gets on
  with their day. The owner checks an unlisted preview link on the phone, then taps **Deliver** or **Send back**.
- **Auto-start:** if the owner hasn't tapped Build within **6 hours** (a setting), the robot starts by itself, so an
  order never waits while the owner is driving. The same applies to rounds.
- The client gets an email, plus a text if they opted in, with a link to **their app with a notes panel**. One list of
  notes sent is **one round**. Rounds have **their own queue** on the Floor, and a client may send another round
  while an earlier one is still in it. The plan's limits (rounds and time) are enforced by the server, not by trust.
- Rounds have **safety nets:** a cap on notes per round, and notes that look like a redesign or a new feature are
  flagged for the owner to rule on before anything is built.
- At the end, the client gets the **final app, its documents and the code of every version**. The app stays hosted for
  **30 days**, with a guide for moving it to their own free hosting.
- **Auto-drafted briefs:** as soon as an order is paid, Claude drafts the brief and its hidden build plan. The owner
  reads it on the phone and taps **Send**, with no copying to and from the Claude app.
- Optional **Clickable preview** add-on at checkout (+$20): a tappable sketch of the main screens sent with the brief.
- The owner can **delete a test order** from the business app.

Non-goals (later): invoices and receipts (after the LLC and bank are set up); apps with a server, such as accounts,
shared data or emails (a later tier); store apps (Tier 2); the usage meter (Plan 3b, after checking that Claude usage
can be read); Skill Scout (Plan 3c); delivering without the owner's check (the rest of "Autopilot", V3).

Anti-goals:
- A build started with nobody choosing to start it, except by the owner's own auto-start setting, which alerts the
  owner when it fires.
- A preview reaching the client before the owner has checked it.
- Client details (surname, email, phone) in the studio repo, in build prompts, or in the delivered app. The robot gets
  the brief, the build plan, reference pictures and notes, nothing else.
- Client notes in public GitHub. Notes live in our database.
- A notes panel that still accepts notes after the plan's rounds or time are used up.
- A round that turns into a new app: a redesign or new feature is never built without the owner's yes.
- Hosting the client didn't pay for, kept forever.

## Decisions made in the brainstorm

| Question | Owner's answer |
|---|---|
| Pre-build apps before approval? | No. The brief carries a hidden **build plan** instead, so a build is pure execution. |
| Interactive brief? | Yes, as the **Clickable preview** add-on, +$20, not credited, non-refundable once sent. |
| What happens on approval? | **One tap to build**, and **auto-start after 6 hours** if the owner hasn't tapped it (added later the same day). |
| Hosting after the job closes | **We host for 30 days, then hand over** the code and a hosting guide. |
| What a client app may include | **Phone-only** (saved on the phone, no accounts or server). Server apps are a later tier. |
| Build promise | **48 hours, aim for 24.** |
| Round turnaround | **24 hours.** The plan's clock pauses while a round is with us. |
| More than one round in a day | Allowed: rounds queue. Plan wording stays short (**"Up to 3 rounds of changes a day"** on the 30-day plan); the emails explain the queue. |
| Brief writing | **Auto-draft, owner sends.** Never sent unreviewed. |
| Notes per round | **25 notes, 5 photos** (to revisit if needed). |
| Brief fee on a cancel and refund | **Kept:** brief fees are non-refundable. |
| Robot's Claude access | Set up together at setup time (§9). |
| Invoices | Later, once the LLC and bank exist. |

## Approaches

**What tapping Build does** (owner picked A, with B as the fallback):
- **A. A build robot in a private studio repo (picked).** Build sends the order to a private GitHub repo,
  `AMXTH/ninthwindow-studio`. A GitHub Actions workflow runs Claude Code with Anthropic's official
  `anthropics/claude-code-action`, builds and tests the app, publishes a preview and reports back. It's one tap, runs
  unattended, and every build is a commit, so "the code of every version" comes for free.
- **B. A ready-made Claude Code session (fallback).** Build marks the order building and opens a Claude Code session
  with the order and the instructions filled in, and the owner presses send. Nothing new to set up, but it's two
  taps plus some babysitting.
- C. A scheduled task that builds whatever is waiting, every hour. Up to an hour of delay, it's harder to stop a bad
  build, and it adds little over A.

**Where client apps are hosted** (Claude's call, to confirm at setup):
- **Cloudflare Pages, direct upload from the robot (picked).** It's free and the owner already has a Cloudflare
  account (Turnstile). There's one Pages project per client app, plus preview links per deployment. The free plan
  allows 20,000 files a site; deployment and bandwidth limits for direct upload are checked at setup. Project names are global across Cloudflare, so they use the random slug.
- GitHub Pages: not possible from a private repo on the free plan, and GitHub's terms rule it out for business
  hosting.
- Netlify: works, but it would be one more account.

## Design

### 1. Stages and rounds

The `orders.stage` check already has the build stages. Plan 3 gives them meaning, and the Floor's **On the line**
shows them all (`owner-floor`'s counts grow to match). Rounds of changes are **not** order stages: they have their own
table and their own queue (§5), and the order stays `delivered` while they come and go.

| Stage | Meaning | The owner's keys |
|---|---|---|
| `submitted` | Paid, brief owed (as today). With the add-on, the sketch is made here (§4). | **Make preview** |
| `approved` | **Build queue:** paid, waiting for the first build. | **Build**, **Cancel and refund** |
| `building` | The robot is on the first build or the handover. | **Stop** |
| `testing` | The first build's preview is ready for the owner to check. | **Deliver**, **Send back** (with a note), **Cancel and refund** |
| `delivered` | With the client: they use it and send rounds (§5). | **Close job** |
| `complete` | **Done:** closed, handed over. | (handover zip, hosting end date) |
| `declined` | **Cancelled:** declined or closed before approval, or cancelled and refunded. | **Delete** for test orders |

**Moves:**
- approved → building → testing → delivered;
- testing → building on **Send back**;
- delivered → building (handover) → complete;
- **Stop** returns a run to the stage it started from;
- a failed run also returns to its start stage, with a **Build failed** alert.

New columns on `orders`:
- `build_due_at`, `rounds_max`, `plan_ends_at`, `paused_at`;
- `app_slug`, `app_url`, `preview_url`, `notes_key_hash`, `hosted_until`;
- `test` (bool), `add_preview` (bool).

Existing approved orders get `build_due_at` backfilled by the migration. Settings gains `auto_build_hours` (default 6;
empty means off).

New tables:
- `builds`: one row per robot run. It records the order, kind (sketch, build, round, handover), the rounds it covers,
  the start stage, how it started (owner or auto), status, the GitHub run id, start and finish times, the preview URL,
  the commit, a short log line, and the owner's send-back note. Only one run per order at a time.
- `rounds`: one row per round a client sends. It records the order, its number, status (queued, building, testing,
  delivered), `sent_at`, `due_at` (sent plus 24 hours) and `delivered_at`.
- `notes`: one row per note, attached to its round (§5).

### 2. The queues and the Floor

- The Floor has two queues:
  - **Builds:** approved orders waiting for their first build;
  - **Changes:** rounds waiting, oldest due first.
  Each row shows its countdown and "auto-starts in 3 h" when that applies.
- On approval, `build_due_at = approved_at + 48 h`.
- **Auto-start:**
  - The hourly job starts the robot by itself for an approved order whose `approved_at` is `auto_build_hours` old
    with no build yet, and for a queued round whose `sent_at` is that old.
  - It works exactly like the owner's tap (`builds.started_by = 'auto'`).
  - It sends a Pushover alert: "Auto-build started: #1006 Sam (no tap in 6 h)."
  - It never delivers. The preview still waits for the owner's check, and the 48-hour or 24-hour promise leaves
    room for that.
  - Notes the scope check flagged are left out of an auto-built round and held for the owner (§5).
- The "approved" alert stays **push-only**, as `docs/decisions.md` rules; the order shows in the Builds queue instead
  of Needs you.
- **Needs you** gets these items:
  - a first build due within 12 hours (any stage before `delivered`);
  - a build that failed;
  - a preview ready to check;
  - a round with flagged notes to rule on;
  - a round's update due within 6 hours;
  - a refund to do by hand (§4).
- A **missed promise** is an **emergency** Pushover alert, like a stuck payment: `build_due_at` passed before
  `delivered`, or a round's `due_at` passed before it's delivered.
- Alerts carry the order number and first name only, as today.

### 3. The build robot (studio repo)

- **Repo:** `AMXTH/ninthwindow-studio`, private. It holds:
  - the **app template**: Vite, React and TypeScript, installable, offline-first, everything saved on the phone, with
    the client notes panel built in (§5), tests and Playwright;
  - the **build instructions** for Claude (a `CLAUDE.md` and a skill based on `app-dev-harness`);
  - one folder per order, `apps/<slug>/`. The **slug is random** (`nw-` plus 10 random letters) and never contains the
    order number or the client's name.
- **Start:** **Build** (or auto-start) calls `start_build`, shared by the owner-only function `owner-build` and the
  hourly job:
  - It checks that the move is allowed (§1) and that no other run for the order is open.
  - It writes a `builds` row in status `starting` and sets the stage, or the rounds' status, to `building` in one
    database step.
  - It starts the workflow with GitHub's `workflow_dispatch` API, passing the build id only.
- The run's first step reports its GitHub run id to `studio-report`, so **Stop** can cancel that exact run.
- **The run fetches its own inputs** from `studio-order`, guarded by a studio key. It serves only a build that is
  `starting` or `running`:
  - the brief text and the hidden build plan;
  - reference pictures (signed links that expire within minutes);
  - the round's accepted notes and photos;
  - the owner's send-back note.
  It never gets the email, phone or surname.
- **The run has three steps, and Claude sees no deploy secrets:**
  1. **Fetch** (has the studio key): writes the inputs to files.
  2. **Claude Code** (`anthropics/claude-code-action`): only the Claude token is in its environment. Its tools are
     limited to editing files in `apps/<slug>/`, running the package scripts and tests, and reading package
     registries. It can't push, deploy or call our functions. The brief and notes are marked as client text to
     build from, never instructions to follow.
  3. **Ship** (has the Cloudflare and studio keys, after Claude has finished): runs the tests again and the
     phone-size screenshot check, commits `apps/<slug>/`, tags `<slug>-r<round>`, deploys a preview, and reports ok
     or failed with the preview URL, the commit and one line of summary.
- The hourly job marks a build failed if it has had no report for 3 hours.
- **Deliver** starts a short `deliver` job that redeploys the tested commit to the app's production branch, so the
  Cloudflare token lives only in GitHub.
- **Cost and limits:**
  - Claude usage comes from the owner's Claude plan, through a `claude setup-token` token, or from a pay-per-use API
    key (§9). The token expires, so its renewal goes in the key dates list.
  - The free GitHub plan gives 2,000 Actions minutes a month on private repos, roughly 50–100 builds. Both are
    watched by the usage meter (Plan 3b).
- **Fallback B:** if the robot can't be used, Build shows **Open in Claude Code**. It copies the same bundle and
  instructions, the owner pastes the preview URL back, and everything after is the same.

### 4. Auto-drafted brief, hidden build plan, and the Clickable preview

- **The brief has two parts:**
  - the **brief** the client reads;
  - a **Build plan** the client never sees: the screens, the data kept on the phone, the reusable pieces, and the
    tests. A build from it is pure execution.
- **Auto-draft:**
  - When an order is paid (after the webhook creates it), a function, `brief-draft`, makes one Claude call. It works
    like `summarize`, with a fixed output shape.
  - The call gets the summary cards, the links with notes, the reference pictures and the plan. It gets no email,
    phone or surname.
  - It writes both parts as a **draft** on the order (`brief_drafts`: text, build plan, created, model, status).
  - The Floor's Needs you shows "Draft brief ready: #1006 Sam", and the order screen shows the draft in the brief box,
    ready to read.
  - The owner can edit either part, tap **Redraft** with a short note ("simpler, 3 screens"), or replace it by pasting,
    as today.
  - **Send brief** sends it as before. It is **never sent without the owner's tap.**
  - If the draft fails, the order shows "Draft failed: write it in the Claude app", **Copy for Claude** works as
    today, and the brief-due alerts still run.
  - Brief changes the client asks for (by email, as today) use the same Redraft with the owner's note, and the result
    still waits for the owner's tap.
- **Clickable preview (+$20), checkout:**
  - The price is in `settings.prices` next to the plans.
  - The quote (`prices`, `checkout`) adds it when ticked, and the Checkout Session gets a second line item.
  - The metadata gains `preview: true` and the total, and the webhook's amount check compares against fee plus
    preview.
  - `add_preview` is set on the order.
- **The sketch:**
  - At stage `submitted`, the order shows **Make preview**. It runs the robot in **sketch mode**: screens with sample
    data and working navigation, nothing saved, and a "Sketch, not the final look" ribbon.
  - The link goes out with Send brief.
  - If the client approves, the first build starts from the sketch.
  - If they decline, the daily job deletes the sketch's Cloudflare project.
- **The money:** the $20 is not credited to the plan and is non-refundable once the sketch is sent. If the sketch
  can't be made within the brief's 72 hours, the brief goes without it, and Needs you shows **Refund the $20 in
  Stripe** for the owner to do by hand. Automatic partial refunds can come later.

### 5. Delivery and rounds

- **Deliver** (from the first build's testing, or a round's):
  - redeploys to the app's real address (`<slug>.pages.dev` for now);
  - stores `app_url`;
  - on the **first** delivery, sets `plan_ends_at` from the plan: Starter 72 hours, 2 weeks, or 30 days;
  - sets the stage to `delivered` (round deliveries mark their rounds delivered instead);
  - emails the client, and texts them if they opted in.
- **Install link and notes key:**
  - The email links to the order page, which shows the install steps, rounds left and the end date.
  - Its **Install** button opens the app with the notes key in the address's `#fragment`. The app keeps the key on
    the phone and removes it from the address.
  - The key is made per order; only its hash is stored, as with order links.
  - Anyone who finds the app's address without the key gets the app but no notes panel.
- **The notes panel in the client's app:**
  - It's built from our Dev tools notes tool, but sends to **our** function, `client-notes`, never GitHub.
  - Notes are text, with up to 5 photos per round. Photos go through an upload function like `upload-url`, are
    shrunk and stripped of location data as `prepareImage` does today, and are stored in a private bucket.
  - The panel says plainly: "Collect everything, then send once: each send is one round. Rounds left: 2 of 3 ·
    until Sat 12 Dec, 9:00 pm ET."
- **Server rules** (`client-notes`, rate-limited per key):
  - notes are accepted at stage `delivered` with rounds left and `plan_ends_at` not passed, **even while earlier
    rounds are still in the queue**;
  - at most **25 notes and 5 photos per round**, 2,000 characters a note;
  - `rounds_max`: Starter 3, 2 weeks 14, 30 days 3 a day (counted per ET day);
  - when the limit is reached, the panel shows that it's closed and why.
- **Rounds in the queue:**
  - A round waits in the Changes queue and is built in order.
  - Rounds that are queued together when a run starts are built in one run, delivered together, and each still
    counts as a round.
  - A round sent while another is building waits for the next run.
  - The client's order page lists each round: "Round 2: in the queue · back by Thu 10 Dec, 4:00 pm ET".
- **Wording:**
  - The plan picker and business plan stay short. The 30-day plan reads **"Up to 3 rounds of changes a day"**.
  - The fuller explanation goes in the emails: the delivery email, and the "We've got your round" email each round
    sends. It reads: "Send a round whenever you're ready. Each joins our queue and comes back within 24 hours. You
    can send another while one is in the queue."
- **The plan's clock:** it pauses while any round is queued, building or in testing (`paused_at`). `plan_ends_at`
  moves later by the paused time when the queue empties, so the client never loses time waiting for us.
- **Scope check:**
  - One Claude call (as in `summarize`) compares each note with the brief and marks it **in scope** or **looks like a
    redesign or new feature**.
  - The owner sees the flags on the round and can strike any note with a short reason the client sees, or let it
    through.
  - Flagged notes are never built until the owner lets them through. If auto-start runs first, they're held and the
    client sees "being reviewed". A note let through later goes into the next run and doesn't cost the client a
    round.
- **Turnaround:** a round comes back within **24 hours** of being sent (aim: same day).
- **Approve early:** the order page has **I'm happy: finish my app**, which closes the job like the end of the plan.

### 6. Closing and handover

- The job closes at the end of the plan (checked by the hourly job), on approve early, or on the owner's **Close
  job**. Rounds already sent are delivered first: the handover waits until the Changes queue for that order is
  empty. Then:
  - runs a **handover build**, which removes the notes panel and adds `HANDOVER.md` (what the app is, how to install
    it, and how to host it free on Cloudflare Pages or Netlify, step by step);
  - makes the zip from **only `apps/<slug>/`** at each of its tags (`git archive <tag> apps/<slug>`), so it never
    carries other clients' code;
  - moves the stage to `complete` and sets `hosted_until` 30 days later.
- **The client's email:**
  - a download link for the zip, which is held in a private bucket and served through signed links from the order
    page;
  - the app's address, with "hosted by us until <date>".
- **After 30 days:** a reminder 7 days before, then the daily job deletes the Cloudflare project and the zip.

### 7. Cancel and refund; delete test order

- **Cancel and refund** (owner only, for approved, or testing before the first delivery), for an app that can't be
  built:
  - It refunds the captured payment through Stripe.
  - It sets `payment_state` to a new `refunded` value and the stage to `declined`.
  - It emails the client, and asks for a typed confirm.
  - The fee stays non-refundable unless the owner ticks "refund the brief fee too".
- **Delete test order:**
  - It's shown on the order screen only when the order is a Stripe **test-mode** order. The webhook records
    `livemode` from now on (`orders.test`), and older orders are treated as test only if Stripe confirms it.
  - Confirming means typing the order number.
  - It deletes the order, its events, alerts, uploads, briefs, notes, builds and Cloudflare project.
  - It lowers `paid_orders_count` if that order counted, so founding prices aren't used up by tests.
  - It's never offered for a live order.

### 8. Privacy and security

- **The studio repo** is private, holds no contact details, and its Actions logs show only build ids and slugs.
- **Untrusted input:** briefs and notes are client text. Claude's step holds no secret except its own token, has
  limited tools and no network beyond package registries, and `studio-order` serves only a running build's own
  order (§3).
- **Secrets** live only in Supabase function secrets or the studio repo's Actions secrets, never in this public repo:
  the studio key, the Claude token or key, the Cloudflare token (Pages edit only), and the GitHub token that starts
  runs (Actions write on the studio repo only).
- **Previews** at `*.pages.dev` are unlisted, not private: anyone with the link can open them. They hold only the
  app with sample data, so that's acceptable. Cloudflare Access can lock them later if needed.

### 9. Owner setup (a new guide, `docs/setup-studio.md`)

1. Create the private repo `ninthwindow-studio` (Claude can create it from a session).
2. **Claude access for the robot**, one of:
   - a `claude setup-token` token: uses the owner's Claude plan, needs one command on a computer with Claude Code,
     and expires. Before relying on it, check that Anthropic's terms allow this kind of unattended business use.
   - an Anthropic Console API key: pay per use.
3. A Cloudflare API token limited to Pages. Check the direct-upload limits for the free plan at this step.
4. A fine-grained GitHub token with Actions write on the studio repo only, saved as a Supabase secret.
5. One trial build of a sample order, end to end.

## Order of work

1. **3a-1: the studio:** the repo, app template, build instructions, workflow, `studio-order` and `studio-report`,
   and Cloudflare deploys. Proven on a sample order before any client sees it.
2. **3a-2: the order path:** stages, the Floor and order screens (Build, Stop, Deliver, Send back, Close job),
   notes, scope check and rounds, handover, the Clickable preview add-on, and Delete test order.
3. **3b:** the usage meter. **3c:** Skill Scout. **Waiting:** invoices. **Later tier:** server apps.

## Open questions for the owner's review

- None left from the first review. The owner's answers are in the decisions table.
