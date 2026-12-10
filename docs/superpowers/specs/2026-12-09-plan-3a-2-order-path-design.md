# Plan 3a-2: from a checked preview to a finished job (the order path): design

Brainstormed with the owner on 2026-12-09, after the Plan 3a-1 trial passed. This plan builds the order path that
the Plan 3 design (`2026-12-09-plan-3-build-and-delivery-design.md`, "the Plan 3 design" below) already describes,
plus the owner's additions from the trial. Where this document is silent, the Plan 3 design holds. Rulings from 3a-1
are in `docs/decisions.md`, "Plan 3a-1".

## Why

The trial proved the build robot: an approved order is built, the owner checks a preview and can send it back. But
the client never sees anything. Nothing delivers the app, there are no rounds of changes, nothing hands the job over,
and a job that can't be built can't be cancelled and refunded. On the Floor, orders are easy to lose in a plain list,
and a few screens left the owner unsure what had happened. 3a-2 makes a paid order end as an installed app on the
client's phone, with its rounds and its code, and makes the Floor easier to read at a glance.

Success: a test order goes from Approved to Complete on the owner's phone, with the client side played by the owner,
including one spoken round of changes, and the owner can tell every order's stage from its colour.

## Scope (owner picked "B": two parts)

**3a-2 (this plan):**
1. Stages past Approved on the Floor and the client's order page (Plan 3 design §1–2, with this document's changes).
2. **Deliver** and the client's install link (Plan 3 design §5).
3. The **notes panel** in every client app, with **talk-through notes** (new, §3 below) and tutorial cards.
4. **Rounds**: the Changes queue, server limits, the plan's clock, the scope check (Plan 3 design §5).
5. **Close job and handover**: handover build, the code zip, 30 days of hosting (Plan 3 design §6), with a reserved
   spot in the handover email (§6 below).
6. **Cancel and refund** and **Delete test order** (Plan 3 design §7).
7. **Floor polish** (§5 below): back to the order after Send brief, tappable On the line counts, stage colours, the
   fold-out All filter, idle sign-out.
8. **The 3a-1 follow-ups**: the build job's open network (security), and the parked items (§7 below).

**3a-3 (next plan):** auto-drafted briefs and hidden build plans (Plan 3 design §4, first half), and the Clickable
preview add-on (§4, second half). Until then the owner writes briefs and build plans by hand, as in the trial.

**Later (recorded in `docs/handoff.md`):** the advisor's "learning from rounds" report: patterns across rounds
(changes asked for often, things praised or criticized) turned into skill suggestions or template upgrades, likely
with Skill Scout (3c) or Nine. Client terms should mention that notes help improve our service (terms brainstorm).

**Not in either (later, to talk through):** the subscription offer, review requests and the portfolio page (see
`docs/handoff.md` and `docs/backlog/portfolio.md`). 3a-2 only reserves a place for them in the handover email.

## Goals, non-goals, anti-goals

Goals: everything in the scope list, working end to end on a Stripe test order.

Non-goals: auto-drafted briefs and the Clickable preview (3a-3); invoices; server apps; a subscription; collecting or
showing reviews; the portfolio; partial refunds other than "refund the brief fee too".

Anti-goals (on top of the Plan 3 design's):
- A preview or a round's update reaching the client before the owner has checked it. (The handover may go out by
  itself after 6 hours without the owner's tap, by the owner's own rule, with a reminder an hour before: §8.)
- **Bundled notes:** one note carrying many changes to get around the 25-change limit. The limit counts changes, not
  boxes, and the client sees the split before sending.
- **Talk-through notes that invent.** The tidy step arranges and shortens the client's words; it never adds a change
  they didn't ask for. Anything unclear is shown to the client as a question, not guessed.
- A client sending a round without seeing exactly what we will read.
- Client contact details (surname, email, phone) or their raw speech reaching the studio repo or a build prompt. The
  robot gets the accepted note items only.
- A Floor that relies on colour alone: every colour sits next to its stage word.
- Deleting or refunding a live order by a mis-tap (typed confirms, test-only delete).

## Decisions made in the brainstorm

