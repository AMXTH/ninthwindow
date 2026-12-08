# Plan 2: the business app, from request to approval: design

Brainstormed with the owner on 2026-12-07 and 2026-12-08. Source of truth before this: `docs/spec/design-brief.html`
(the Floor mockup, `docs/spec/shots/floor.jpg`, is approved), `docs/handoff.md` and `docs/decisions.md`.

## Why

A client can find the site, answer the questions, pay the brief fee and have their card held, but the order then
stops. The owner has no way to see a new order except an email, nor to put a brief on it, so a paying client never
gets one. Plan 2 closes that loop from the owner's phone, so NinthWindow can take its first real paying client.

The owner runs the studio from an Android phone (Samsung A16), often away from a desk. They want to know at once,
by sound, when money comes in and when something is wrong, and to handle a brief "from the road".

## Goals

- Every paid order reaches the owner within a minute, with a sound that says what it is.
- The owner can read a request, take it to the Claude app, and send the brief back from the phone.
- The client gets the brief by email (link plus a PDF copy) and, if they opted in, by text; they approve or decline
  on their order page as today.
- A client can ask for up to 3 changes to the brief, and always knows how many are left and the approve-by date.
- Technical trouble (stuck payment, failed email, the site down) is impossible to miss.
- The owner can leave dev notes from both apps while testing.

Non-goals (later plans): building, testing, delivery, install links, repos, revision rounds and the notes tool inside
delivered apps (build plan); Money and Insights (Plan 4); the /studio mod and the usage meter (Plan 3); a Messages
inbox for questions, reviews and complaints (later; until then a Gmail label).

Anti-goals:
- A client stuck at the brief stage because changes never end.
- Client details (names beyond first name, emails, phones, answers) in alerts or any third-party alert service.
- Buttons that do nothing: Money, Insights and **+** are hidden, not greyed out.
- A texting box that appears before texting works.
- A second login method a stranger could use: only the owner's account gets in.

## Approaches

**How the business app is built** (owner picked A):
- **A. A second app in this repo, served at `ninthwindow.app/floor/` (picked).** Same stack as the client
  (Vite, React, TypeScript, zustand), shares `packages/shared` and the client's UI primitives and theme, ships in the
  same Pages deploy, installs as its own app (its own manifest id, scope and icons, the way `/dev/` already does), and
  uses the same Supabase project. New owner-only edge functions do every write.
- B. A separate project at `floor.ninthwindow.app`: a second Pages site, DNS changes and the shared code copied or
  published, for no gain to the owner.
- C. A ready-made admin tool (Retool or similar): no factory look, no deep link from an alert to an order, clumsy on a
  phone.
- Ruled out earlier by the design brief: the owner's screens inside the client app behind a login.

**How alerts reach the phone** (owner picked A):
- **A. Pushover (picked).** The server picks the sound per alert (built-in `cashregister`, custom uploads allowed);
  emergency priority repeats until acknowledged; about $5 once after a trial (confirm the price at setup). Tapping
  the alert opens the order in the business app.
- B. ntfy: free, sounds set per topic in its app, but alerts go through a public server under a secret topic name.
- C. Our own native Android app with notification channels: weeks of work for the same result.
- Plain web push from the business app was dropped: Chrome on Android plays one sound for every alert from a site.

**How a client wants a brief changed** (owner picked 1):
- **1. They reply to the brief email; the owner edits and sends an updated brief (picked).**
- 2. An "Ask for a change" button and note on the order page: more to build, and it blurs the build-stage rounds.

**Texting clients** (owner request): optional, opt-in at checkout, always on top of email, never instead of it.

## Design

### 1. The app

- `apps/floor`, built with `NW_BASE=/floor/` into the same Pages site by the existing deploy workflow. Title and
  home-screen name **NinthWindow Floor** (short name "Floor").
- **Icon (owner request, 2026-12-08):** the business app takes the client's former icon, the **line cube in white on
  a black tile** (with its one mint pane), recovered from git history (the commit before `929fe85`). The client site
  keeps the pearl cube on a light tile. Light and dark side by side: "balance and duality". Same set as the client:
  `icon.svg`, 192 and 512 PNGs, maskable, Apple touch icon.
