# Summary card updates and plan descriptions: design (short)

Approved by the owner on 2026-12-07, after the first live test session.

## Why

This is the client's first test of whether we listen, so any hiccup here can turn them away.

- **Summary screen:** a client who corrects a summary card gets no sign that the correction was received. Worse, ticking ✓ on a flagged card silently drops its note from the rewrite, and that looks like "received".
- **Plan page:** the page names the three plans and shows prices, but says nothing about how they differ. A client can't tell why they should pick one plan over another.

## Goals

- A correction feels received the moment the client makes it.
- No note is lost without the client choosing to drop it.
- Each plan explains itself in one line, with no extra options and no wall of text.

Anti-goals:
- More buttons or steps than today on the summary screen.
- Plan copy that promises more than the owner intends, such as "unlimited" without the daily cap.

## Approaches (summary screen)

- **A. Rewrite each card right away, using one of the 3 rewrites.** It feels the most certain, but a client fixing four cards runs out of rewrites.
- **B. Keep the batch rewrite, but make it obvious.** Each flagged card says "we'll fix this when you tap Rewrite". Fewer AI calls, but the client still waits for a later step.
- **C. Both: rewrite each card right away, with a larger limit of 10 card updates per order.** **The owner picked C.** Each summary costs a fraction of a cent, so the larger limit is affordable.

On the server, the summary function rewrites one named card. Reusing the batch rewrite with only one card flagged was rejected: it would also rewrite any other flagged cards.

## Design: summary screen

1. A flagged card shows its note box and an **Update this card** button. The button is enabled when the note has text and updates are left.
2. Tapping it rewrites only that card.
   - While it works, the card shows "Updating…".
   - Afterwards, the card glows mint and shows **"Updated ✓"** for a few seconds, its flag clears, and the new text is in place.
   - On an error, the note is kept and the card shows the message in place: offline, the limit reached, too many tries, or a general failure.
3. The limit is **10 card updates per order**, enforced on the server. It is claimed before the AI call and released if the call fails or falls back, as today. The bottom line reads "N card updates left · Save for later".
4. The **Rewrite flagged · N** button is removed, so the bottom of the screen holds **Looks right →** only.
5. Ticking ✓ on a flagged card with a note asks in the card: **"Drop your note?"**, with **Keep editing** and **Drop it**. A flagged card with an empty note is ticked as today.
6. Tapping **Looks right** while any flagged card still has a note that hasn't been applied shows one line: "A note isn't applied yet — we'll still read it with your request." The client can carry on or stay. Notes still go with the order, as today.
7. Unchanged:
   - the AI's rules for notes: a note can only change a card's wording;
   - the fallback mode, where clients edit cards directly;
   - the drafts' saved summary;
   - the 3-round history of drafts made before this change (the column stays and only its cap changes).

## Design: plan page

One line under the dial for the selected plan:

| Plan | Line |
|---|---|
| Starter | 3 rounds of changes within 72 hours. |
| 2 weeks | Up to 14 rounds of changes over 2 weeks. |
| 30 days | Changes any day for 30 days, up to 3 rounds a day. |

Under all three, one shared line: "A round is one list of fixes and tweaks you send from your app. Changes refine the app in your brief, not a new idea."

The idea that changes are minor and stay within the brief is the owner's. The wording is Claude's proposal.

## The revision model (the owner's, for Plan 2 and later)

- Each delivered app includes a notes tool, like the Dev tools panel. A client collects every bug and tweak into one list and sends it, and that list is one round.
- **Starter:** 3 rounds within 72 hours of the app being delivered for testing.
- **2 weeks:** up to 14 rounds over 2 weeks.
- **30 days:** changes any day for 30 days, with at most 2–3 rounds a day, so clients send everything at once.
- Changes are minor bugs and tweaks within the brief, not a fresh idea. The goal is to nail the app the first time.
- The client may approve early at any time. When the plan's time ends, or the client approves, the job closes, and the client gets the latest version, its documents, and the code of the earlier versions.
- Claude's assumption, for the owner to confirm: the 2-week and 30-day plans stay open for their full time even if the client goes quiet.

The business plan and the design brief change Starter from 2 to 3 rounds, with this model.

## Left to the builder

- Copy for the error lines.
- How long "Updated ✓" shows: about 2–3 seconds.
- The test layout.

The tier ideas brainstorm is a separate, later conversation (see `docs/handoff.md`).