| Question | Owner's answer |
|---|---|
| How to split Plan 3a-2 | **B:** 3a-2 the order path + Floor polish + security; 3a-3 auto-drafts + Clickable preview. |
| Spoken notes? | **Yes, talk-through notes**, like Idea Deck: speak, get an itemized list, check it, send. Encouraged. |
| Advertise them? | **No.** A surprise "mint on the pillow": revealed at delivery with a few tutorial cards. |
| Stage colours | **All eight stages** (owner asked for New red, Brief orange/yellow, Approved green; Claude proposed the rest; owner approved the mockup). |
| Orders filter | **Fold into All.** Only **All** shows; tap it and the stages fan out (wrapping into rows); tap a stage and they fold back into one button showing that stage in its colour. The list slides up under it. (A nod to Oneness: the many come from the One.) |
| After Send brief | Keep the "sent" message and **return to the order screen** so the new stage shows. |
| On the line counts | **Tappable:** each opens Orders filtered to that stage. |
| Idle sign-out | **5 minutes** by default, adjustable in Settings; taps, scrolling and typing count as activity. |
| Subscription offer, review request, portfolio | **Talk through later**; 3a-2 reserves a spot in the handover email only. |
| Handover check (owner review, 2026-12-10) | **Yes, the owner checks it,** but it **sends itself after 6 hours** without a tap, with a reminder **1 hour before**. |
| Bundled notes (owner review) | **The limit counts changes.** A note with several changes is flagged before sending and split, one change each, and the client is told. |
| Out-of-scope warning (owner review) | **Flag it for the client before they send,** with a tap for the reason; they can edit or delete it like any line. |
| Audio (owner review) | **Don't keep audio;** keep the raw words. (Already so: the phone turns speech into words and no audio is ever recorded or sent.) |
| Learning from rounds (owner review) | **Yes, later:** the advisor looks across rounds for changes asked for often and things praised or criticized, and suggests skills or upgrades. 3a-2 stores the tags it needs (§3). |

The approved mockup: https://claude.ai/artifact/DRqyoWHiKS3kGAJ8Fk6pkF (owner-only link).

## Approaches

**How spoken words become text in the client's app** (Claude's call, stated to the owner):
- **A. The phone's own speech recognition (picked).** The browser's `SpeechRecognition` (Chrome on Android, Safari on
  iPhone) turns speech into words live, at no cost and with nothing to install. Words appear as they're spoken. On
  Android Chrome the audio goes to Google's speech service, which the first tutorial card says in one line. Where the
  browser has no speech recognition, the mic simply doesn't show and the client types.
- B. Record audio and send it to a transcription service. Works in every browser and copes better with pauses, but
  adds a paid service, a second key, and stores client audio with us. Kept in reserve if A disappoints.
- C. Only typing. No surprise gift; the owner asked for speech.

**Where the tidy step runs** (only one sensible way): through **our** server function with the small Claude model
(as `summarize` does today). A key can't live inside a client's app, and our function can rate-limit per notes key.

**The fold-out filter** (only one sensible way): one control whose closed state shows the current choice. A separate
"Filter" sheet or a scrolling chip row would hide the stage the owner is looking at, which is what the fold-out fixes.

## Design

Section numbers in brackets point at the Plan 3 design.

### 1. Stages, keys and the client's order page ([§1], [§2])

