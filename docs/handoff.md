# Handoff: where NinthWindow stands

Read this first in a new session. It is the bridge between sessions. Everything else it points to is in this repo.

## Done

- **Plan 1 (foundation + client site)** is complete, reviewed and merged to `main` (2026-12-06).
  - Plan: `docs/superpowers/plans/2026-12-06-plan-1-foundation-client-site.md`.
  - Every ruling and deferral: `docs/decisions.md`. The "Deferred after final review" section is the to-do list for later plans.
  - Owner setup guide: `docs/setup.md`.
- **First deploy and live fixes (2026-12-07).** Setup §3–9 is done, and the site is live in Stripe's sandbox. On the first test, every save failed with a 500: new Supabase projects don't give `service_role` table access, which migration 0011 fixed. The owner then reviewed the summary and plan screens, which led to the per-card summary updates and the plan lines (migration 0012, design and plan dated 2026-12-07). The owner test session (setup.md §10) continues from step 1.
- **Pearl cube, intro, order page and email summaries (2026-12-07).** The owner's second test led to: the pearl cube on the question pages and the Thank you page, an intro after Begin, pearl app icons, a fuller order page, and the client's request in the order and save-for-later emails, with replies going to `team@ninthwindow.app` (ImprovMX, set up). Design and plan are dated 2026-12-07. Marketing material should use the pearl cube images (`apps/client/public/icons/icon-512.png`, `email-cube.png`).
- **Plan 2 (the business app) is built, merged and deployed (2026-12-08, PR #11).** Migrations 0013–0020 and the new functions deployed green. The setup guide is now split: `docs/setup.md` (client site) and `docs/setup-business-app.md` (business app, steps 1–7). The owner is working through the business app guide now.
  - What it is: the Floor at `ninthwindow.app/floor/` (an installable app, passkey sign-in with an email-link recovery); sound-coded Pushover alerts with an email fallback and an hourly job; sending a brief and up to 3 updates (PDF copy, email, optional text); close an order for the client; key renewal reminders and settings; one client-confirmed second chance when a card hold runs out, then brief-only; optional order-update texts (off).
  - Plan: `docs/superpowers/plans/2026-12-08-plan-2-business-app.md`. Spec: `docs/superpowers/specs/2026-12-08-plan-2-business-app-design.md`. Every ruling: `docs/decisions.md`, section "Plan 2: the business app".
  - Plan 1's carry-overs N-1, N-2, M-6 and M-8 and the stale `stripe_payment_method` are done. Still open from the Plan 1 list: M-7 (`clientIp` headers, checked in setup.md 10 step 10), the contract-test recommendation, and T12.
  - Not yet run against the real services: Twilio. Pushover, the hourly job, UptimeRobot's Emergency alerts, the owner sign-in and the Supabase passkeys beta were checked on 2026-12-09. The owner list below is what finishes that.
- **Eastern time (2026-12-08, branch `claude/keen-euler-w2t78z`).** The Floor shows every date and time in Eastern, labelled ET, whatever the phone is set to. Client emails and texts say ET too (owner confirmed), so both sides quote the same time. Ruling: `docs/decisions.md`, "The business runs on Eastern time".
- **Dev tools attachments (2026-12-09).** Notes in `/dev/` and the Floor can carry photos and documents. The files go to the private repo `AMXTH/ninthwindow-notes`; the public issue links them. At the start of a session, add that repo (add_repo) to open a note's files. The owner must add the notes repo and **Contents: Read and write** to the Dev tools token (setup.md §9). The updated `app-dev-harness` skill (with attachments standard) was sent to the owner to upload in claude.ai.
- **Plan 3a-1 (the studio build robot) is built, merged, set up and proven (2026-12-09).** PRs AMXTH/ninthwindow#22 and AMXTH/ninthwindow-studio#1 (plus the artifact-path fix, AMXTH/ninthwindow-studio#2) are merged; `docs/setup-studio.md` steps 1–8 are done. The owner's trial order #1007 went Approved → Build → Preview → Send back → second build. An approved order has a Build panel on the Floor (build plan, Build, Stop, preview, Send back), (history: builds auto-started after `auto_build_hours` (6); now 3 hours, and Plan 4a has no Clickable preview or $20 preview), and the hourly job fails silent builds. The robot is the private repo `AMXTH/ninthwindow-studio` (a GitHub Actions workflow runs Claude, tests, publishes a preview to Cloudflare Pages and reports back). Add it to a session with add_repo; this session can read its Actions runs and logs through `gh api`.
  - Plan: `docs/superpowers/plans/2026-12-09-plan-3a-1-studio-build-robot.md`. Spec: `docs/superpowers/specs/2026-12-09-plan-3-build-and-delivery-design.md`. Rulings: `docs/decisions.md`, "Plan 3a-1". Setup: `docs/setup-studio.md`.
- **Plan 3a-2 (the order path) is merged, deployed and proven (2026-12-11).** PRs AMXTH/ninthwindow#27 and AMXTH/ninthwindow-studio#3. The owner ran Trial 2 on order #1008 (build, deliver, a round with two Send backs, I'm happy, handover, Send to client, Download), a Cancel and refund order, and Delete test order. The first real build passed. (Its outbound-network block later turned out to be audit only, never blocking: see Plan 3a-3 below.) Trial fixes merged: AMXTH/ninthwindow-studio#4 (handover zip folder), AMXTH/ninthwindow-studio#5 (Start here.html in the zip, HANDOVER.md kept), AMXTH/ninthwindow#40 (I'm happy alert and guard, plain handover lines, live refresh, shorter round email, 0028 test-order backfill, red overdue cards, three idle sign-out fixes; closes #37-#39). The Cloudflare studio token was remade on 2026-12-11 as an account API token (Cloudflare Pages: Edit). Rulings: `docs/decisions.md`, "Plan 3a-2". Setup and Trial 2: `docs/setup-studio.md`.
- **Plan 3a-3 (drafted briefs, the Clickable preview, the locked robot) is built and waiting for the owner (2026-12-12).** PR AMXTH/ninthwindow#42 and the studio PR, both on branch `claude/project-thread-wowxcz`. The owner merges the studio PR first, then #42, waits for Deploy Supabase, then runs Trial 3 (`docs/setup-studio.md`, "Plan 3a-3" and "Trial 3"). Rulings: `docs/decisions.md`, "Plan 3a-3".
  - What it is: Claude drafts each paid order's brief and build plan (Redraft with a note, Use as example); a $20 Clickable preview the robot makes as a sketch at `https://sketch.<slug>.pages.dev`; fold-out order sections that open what needs the owner.
  - **The egress finding:** harden-runner never blocked anything (it drops to audit on a private repo without a StepSecurity subscription), so Trial 2 did not prove the block. The owner chose on 2026-12-12 to lock it ourselves: Claude runs as its own user `claudebot` behind a firewall that allows only Anthropic's API addresses, with sudo and Docker off before client text arrives. Untested on a real runner until Trial 3.
  - **The house style** lives in `docs/house-style.md`; `supabase/functions/_shared/houseStyle.ts` is a copy for the functions (a test fails on drift) and goes to the robot with every build. The owner's three skills (tactile-gadget-ui, app-dev-harness, digital-root-symmetry) are copied **by hand** into the studio repo's `house/` folder: refresh that copy by hand whenever the owner changes a skill. The digital-root copy has the owner's name replaced with "the owner". This public repo holds only short summaries.
- **Plan 4a (the $39 start and two paths) is built and waiting for the owner (2026-12-15).** PR AMXTH/ninthwindow#46, branch `claude/project-thread-m7ko8y`. The owner merges it, waits for Deploy Supabase and Deploy client (migrations 0030 to 0034, the new `order-full` function, no new secrets, no new Stripe events), then runs Trial 3 from step 4 (rewritten for Plan 4a) and **Trial 4** (`docs/setup-studio.md`, "Plan 4a" and "Trial 4"). Rulings: `docs/decisions.md`, "Plan 4a". Spec: `docs/superpowers/specs/2026-12-15-pricing-two-paths-design.md`.
  - What it is: one $39 start ($15 fee + $24 hold); every brief carries a quoted option (full version for a trimmed idea, recommended version for one that fits); the client picks the quoted version, the $39 version or "No thanks"; Path 2 is paid half at the start and half when happy, with a queue and finish dates; briefs go out within 24 hours and send themselves 3 hours after the draft is ready.
  - **Plan 4a replaces the old plans and the Clickable preview on the client site.** The older notes in this file about the $20 preview, the 72-hour brief and the three plans are history. Old orders keep working.
  - **Next, in order:** (1) the owner resumes Trial 3 and runs Trial 4; fix what they find. (2) **Plan 4b in the studio repo** (`AMXTH/ninthwindow-studio`; add it to the session with add_repo): the starter app (notes harness, voice mind dump, Send to my AI, security basics, the Claude Code mod), pinning Sonnet for builds with the Opus rescue, and the handover harness ("Keep building with your own AI"). (3) The **game-theory stress test** of the pricing and queue rules (what a client, or a rival, could do to game the quote, the hold, the queue and the halves), then adjust.
  - Known small items from Plan 4a: the order token sits in the half-payment session's URLs (accepted); a first first-half session that fails with a 500 shows no Pay button for up to 24 hours (Stripe caches it). Both are in decisions.md.
- **Brief mockups (designed briefs with robot-made pictures) are built and waiting for the owner (2026-12-16).** PRs on branch `claude/project-thread-m7ko8y` in both repos (this one, and AMXTH/ninthwindow-studio). The owner merges the **studio PR first** (the brief job runs `main`'s renderer), then this one, waits for Deploy Supabase (migration 0040, functions `brief-draft`, `hourly`, `studio-order`, `studio-report`, `owner-order`, `order-view` and those sharing changed files; the private `brief-mockups` bucket is made by the migration), then runs **Trial 5** (`docs/setup-studio.md`, "Brief mockups"). Rulings: `docs/decisions.md`, "Brief mockups". Spec and plan: `docs/superpowers/specs/2026-12-16-brief-mockups-design.md`, `docs/superpowers/plans/2026-12-16-brief-mockups.md`.
  - What it is: on a $39 order (plan `basic`) only, a ready draft starts its mockup run at once (about 10 to 20 minutes, about $1 to $2; the 10-minute job is a fallback, skips a draft whose auto-send is under 25 minutes away and never restarts a failed one); the Floor's brief card shows "Making the mockup…" (with "Stop the mockup"), "Mockup ready" with the pictures, or "Mockup failed" with "Try the mockup again"; Send and the auto-send use the designed PDF (hero picture on page 1, the others on page 4, all small on page 5, page 6 Your options) only for an unedited draft on a $39 order with an active hold, else the plain one; once the mockup is ready the Floor notes when edited words mean a plain PDF; a draft whose deck is missing or invalid is still ready and just goes plain; Redraft starts a fresh mockup only before the first brief is sent; reminders end "mockup ready" or "no mockup yet"; Delete test order clears the order's mockup files too; the order page shows the pictures on the brief card; the first real build starts from the mockup's code (`fromSketch`). The designed send logs `designed_pdf_ms`: Trial 5 asks the owner for that number (Edge CPU).
  - Small items for later: the order page shows the pictures on the brief-stage card only.
- **Working agreement:** `CLAUDE.md`. Branches and pull requests only; remind the owner when a pull request is waiting.

## Start here next session

0. **Brief mockups wait for the owner** (see Done): studio PR first, then the main PR, wait for Deploy Supabase, then Trial 5. Remind the owner the pull requests are waiting.
1. **Plan 4a waits for the owner's merge, deploy and Trial 4** (see Done, and remind the owner that PR #46 is waiting). Trial 3 is paused at step 4 and resumes after the deploy.
2. **Plan 3a-3 waits for the owner's merges and Trial 3** (see Done). Remind the owner: studio PR first, then #42, then wait for Deploy Supabase before any build. After Trial 3, fix what it finds, then **next is Plan 3b** (the usage meter). **Deferred from 3a-3** (small; the final review may have fixed some):
   - drafts: `<` and `>` are stripped from drafts (hurts arrows and Markdown in build plans); the first name is replaced in any case, so names that are common words ("Will", "May") get changed; example briefs only lose the current client's first name;
   - the preview: declining while a sketch runs does not stop the sketch first; a later send that carries an ok sketch leaves an earlier "Refund the $20" row open (so don't refund a $20 that is now kept); the report does not insist a sketch's address is `https://sketch.<slug>.pages.dev`;
   - the robot: GitHub's 500 MB artifact storage (about 285 MB per build while it runs, so one build at a time); the CLI is pinned (update version and hashes together by hand); Anthropic's API addresses are written into `scripts/claude-sandbox.sh`.
   **Follow-ups from 3a-2:** (a) done in 3a-3 (the robot's own firewall); (b) track the Stripe `refund.failed` webhook; (c) done 2026-12-21 (the daily job's `clientData` step, 90 days; decisions.md); (d) parked small items: the expired `nw-floor-auth` hint wording, the `shortDate` import circle, the Floor home list does not poll while jobs run, `close_job` and the `rounds_open` check in order-app are not one transaction. **Owner's Floor notes waiting:** GitHub issues #29-#36 (owner said later). **Owner ideas to plan:** a paid add-on to keep the notes panel after the handover (about $9; the card is already saved for off-session charges), and the "the app doesn't end with us" marketing angle.
3. **Business app setup is done except Twilio (step 6).** Steps 1 to 5 and 7 were done on 2026-12-09 (step 7: the Dev tools token's key date is on the Floor; check 3, the daily clean-up counts, was asked for the owner's first look). **Remind the owner about Twilio** (business guide step 6, optional, owner asked for the reminder on 2026-12-09): the toll-free number's approval takes days, so it is worth starting before client texts are wanted. Lessons from setup are in the guide: Site URL before the invitation; Resend SMTP for Supabase Auth emails; the Passkeys page; Google Password Manager's passkey reset on the owner's Samsung. The owner reads files on a phone: send files with the file-send tool, or give GitHub links, not bare paths.
4. **Test orders:** use the Floor's Delete test order (it removes the Cloudflare preview too). Migration 0028 marked the older Stripe test-mode orders (#1005 and earlier) as test orders. Order #1008 is the Trial 2 order.
5. **Small leftovers from the Plan 2 review** (not urgent): alert titles show internal names ("stuck fee paid") instead of plain words; on narrow screens the Dev tools tab partly covers the Floor's "All orders" link; Android asks once before several photo downloads.

## Source of truth for what to build

- `docs/spec/design-brief.html`: the approved design brief. Its mockups are in `docs/spec/mockups/`, and screenshots in `docs/spec/shots/`.
- The business plan is `docs/business-plan.html` in the private studio repo (moved there 2026-12-22: it holds prices, pay and plans that are not for the public).
- `docs/backlog/studio-skill-scout.md`: the Skill Scout feature for the /studio mod (Plan 3), plus the "burger joint" positioning note. Market to everyone, not only people who can't build apps. That note still needs folding into the business plan.

## Owner decisions since the brief

- Slogan: "Your app. Your way.", with one phrase above the other.
- Logo: the line-drawing cube beside the joined wordmark **Ninth**Window (bold "Ninth"). It appears in the app header, and it must not be dropped from any screen that shows the wordmark.
- Main address: `ninthwindow.app`. `ninthwindow.com` forwards to it.

## Next plans

- **Next: Plan 3b** (usage meter), then 3c (Skill Scout). Plan 3a-3 (drafted briefs, the Clickable preview) is built and waits for Trial 3.
- **Plan 3:** the /studio mod, the usage meter, and Skill Scout. The usage meter must split client-order usage into build and revision work (owner request: "Owner requests for Plans 3 and 4" in `docs/decisions.md`).
- **Plan 4:** Money, Insights, Shelf, Plan, and the Upgrade Advisor. Revision costs are weighed against the price, labor and expenses (same request).
- **Brainstorm with the owner:** what else each tier could include, without piling on options (owner request, 2026-12-07). Today the tiers differ only in revisions.
- **Brainstorm with the owner: NinthWindow as a free store app with a subscription (owner idea, 2026-12-07).** A free Google Play app (Apple later, if its review is more involved) so a client can order a new personal app whenever they like, probably on a three-tier subscription. Talk it through in the business plan area before any build. Points to settle: what a subscription includes against today's one-off plans; Google's and Apple's in-app billing rules and fees for selling digital services inside a store app; wrapping the existing site (already an installable web app) for Play as the cheap first step; and how it fits the tier brainstorm above.
- **Brainstorm terms and agreements (owner request, 2026-12-09):** whether NinthWindow needs client terms of service, a privacy policy, a refund policy (brief fees are non-refundable), and an agreement covering who owns the app and code at handover, what a round of changes covers, and hosting ending after 30 days. If they're needed, decide how to write them (template, lawyer review) and how clients accept them (a checkbox at checkout, a link on the order page). Best done alongside the LLC set-up, before the first real client.
- **Brainstorm SEO for the site (owner request, 2026-12-09, when the time comes):** how clients find `ninthwindow.app` (search, page titles and descriptions, a sitemap, the share preview), and how it fits the marketing plan. Raise it before going live (setup.md §11) or when marketing starts.
- **Security watch (owner idea, 2026-12-09, later build):** our own "antivirus" for every Ninth Window site and service: it watches for hacking attempts, bot floods (many requests from one place), failed sign-ins, studio key misuse and similar. On the Floor it shows charts of how many threats, what type and where from, and the advisor reads the data and recommends fixes when needed. Starting points already exist: the per-IP rate limits on the functions, Supabase and Cloudflare logs, and UptimeRobot. Brainstorm it before building.
- **"Nine", the Floor advisor (owner idea, 2026-12-09, later build):** the advisor becomes Nine, a voice assistant in the spirit of an always-on business co-pilot. The owner can call her up any time to talk things through. She knows the apps and the business in real time from company data (orders, builds, alerts, money, settings, docs and plans) but never clients' personal data. Her icon is the cube, and she has a warm feminine voice of her own (an original voice, not an imitation of a real actor) and a personality. Underneath she is Claude through the API, with our own instructions and filter. To settle in the brainstorm:
  - voice in and out (the browser's speech features or a speech service) and hands-free use while driving;
  - how she stays current (live reads of the database rather than "training");
  - what she may only read and what she may do (suggested: read-only at first);
  - cost per conversation;
  - how her filter keeps client personal data out.
- **Floor auto sign-out when idle (owner request, 2026-12-09, small build):** sign the owner out of the Floor after 5 minutes with no activity, adjustable in Settings. Activity means taps, scrolling and typing, so reading and scrolling through an order counts as active. Suggested: a short "Still there?" warning about 30 seconds before sign-out, which any tap dismisses. Also sign out (or ask for the passkey again) when the app comes back after being in the background longer than the limit. Signing back in uses the passkey as usual.
- **Floor polish from the first trial (owner requests, 2026-12-09, small build; pair with idle sign-out):**
  - *After Send brief, go back to the order.* Today the button greys out and a "sent" message appears below it, which left the owner unsure what happened. Keep the message, then return to the order screen so the new stage (Brief) shows at once.
  - *Tappable "On the line" counts.* On the Floor home, tapping New, Brief or Approved jumps to the order list filtered to that stage (or scrolls to that group).
  - *Colour-coded stages in the order list,* so orders don't get lost. Owner's suggestion: New red, Brief orange/yellow, Approved green. To settle in the build: a colour for Building/Testing and the later stages, and pairing each colour with its stage word or a shape so it reads in sunlight and for colour-blind eyes (red can also read as "error", so New might be a strong coral or use a dot plus the word).
  - *Brief card preview on the client's page* (Claude's note, owner to decide): the one-line gist under "Read the brief" comes from the client's own summary, not the owner's brief. Option: take it from the brief's first line instead.
- **The final delivery email as a sales moment (owner idea, 2026-12-09, talk it through):** when the client gets the final app and code (the handover email, Plan 3 §6), include (1) an offer for the subscription model, once it exists (see the store-app subscription brainstorm above), next to the download link; (2) a request for a review; and (3) the job goes onto our portfolio page, added by us, with screenshots of the app, the task and what it accomplished, never client personal details (and with the client's permission; see `docs/backlog/portfolio.md`).
- **Learning from rounds (owner idea, 2026-12-10, after 3a-2):** the advisor reviews incoming revision rounds for changes asked for often and for features or design ideas that get praised or criticized, and turns them into skill suggestions or template upgrades (with Skill Scout, Plan 3c, or Nine). 3a-2 tags each note line with a kind so this has data to read. Only note text and tags, never client details; mention it in the client terms.
- **Portfolio page (owner idea, 2026-12-08, not scheduled):** our own apps and, later, finished client work with reviews, in two tabs. Notes: `docs/backlog/portfolio.md`. Brainstorm it once there is something to show.
- **Revision model, for Plan 2 and later:** the business plan's offer section ("How revisions work"). Starter: 3 rounds within 72 hours. 2 weeks: up to 14 rounds. 30 days: changes any day, up to 3 rounds a day.

How to start Plan 3: brainstorm it with the owner first (the brainstorming skill), then write the plan into `docs/superpowers/plans/`, then build it with subagent-driven development, as in Plans 1 and 2.

## Owner to do for the business app (Plan 2; `docs/setup-business-app.md`)

After the pull request is merged and deployed (setup.md 9), these are the owner's. Nothing here was verified against the live services.

- **Unverified, check each on screen:**
  - [x] **The Supabase passkeys beta switch** (business guide step 5, 2026-12-09): Authentication → Passkeys, relying party ID `ninthwindow.app`, origin `https://ninthwindow.app`. Fingerprint sign-in works on the owner's phone.
  - [x] **UptimeRobot's Emergency-priority alerts** (business guide step 3, 2026-12-09). The free plan offers Emergency; it allows one Pushover integration per user key, so Pushover rings for Down only and the all-clear comes by email. Three monitors up, outage test rang the phone.
- **New secrets** (Supabase function secrets only, setup 8b; never in a file or in GitHub):
  - [x] `OWNER_USER_ID` (set 2026-12-09): the owner's Supabase user id (business guide step 5). Until it is set, every owner function refuses everyone.
  - [x] `OWNER_EMAIL` (reset to the owner's personal Gmail, 2026-12-09; must match the owner user's address, since the sign-in link goes there): it is also where an alert goes when Pushover cannot be reached.
  - [x] `PUSHOVER_APP_TOKEN` and `PUSHOVER_USER_KEY` (business guide step 1, set 2026-12-09). Pushover costs a one-off $4.99 per platform after a 30-day trial.
  - [ ] `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`: **optional**, see below.
  - [x] `hourly_url` in Supabase Vault, beside `daily_url` (business guide step 2, 2026-12-09). The first check gave 401: `cron_secret` and `DAILY_CRON_SECRET` did not match, so the daily job had likely been failing since the first deploy. Both were reset to one new value; the hourly and daily checks both give 200 (2026-12-09). The guide's step 2 has the fix.
  - Anything else setup.md 8b lists that is not yet set: `DAILY_CRON_SECRET` is shared by the daily and hourly jobs.
- [x] **The Gmail label** for client mail to `team@ninthwindow.app` (business guide step 4, 2026-12-09; lands in the Inbox).
- **Twilio is optional.** Skip it and nothing breaks. The Texts to clients toggle (Floor, Settings) stays **off** until Twilio approves the toll-free number, which can take days (business guide step 6). Clients can tick "Text me order updates" only once it is on.
- [x] (2026-12-09) Add the owner user in Supabase and turn off sign-ups (business guide step 5, items 1 and 6), and register the passkey at the first sign-in at `ninthwindow.app/floor/`.

## Owner to do for the studio robot (Plan 3a-1; `docs/setup-studio.md`)

Nothing here is verified against the live services yet. Claude walks the owner through it one step at a time.

- [ ] Step 1: tap **Add a README** on `https://github.com/AMXTH/ninthwindow-studio`; Claude pushes the robot and opens the studio PR; the owner merges it after its checks are green. Studio Settings → Actions → General → Workflow permissions: **Read and write**; no branch rule on `main` blocking Actions.
- [ ] Step 2: Claude access, studio Actions secret: `CLAUDE_CODE_OAUTH_TOKEN` (expires; key date; check Anthropic's terms) **or** `ANTHROPIC_API_KEY`.
- [ ] Step 3: Cloudflare token (Pages edit only) and account id: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`. Check the free plan's Pages limits.
- [ ] Step 4: `STUDIO_KEY` (same value in Supabase secrets and studio secrets) and the studio variable `FUNCTIONS_URL`.
- [ ] Step 5: fine-grained GitHub token (Actions read and write, studio repo only) as Supabase secret `STUDIO_GITHUB_TOKEN`, plus `STUDIO_REPO`. Key dates on the Floor for each expiring token.
- [ ] Step 6: merge PR #22, then run Deploy Supabase and Deploy client.
- [ ] Step 7: dry run (studio Actions → build → Run workflow, build_id `999999`): expect `fetch` to fail at its first step "Report started" with 409 (no such build running) and `report-failure` to run and get 404. That means the keys and `FUNCTIONS_URL` are wired. 401 = the `STUDIO_KEY` values differ; a connection error = `FUNCTIONS_URL` is wrong.
- [ ] Step 8: the trial (test order, paste the sample plan, Build, Preview ready, Send back, a second build).
- Remember to tell the owner to keep client contact details out of briefs and build plans.

## Owner to do for Plan 3a-2 (`docs/setup-studio.md`, "Plan 3a-2" and "Trial 2")

- [x] Merged both PRs and deployed (2026-12-10).
- [x] Cloudflare token: remade as an account API token with Cloudflare Pages: Edit (2026-12-11).
- [x] Trial 2 passed (2026-12-11); its fixes are merged.
- [ ] **Twilio** is still the owner's open item from the business app (see above): start the toll-free approval early, since client texts wait for it.

## Owner to do for Plan 3a-3 (`docs/setup-studio.md`, "Plan 3a-3" and "Trial 3")

- [ ] Merge the studio PR, then AMXTH/ninthwindow#42; wait for Deploy Supabase to go green before any build.
- [ ] No new secrets. Check the GitHub account's Actions storage; run one build at a time in the trial.
- [ ] Trial 3 (eight checks), including the build log's sandbox lines.

## Owner to do for Plan 4a (`docs/setup-studio.md`, "Plan 4a" and "Trial 4")

- [ ] Merge AMXTH/ninthwindow#46 once its checks are green; wait for Deploy Supabase and Deploy client (the Floor goes with the client).
- [ ] No new secrets and no new Stripe events. The brief-auto cron job uses the Vault entries the hourly job already has.
- [ ] Resume Trial 3 at step 4, then run Trial 4 (fits order, bigger order, queue, pause switch, auto-send).

## Owner setup progress (`docs/setup.md`)

- [x] GoDaddy two-step sign-in (authenticator app).
- [x] `ninthwindow.app` DNS: four A records for GitHub Pages, plus the `www` CNAME. Re-added on 2026-12-07, after a forwarding rule had replaced them.
- [x] GitHub Pages source set to GitHub Actions, with custom domain `ninthwindow.app`. DNS check successful (2026-12-07).
- [ ] GitHub Pages: **Enforce HTTPS**, once the certificate is ready (it was still being made on 2026-12-07). Optionally, verify the domain on the account.
- [x] `ninthwindow.com` forwards to `https://ninthwindow.app`. The owner confirmed it works (2026-12-07).
- [x] Supabase (setup.md §3): the project is made, sign-ups are off, and the values are in the owner's notes. The `github-deploy` access token was made on 2026-12-07 and expires in 90 days. Renew it by 2027-03-02.
- [x] Stripe sandbox (§4): keys and the webhook (Snapshot, `2025-08-27.basil`, the four events). The public name waits for activation.
- [x] Resend (§5): domain verified (autoconfigured at GoDaddy, DMARC added by hand). `EMAIL_FROM` is `NinthWindow <team@ninthwindow.app>`.
- [x] Turnstile (§6).
- [x] Anthropic (§7): API key `ninthwindow`, made 2026-12-07, expires 2027-12-07.
- [ ] Secrets and variables (§8), then first deploy (§9).
- [x] Replies to `team@ninthwindow.app` reach the owner through ImprovMX forwarding (set up 2026-12-07); the Gmail label for them is business guide step 4.
- [ ] Owner test session: setup.md §10. Going live: §11.
- Business admin, on the owner's side: the LLC registration is pending; then the EIN, the bank (Relay or Mercury suggested), and D-U-N-S.

Lesson learned: at GoDaddy, turning on forwarding replaces the `A @` records, and removing the forwarding does not bring them back.
