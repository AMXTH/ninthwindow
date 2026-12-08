# Handoff: where NinthWindow stands

Read this first in a new session. It is the bridge between sessions. Everything else it points to is in this repo.

## Done

- **Plan 1 (foundation + client site)** is complete, reviewed and merged to `main` (2026-12-06).
  - Plan: `docs/superpowers/plans/2026-12-06-plan-1-foundation-client-site.md`.
  - Every ruling and deferral: `docs/decisions.md`. The "Deferred after final review" section is the to-do list for later plans.
  - Owner setup guide: `docs/setup.md`.
- **First deploy and live fixes (2026-12-07).** Setup §3–9 is done, and the site is live in Stripe's sandbox. On the first test, every save failed with a 500: new Supabase projects don't give `service_role` table access, which migration 0011 fixed. The owner then reviewed the summary and plan screens, which led to the per-card summary updates and the plan lines (migration 0012, design and plan dated 2026-12-07). The owner test session (setup.md §10) continues from step 1.
- **Pearl cube, intro, order page and email summaries (2026-12-07).** The owner's second test led to: the pearl cube on the question pages and the Thank you page, an intro after Begin, pearl app icons, a fuller order page, and the client's request in the order and save-for-later emails, with replies going to `team@ninthwindow.app` (ImprovMX, set up). Design and plan are dated 2026-12-07. Marketing material should use the pearl cube images (`apps/client/public/icons/icon-512.png`, `email-cube.png`).
- **Working agreement:** `CLAUDE.md`. Branches and pull requests only; remind the owner when a pull request is waiting.

## Source of truth for what to build

- `docs/spec/design-brief.html`: the approved design brief. Its mockups are in `docs/spec/mockups/`, and screenshots in `docs/spec/shots/`.
- `docs/spec/business-plan.html`: the business plan.
- `docs/backlog/studio-skill-scout.md`: the Skill Scout feature for the /studio mod (Plan 3), plus the "burger joint" positioning note. Market to everyone, not only people who can't build apps. That note still needs folding into the business plan.

## Owner decisions since the brief

- Slogan: "Your app. Your way.", with one phrase above the other.
- Logo: the line-drawing cube beside the joined wordmark **Ninth**Window (bold "Ninth"). It appears in the app header, and it must not be dropped from any screen that shows the wordmark.
- Main address: `ninthwindow.app`. `ninthwindow.com` forwards to it.

## Next plans

- **Plan 2: the business app (owner side).**
  - The owner logs in by invitation, not sign-up.
  - Owner RLS policies.
  - The Floor shows orders, stages and payment states.
  - The owner uploads the brief (`brief_path`).
  - Approve and decline tools for the owner.
  - Surface `checkout_rejected`, `hold_expiring` and stuck orders.
  - Carry-overs in `docs/decisions.md` that are tagged Plan 2:
    - N-1 and N-2: owner alerts;
    - M-6: drop `hold_pending`;
    - M-8: orphaned upload files;
    - the stale `stripe_payment_method` after hold-confirm.
  - Owner request: reminders on the Floor to renew keys. The Supabase deploy token is due 2027-03-02 and the Anthropic key 2027-12-02. See "Owner requests for Plan 2" in `docs/decisions.md`.
- **Plan 3:** the /studio mod, the usage meter, and Skill Scout. The usage meter must split client-order usage into build and revision work (owner request: "Owner requests for Plans 3 and 4" in `docs/decisions.md`).
- **Plan 4:** Money, Insights, Shelf, Plan, and the Upgrade Advisor. Revision costs are weighed against the price, labor and expenses (same request).
- **Brainstorm with the owner:** what else each tier could include, without piling on options (owner request, 2026-12-07). Today the tiers differ only in revisions.
- **Brainstorm with the owner: NinthWindow as a free store app with a subscription (owner idea, 2026-12-07).** A free Google Play app (Apple later, if its review is more involved) so a client can order a new personal app whenever they like, probably on a three-tier subscription. Talk it through in the business plan area before any build. Points to settle: what a subscription includes against today's one-off plans; Google's and Apple's in-app billing rules and fees for selling digital services inside a store app; wrapping the existing site (already an installable web app) for Play as the cheap first step; and how it fits the tier brainstorm above.
- **Portfolio page (owner idea, 2026-12-08, not scheduled):** our own apps and, later, finished client work with reviews, in two tabs. Notes: `docs/backlog/portfolio.md`. Brainstorm it once there is something to show.
- **Revision model, for Plan 2 and later:** the business plan's offer section ("How revisions work"). Starter: 3 rounds within 72 hours. 2 weeks: up to 14 rounds. 30 days: changes any day, up to 3 rounds a day.

How to start Plan 2: brainstorm it against the design brief with the owner (the chop-it-up and brainstorming skills). Then write the plan into `docs/superpowers/plans/`, then build it with subagent-driven development, as in Plan 1.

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
- [ ] Decide how replies to `team@ninthwindow.app` reach the owner (GoDaddy forwarding, or a reply-to in Plan 2).
- [ ] Owner test session: setup.md §10. Going live: §11.
- Business admin, on the owner's side: the LLC registration is pending; then the EIN, the bank (Relay or Mercury suggested), and D-U-N-S.

Lesson learned: at GoDaddy, turning on forwarding replaces the `A @` records, and removing the forwarding does not bring them back.