As the Plan 3 design. In short: approved → building → testing → delivered → building (handover) → complete; Send back
returns testing → building; Stop and failures return to the start stage. Each stage shows the owner's keys from the
[§1] table. The client's order page gains a headline and cards for building ("We're building your app"), delivered
(install steps, rounds left, plan end, each round's status), and complete (download, hosted until).

The Floor's Needs you, the Builds and Changes queues, countdowns, auto-start for rounds, and the missed-promise
emergency alerts follow [§2]. `owner-floor`'s counts cover every stage.

### 2. Deliver and the install link ([§5])

As [§5]. Deliver runs a short studio `deliver` job that redeploys the tested commit to the app's production address;
the Floor never holds the Cloudflare key. The first delivery sets `plan_ends_at`. The email (and text, if opted in)
links to the order page; its **Install** button opens the app with the notes key in the `#fragment`.

The **delivery email and the order page** also carry the talk-through surprise: one line ("New: you can just talk
your changes through. Tap the mic in your app.") and a link to the tutorial cards (§3). Nothing on the public site or
in the plan descriptions mentions it.

### 3. The notes panel and talk-through notes (new; extends [§5])

The panel is part of the studio's **app template**, so every client app has it, and the handover build removes it.
It is built from our Dev tools notes tool, and sends to our function `client-notes`, never GitHub. It opens from a
small tab at the edge of the app, only when the app holds a notes key.

**Typing** works as [§5]: up to 25 notes and 5 photos per round, 2,000 characters a note.

**Talking (the surprise):**
1. The client taps the mic and talks for as long as they like. Words appear live. Pauses don't stop it: the panel
   quietly restarts listening until they tap stop (as Idea Deck does). The words are saved on the phone as they come,
   so closing the app loses nothing.
2. On stop, the words go to `client-notes` (action `tidy`). One call to the small Claude model returns an **itemized
   list**: one short line per change, in the client's own words, with a "Questions" group for anything unclear or
   contradictory (latest word wins when they change their mind). It never adds a change they didn't say. It gets
   the brief's title for context, nothing about the client.
3. The client sees the list exactly as we will receive it. They can edit any line, delete it, add one, or talk again
   to add more (new words are merged into the list, keeping their edits).
4. **Each line is one change** and counts as one toward the 25. Questions they leave in are sent marked "question".
5. Send works as for typed notes: one send is one round. The round keeps the **raw words** alongside the list, for
   the owner only (the Floor shows them under the round, collapsed). The robot gets only the accepted lines.
6. If the tidy call fails (offline, limit, error), the client gets their raw words as one editable note and a "Try
   again" button. Nothing is lost.

**Check my notes, before every send (typed or talked):** the panel's Send first runs one check (one call to the small
model through `client-notes`, action `check`) over the whole round:
- **Bundled notes are split.** A typed note holding several changes ("make it blue, add a dark mode, and a settings
  page") comes back as separate lines, one change each, with a note: "This had 3 changes, so it counts as 3." The
  client can edit, merge back what is really one change, or delete lines. The 25 limit counts these lines.
- **Possible out-of-scope changes are flagged** (the Plan 3 scope check, moved to before sending): a line that looks
  like a redesign or a new feature against the brief gets an amber "May be outside a revision" mark. Tapping it shows
  the reason in a sentence ("The brief has one screen; this adds a new settings screen."). The client can reword it,
  delete it, or keep it; a kept flagged line goes to the owner to rule on, as the Plan 3 design says, and the client
  already knows it may be struck.
- **The count shown is the count that counts.** On Send, `client-notes` checks again only lines changed since the
  check, and its count is final; if it is over 25, nothing is sent and the panel says how many to trim.
- **Tags for learning (stored, not shown):** each line gets a short kind (colour/style, layout, wording, new feature,
  bug, praise, complaint) for the later "learning from rounds" work. No client details are in a tag.
- If the check fails, Send says so and offers to try again; it never sends unchecked.

**Audio:** no audio is ever recorded, stored or sent. The phone's speech recognition turns speech into words, and only
the words go anywhere. The raw words are kept with the round for the owner (small text), and are deleted with the
order's other client data.

**Limits on tidy and check:** 10 tidies and 10 checks per notes key per day and 20 minutes of words per tidy, so a key found in the wild can't
run up our Claude bill. The panel shows "That's a lot for one go: send this part first" past the length limit.

**Tutorial cards:** three short cards: *Talk it through* (tap the mic and say everything you want changed; the line
about Google's speech service on Android), *Check the list* (this is exactly what we'll read; fix anything), *Send
when ready* (each send is one round; rounds left and the end date). They show the first time the panel opens, and
from a "How it works" link on the order page and the delivery email. A device without speech recognition gets a
typing version of the first card.

**Privacy:** the raw words and notes live in our database (`notes`, `rounds`), never GitHub, and are deleted with the
order's other client data under the existing retention rules. The tidy prompt marks the words as client text to
summarize, never instructions to follow.

### 4. Rounds, scope check, closing and handover ([§5], [§6])

As the Plan 3 design: the Changes queue, rounds built together when queued together, 24-hour turnaround, the plan's
clock pausing while rounds are with us, the scope check flagging redesigns or new features for the owner's ruling,
**I'm happy: finish my app**, Close job, the handover build that removes the notes panel and adds `HANDOVER.md`, the
zip of `apps/<slug>/` at each version, and 30 days of hosting with a reminder at day 23.

3a-1 changed version tags to `<slug>-b<build_id>` (a Send back makes a second build of one round), so the zip takes
**each round's last `ok` build** (and the first build's), as `docs/decisions.md` records.

### 5. Floor polish (new)

- **Back to the order after Send brief.** After a successful send, the "sent" message shows and the screen returns to
  the order (scrolled to the top), now showing stage Brief. The same after an updated brief.
- **On the line counts are tappable.** Each count on the Floor home opens Orders filtered to that stage. All stages
  with orders in them show, in their colours.
- **Stage colours,** everywhere a stage is shown (order rows, the order screen's stage, On the line, the filter). Each
  is a tinted pill with a dot and the stage word; text passes 4.5:1. Values from the approved mockup:

  | Stage | Dot | Pill | Text |
  |---|---|---|---|
  | New (`submitted`) | `#e5534b` | `#fde4e1` | `#9b2a23` |
  | Brief | `#f2a516` | `#fff0cc` | `#7a5000` |
  | Approved | `#2fae6b` | `#dcf5e6` | `#17663d` |
  | Building | `#3b7ddd` | `#e0ebfb` | `#1f4f99` |
  | Testing | `#8a5cd6` | `#ece4fa` | `#5a3399` |
  | Delivered | `#1fa5a5` | `#d9f3f2` | `#0e6767` |
  | Complete | `#3a3d43` | `#e4e6ea` | `#2a2c30` |
  | Declined | `#b4b8bf` | `#f0f1f3` | `#62666d` |

- **The fold-out All filter** (Orders screen), as the mockup: closed, one dark button shows the current choice (All,
  or the stage's dot and word) with a chevron; tap it and the choices fan out from it with a short stagger, wrapping
  into rows, each with its dot and count; the list moves down to make room. Picking one folds them back into the
  single button and filters the list; the list slides back up. `aria-expanded` on the button, real buttons with
  `aria-pressed`, and no motion under reduced motion. Opening Orders from an On the line count arrives folded, on
  that stage.
- **Idle sign-out** (as `docs/handoff.md`): after 5 minutes without a tap, scroll or key press (Settings: 1, 5, 10,
  15 or 30 minutes), a "Still there?" card appears for 30 seconds; any tap dismisses it, otherwise the Floor signs
  out. Coming back from the background after longer than the limit also signs out. Signing in uses the passkey as
  usual. A build or anything else running on the server is unaffected.
- **The brief card's preview line** on the client's page comes from the owner's brief (its first paragraph) once a
  brief exists, not from the client's own summary (Claude's suggestion; owner to confirm in review).

### 5a. Talk-through in our own Dev tools notes (owner request, 2026-12-10)

The same talk-through as the client's panel, in the Dev tools notes tab of `/dev/` and the Floor (they share one notes
component, `apps/client/src/devtools/NotesTab.tsx`). Tap the mic, talk, get an itemized list, edit it, then send it as
the note (or one note per line, the owner's pick at send). The tidy step runs through a new owner-only function,
`owner-tidy`, with the same tidy prompt as `client-notes` and no daily limit beyond a rate limit. The Floor sends the
owner's session; `/dev/` is on the same site, so it uses the Floor's session when the owner is signed in on that phone,
and otherwise adds the raw words as the note with "Sign in to the Floor to get an itemized list." No audio is kept.

### 6. The handover email: a reserved spot (new)

The handover email gets the download link and the hosting date as [§6], plus one **optional block** read from
settings (`settings.handover_extra`, empty by default) for later: the subscription offer, a review request, and
asking permission to show the app in our portfolio. 3a-2 ships it empty; the owner fills it once those are decided.

### 7. The 3a-1 follow-ups

- **Security: the build job's open network.** Block outbound connections from the Claude step except the package
  registries and Anthropic's API (for example `step-security/harden-runner` in block mode with an allowlist), and
  replace `Bash(npm run *)` with the template's named scripts (`npm run test`, `npm run build`, `npm run e2e`,
  `npm run shots`) so Claude can't add a script that runs any command. If harden-runner can't block on GitHub's
  hosted runners as needed, the builder records why and what was done instead in `docs/decisions.md`.
- **Parked items:** per-kind stage rules in `start_build`; a `stage = 'building'` guard in `finish_build` (checked
  against Cancel and refund); clearing a saved plan; the re-run tag check comparing only `apps/<slug>/`; the sparse
  checkout boundary (accepted while the repo is private, recorded).
- **No new dependencies in client apps** stays the rule until the egress fix lands; afterwards, the template's
  `CLAUDE.md` may allow vetted additions (builder's call, recorded).


### 8. Settled after the builder check (Claude's calls, owner to check)

- **The handover is checked before it goes out, or sends itself after 6 hours** (owner ruling, 2026-12-10). Close
  job, approve early and the plan's end (hourly job) all start the handover build, which ends at **Handover ready**
  (Needs you), not at Complete. The owner opens the final app and the zip's contents list and taps **Send to client**,
  which moves the stage to `complete` and sends the email. If the owner hasn't tapped it **6 hours** after Handover
  ready (a setting, `handover_auto_hours`, default 6), the hourly job sends it as if tapped and alerts the owner. A
  Pushover reminder goes **1 hour before** the auto-send: "Handover sends in 1 h: #1007 Sam." A failed handover build
  returns to `delivered` with the usual alert and never auto-sends.
- **Connecting the app to the notes panel: a pairing code, one key per device.** The `#fragment` is lost when the app
  is installed (the manifest's `start_url`), and an iPhone Home Screen app doesn't share Safari's storage. So the
  app's notes tab, when it has no key, shows **Connect** and asks for a 6-character code. The client's order page has
  **Connect my app**, which shows a fresh code valid for 10 minutes. The app trades it with `client-notes` for its own
  long-lived key (stored on the phone; only the hash is kept, in a `notes_keys` table, one row per device, up to 3).
  The Install link still carries a code in the fragment, so a client who opens it in the browser is connected without
  typing. A lost key: connect again with a new code. The owner can revoke all of an order's keys from the order screen.
- **Speech on iPhone.** The mic shows only where the browser offers speech recognition, checked at run time. Where an
  installed iPhone app lacks it, the client types (and the first card says "On iPhone, open the app in Safari to
  talk"). The owner's own trial is on Android Chrome, where it works.
- **The template's network rule.** The template's security policy widens `connect-src` to our functions host only, so
  the panel can reach `client-notes`; the handover build puts it back to `'self'`. `client-notes` accepts any
  `https://<slug>.pages.dev` origin (and previews) and relies on the key for access. Accepted risk: the app's own code
  shares the page with the key, so a bad build could send notes for that one order; it can do nothing else.
- **Rounds on the Floor.** The order stays `delivered` while rounds come and go, so colours and counts stay per order
  stage. A delivered order's row adds a small round badge ("Round 2 · building", "Round 2 · check it"); a round's
  preview to check is a Needs you item and sits in the Changes queue. The Delivered count counts orders.
- **Cloudflare clean-up stays in GitHub.** Deleting a test order, Cancel and refund (if anything was deployed) and the
  day-30 expiry start a short studio `cleanup` job (as `deliver` does), passing the build-free slug only. If the
  dispatch fails, the order records a pending clean-up that the daily job retries and Needs you shows after a day.
- **Round limits.** `rounds_max` holds lifetime totals (Starter 3, 2 weeks 14) and is null for the 30-day plan, which
  uses `rounds_per_day = 3` per ET day. A round counts when sent. A round whose every note the owner strikes doesn't
  count (the client gets it back), in the client's favour.
- **Contact details in notes.** The tidy step is told to leave out phone numbers, emails and surnames unless the line
  is clearly about the app's content, and the robot gets only accepted lines, as briefs today. Typed notes go as typed.
  Accepted as 3a-1 accepted it for briefs; the owner sees every round before it's delivered.

## Constraints

- The public repo holds no secrets and no client data; the studio repo stays private and holds no contact details.
- Client apps stay phone-only (no accounts, no server of their own); the notes panel talks only to `client-notes`.
- Phone first: every new screen fits 360 px, in both orientations, with 44 px touch targets, on the Floor and the
  client side.
- Business times in ET (`docs/decisions.md`); the client's order page in the client's own time.
- Stripe stays in test mode until the owner goes live; everything here is proven on test orders.

## Left to the builder

- The order of the work and how it splits into tasks; migrations' exact shape; function names beyond those named.
- The tidy prompt and its output schema, with tests on sample transcripts that check it invents nothing and keeps
  edits on a merge.
- The notes panel's look within the client app (a quiet tab and sheet that doesn't fight the client's design), and
  the tutorial cards' look (in NinthWindow's style).
- How the fan-out animates in React (the mockup used a CSS grid-rows transition with a stagger).
- How the zip is made and stored, and how `deliver` and handover jobs are added to the studio workflow, within [§3]
  and [§6].
- The idle timer's implementation (one listener set, paused while a sheet is mid-upload, for example).

## Calls Claude made (owner to check)

- The phone's own speech recognition, with typing as the fallback, and the line about Google's speech service.
- Each talked line counts as one note; the raw words are kept for the owner only.
- Tidy limits: 10 a day per notes key, 20 minutes of words each.
- Three tutorial cards, shown on first open and linked from the order page and delivery email.
- The five colours beyond the owner's three (Building blue, Testing violet, Delivered teal, Complete graphite,
  Declined grey), and colour always paired with the stage word.
- Idle sign-out choices of 1, 5, 10, 15 or 30 minutes.
- The brief card's preview line taken from the owner's brief.
- An empty, optional block in the handover email for the subscription offer, review request and portfolio ask.
- The amber "May be outside a revision" mark and the "counts as 3" wording in Check my notes.
- The kinds used to tag lines for learning.
- Everything in §8: the handover check, pairing codes, iPhone speech, the network rule, round badges, clean-up jobs,
  round limits and contact details in notes.