- The public site's service worker must not answer `/floor/` navigations (as for `/dev/`, `lib/site.ts`).
- The look follows the design brief and the Floor mockup: light grey background, big rounded cards, near-black pills,
  tactile keys, the briefs-owed meter. Phone first: fits 360 px wide in both orientations, 44 px targets, reduced
  motion respected.
- Bottom bar: **Floor** and **Orders** only in Plan 2. Settings sits behind the gear at the top of the Floor.
- The Dev tools panel (`app-dev-harness`: notes to GitHub issues, Review, Rate; no swipe deck) is built in from the
  first build and always on, since only the owner can open the app. Its GitHub token is stored on the device only, as
  in the client's `/dev/` build.

### 2. Login

- One account: the owner's, invited in Supabase (sign-ups are already off). No sign-up screen.
- **Passkey (fingerprint)** is the normal way in.
- **Recovery:** "Email me a login link" sends a one-time link **only** to the owner's own address (`OWNER_EMAIL`),
  whatever is typed, so a new or wiped phone can sign in and register a new passkey. Nobody else can request a link
  for any other address.
- Every owner function checks that the caller's session belongs to the owner's user id; anyone else gets 403.
- The owner reads orders through owner-only database policies or owner functions (builder's call); the anon key and
  client order links must never reach other orders.

### 3. The Floor (as mocked)

- **Briefs owed:** count, the meter, and "Next due: <first name>'s <app> in 19 h" (from `brief_hours`, 72).
- **On the line:** counts for New (stage submitted), Brief, Approved; Declined in small print. Build, Testing and Done
  appear with the build plan.
- **Needs you**, newest and most urgent first, each opening its order:
  - new paid request;
  - brief due within 12 hours;
  - card hold ends within 24 hours (`hold_expiring`), or has expired;
  - a client has used all 3 brief changes and hasn't approved;
  - anything stuck: `stuck_fee_paid`, `stuck_order_email`, `hold_orphaned` with `cancelled: false` (N-2),
    `checkout_rejected` and `duplicate_payment` (manual refunds), `release_failed*`, `capture_unexpected`,
    `hold_needs_owner`;
  - key renewals (from 5 days before each date, as in `docs/decisions.md`, "Owner requests for Plan 2");
- Items are dismissed by acting on them, or by a **Done** key for the ones that need work outside the app (a manual
  refund in Stripe, a renewed key).

### 4. Orders

- A plain list (not a swipe deck: it is a working list), newest first, filter by stage. Each row: order number,
  first name, plan, stage, payment state, and the next deadline.

### 5. An order

Top to bottom:
- The belt and stage, order number, first name, plan, created date.
- **Payment:** "$15 paid · $84 held · approve by Thu 10 Dec" (amounts from the order: the brief fee and the hold), or the current problem in plain words.
- **What they asked for:** the summary cards (with any flagged notes), photos (viewable here only, through signed
  links that expire within minutes), links with their notes.
- **Copy for Claude:** one Markdown block with the plan, the cards, the links with notes, the photo count, and the
  brief-change count when a brief exists. Photos are not on the clipboard; a **Save photos** key downloads them for
  attaching in the Claude app.
- **The brief:**
  - Either **paste** the brief text (Markdown, as written in the Claude app) or **upload a PDF**.
  - A preview shows exactly what the client will see.
  - **Send brief** (first time): stores the brief, moves the stage submitted → brief, emails the client, texts them if
    they opted in, and records the event. Only allowed while the order is paid and held (or `hold_failed`, so the
    client can confirm their card and approve).
  - **Send updated brief**: replaces what the client sees, keeps the earlier versions for the owner, counts one change
    ("1 of 3 used"), emails and texts the client. After the third, the client's page and email say it is final.
    *(Claude's call)* The owner may still send a fourth or later update after a confirm ("This is beyond the 3
    changes"), for a fix on the owner's side; the count stays at "final".
  - Answering a client's question by email uses nothing.
- **Hold expired:** see §13.
- **Contact client:** email, and call or text if they gave a number. Their email and phone show only after this tap.
- **Timeline:** order events in plain words ("paid · hold placed · brief sent · changed 1 of 3 · approved").

### 6. The brief on the client's side

- **Order page** at stage brief: the brief itself (pasted text rendered as formatted text; an uploaded PDF as a
  "Read your brief" link that opens it), then "N of 3 brief changes left · Approve by <date>", then "Want something
  changed? Reply to the brief email." Hold to approve and Decline stay as they are.
- After the third change: "This is your final brief. Approve it, and small tweaks can still happen in your build
  rounds. Or decline, and you keep the brief."
- **Emails:** `brief_ready` and `brief_updated` (pearl cube, reply-to team@, as the other client emails). Each has the
  order link, the changes left and the approve-by date, the "reply to ask for a change" line (or the final wording),
  and **the brief as a PDF attachment** to keep.
  - *(Claude's call)* A pasted brief is turned into a simple PDF on our side (title, headings, paragraphs, lists, the
    order number and date), so every client gets a PDF; an uploaded PDF is attached as it is.
- Approve and decline keep working exactly as today, and now also alert the owner.

### 7. Texts to clients (optional)

- **Checkout:** under email and first name, an unticked box "Text me order updates (optional)". Ticking it shows a US
  mobile number field and: "Order updates only, never marketing. Msg & data rates may apply. Reply STOP to opt out."
  The order stores the number, the time of consent and the consent wording's version.
- **Sent for:** brief ready, brief updated, card needs confirming. (The build plan adds "your app is ready".) Each
  text is short and carries the order link: "NinthWindow: your brief is ready. Read and approve it here: <link>". The
  email always goes too.
- **Provider:** Twilio with a verified toll-free number (simplest US registration; Twilio says no EIN is needed as
  a sole proprietor; confirm the current rules at setup). About a cent a text.
- **Switched off until approved:** a setting `sms_enabled`. While it is off, the checkout box is hidden and nothing is
  sent. The owner switches it on once Twilio approves the number.
- STOP, HELP and opt-outs are honoured (Twilio's opt-out handling); a send refused because the client opted out marks
  them opted out and is not retried. A failed text never blocks the email or the action.
- US numbers only for now *(Claude's call)*.

### 8. Alerts to the owner

- Sent through Pushover to the owner's phone; if Pushover fails, the same alert goes by email to `OWNER_EMAIL`.
- Content: the kind, order number and plan only (for example "New order #12 · 2 weeks"); tapping opens
  `ninthwindow.app/floor/` at that order.
- Sounds and priority (the owner can preview and change them in Settings):

  | Alert | Sound | Priority |
  |---|---|---|
  | New paid order | cash register | normal |
  | Client approved | a chime | normal |
  | Client declined | a soft tone | normal |
  | Brief due within 12 h; hold ends within 24 h; all 3 changes used, not approved | a warning chime | high |
  | Stuck payment or email, refund needed, the site down | a sharp alarm | emergency: repeats every minute until tapped |
  | The site is back | a chime | normal |
  | Key renewal | none | quiet, shown on the Floor |

- Each alert is sent once per order and reason (deduplicated like the existing `hold_expiring` events). Time-based
  alerts (brief due, hold ending) need a check at least hourly, not only the 09:17 UTC daily run.
- **The site down:** an outside uptime checker tests the client site, `/floor/` and a small `health` function (does
  the database answer) every 5 minutes, and sends the emergency alert to Pushover when one fails and the all-clear when
  it is back. The checker talks to Pushover directly (when the site is down it cannot reach us), so a site outage
  shows only as alerts, not on the Floor *(Claude's call, while planning)*. The owner sets it up; the builder picks a checker whose free plan can call Pushover and writes the steps
  in `setup.md`.
- Questions, reviews and complaints never alert: they arrive at team@ by email. `setup.md` gets the steps for a Gmail
  label that collects them.

### 9. Settings

- Pushover: a **Send test alert** key and a preview of each sound.
- Key expiry dates, one row per key (Supabase token, Anthropic key, Dev tools GitHub token).
- The 72-hour brief promise (`brief_hours`).
- Texts: `sms_enabled`, shown with a note on the Twilio approval.

### 10. Carry-overs from Plan 1 (`docs/decisions.md`)

- N-1: stuck orders shown on the Floor, not only by email. N-2: `hold_orphaned` with `cancelled: false` as a stuck
  reason.
- M-6: drop `hold_pending` in a migration.
- M-8: a daily sweep that deletes upload files under `drafts/<id>/` with no draft row (older than a day).
- The stale `stripe_payment_method` after hold-confirm with a different card: record the card actually used, so a
  second-chance hold shows the right card.
- `checkout_rejected` and `duplicate_payment` shown on the Floor as manual refunds.

### 11. Dev notes on the client site

Already there: `ninthwindow.app/dev/` is the client site with the Dev tools panel (setup.md §9). Plan 2 only checks it
still works and adds its GitHub token to the key reminders. The public site never shows the panel.

### 12. Deadlines and repeats *(Claude's calls, after the builder check)*

- **The 72-hour clock** starts when the order is paid (`created_at`), as the client's order page already counts it. It
  covers the first brief only. Updated briefs have no timer in the app: the owner aims to answer change requests
  within 24 hours, but those arrive by email, so the app does not track them.
- **"Approve by"** is the current card hold's end (`hold_expires_at`). What happens when it passes: see §13.
- **"All 3 changes used"** is not a separate alert. The final brief shows on the Floor as "final", and the
  hold-ending alert (24 hours before) says "final brief, not approved" for those orders.
- **Stuck alerts repeat once a UTC day** (emergency priority), as Plan 1's stuck email does, until the order is no
  longer stuck or the owner taps **Done**. Other alerts are sent once per order and reason.
- **The owner never approves for a client.** Capturing the held money takes the client's own Hold to approve. If a
  client replies "approved" by email, the owner sends them the order link. The owner can **close an order for the
  client** ("they told me they don't want it"). It works like the client's Decline: the hold is released and they keep
  the brief, and it is recorded as done by the owner.

### 13. When the card hold runs out

Owner's pick (2026-12-08): **one second chance, confirmed by the client.**

- When a hold expires before approval (`hold_expired`, stage submitted or brief), the client gets an email, and a
  text if they opted in: "Your card hold ran out — confirm your card to keep your order", with the order link. The
  owner gets the warning-chime alert.
- The order page shows **Confirm your card** (the existing hold-confirm flow, extended to `hold_expired`). It places a
  fresh hold for the same amount **with the client present**. We never re-hold a card without the client's tap. The
  approve-by date becomes the new hold's end, and the brief changes used so far carry over.
- **It is offered once per order.** If the client hasn't confirmed within **3 days** of the expiry, or a second hold
  also runs out, the order closes as **brief-only**: stage declined, recorded as `brief_only` (counted in the
  brief-only rate). No money moves, because the hold has already lapsed. The client keeps the brief, and an email says
  they can start a new order any time.
- The owner can close it as brief-only sooner, from the order (§12, close for the client).
- There is no Place hold again button: the owner never places a hold.
- If the hold expires before the first brief is sent (stage submitted), the order stays open, because the client
  paid for a brief. The 3-day window opens when the owner sends the brief, and the brief email offers Confirm your
  card *(Claude's call, while planning)*.

## Constraints

- The repo is public: Pushover, Twilio and any new keys live only in Supabase function secrets or GitHub secrets.
- Owner functions follow the existing function rules (rate limits, body checks, service role only in SQL, events
  for every write, idempotent where Stripe or email is involved).
- Every money move keeps the Plan 1 guarantees (`docs/decisions.md`): nothing beyond the brief fee is charged before
  the client approves.
- Tests as in Plan 1: unit tests for logic, Deno tests for functions, pgTAP for SQL, and Playwright for each screen at
  360×640 and 640×360 with no sideways scroll.

## Owner setup (goes in `setup.md`)

1. Install Pushover on the phone, make an application for NinthWindow, and put the two keys in Supabase secrets.
2. Register the fingerprint (passkey) on first sign-in.
3. Twilio: account, toll-free number, verification; once approved, put the keys in secrets and switch texts on.
4. The uptime checker, pointed at Pushover.
5. The Gmail label for team@ mail.

## Left to the builder

- How passkeys are done (Supabase Auth's own support if it has it, else WebAuthn in edge functions), within §2.
- Owner reads through database policies or functions.
- Table and column names, migrations, the shape of the alert and brief-version records.
- The PDF library and the PDF's layout, in the client emails' style.
- Markdown rendering on the order page, safely (no raw HTML).
- Which uptime checker, and how the hourly check runs.
- Exact wording not given here, in the voice of the existing screens.
