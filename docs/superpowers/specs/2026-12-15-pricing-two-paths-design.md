# Pricing: one $39 start, two paths after the brief

Date: 2026-12-15. Status: agreed with the owner in conversation; this document waits for the owner's approval. Nothing here is built yet.

## Why

Most people will ask for more than today's scope cap allows (one app, one main job, up to 5 screens, phone-only). The three plans (Starter, 2 weeks, 30 days) differ only in revision rounds, so a bigger idea has nowhere to go: we either trim it or turn it away. The owner wants a model where nobody leaves without something useful, the big jobs pay their own way at a fair price, and our costs stay low enough to make both work.

## The model

0. **Brief turnaround: 24 hours** (owner decision), aiming well under it. Today it is 72 hours. The draft is already automatic; the owner's check is what has to fit. The pitch: "You could do this yourself, but do you want to spend the next day in front of a screen getting it right?" The aim is to get it right the first time.
   - **Auto-send after 3 hours** (owner decision): when a draft is ready, the brief (and its quote) goes to the client by itself 3 hours later unless the owner sent it first. The owner gets a reminder when 2 hours are left and another at 30 minutes. A draft whose quote is past our line goes out without the full-version offer, and the owner is told. The existing 6-hour auto-build and auto-handover defaults drop to 3 hours too (Claude's call, matching the faster promise; both stay owner settings).
1. **One start price: $39** for everyone. $15 is the brief fee; $24 goes toward a Path 1 build. It replaces the three plans and the founding/standard price split (Claude's call: one price is the point; the founding discount can return later as a coupon if wanted).
2. **The brief offers two paths.** The client reads the brief and picks one, or neither.
   - **Path 1: the working app.** What fits the scope cap, built and handed over. **No revision rounds from us.** The client keeps improving it with their own AI (see "Path 1 handover").
   - **Path 2: a quoted full build.** For ideas past the cap. Priced from our costs plus a small margin, every line shown (see "Path 2 quote").
3. **Money flow** (owner: "fair; adjust after testing"):
   - At checkout: $15 charged, $24 held on the card (as today's fee + hold).
   - Path 1 chosen: the $24 is captured and the build starts.
   - Path 2 chosen: the hold is released and $24 is taken off the quote.
   - Neither: the hold is released; the client keeps the brief (today's decline).
   - The hold lasts about 7 days. Today's re-hold and "Confirm your card" paths stay as they are.
4. **The $20 Clickable preview is dropped.** Path 1 already gives a working app.

## How Path 1 ends

Owner decision: the client gets the app and gives one check, "Works for me" or "Something's broken". Broken, or not matching the brief, gets one free fix; wanting changes is not broken and goes to their own AI. Then the handover. The rounds machinery is off for Path 1.

## Path 1 handover

The handover is today's (installable app, handover zip with `Start here.html` and `HANDOVER.md`), plus:

- **The notes harness stays in the app after handover**, on by default, client-facing (not our Dev tools panel).
- **A voice mind dump, like the owner's Idea Deck.** The client talks freely; the app transcribes on the phone (the browser's speech recognition; typing is the fallback). Notes keep the screen they were taken on.
- **"Send to my AI".** One button shares the notes (copy, or the phone's share sheet) wrapped in a short ready prompt: what the app is, where its code and `HANDOVER.md` are, and "turn these notes into an itemized change list, then make the changes".
- **The client's AI does the summarizing**, not ours (owner decision): no cost to us per note, no server of ours after handover, the client's words never pass through us, and it works with any AI.
- **A Claude Code mod as a bonus** in the zip, for clients who use Claude Code: it loads the notes when opened, as the Ideas mod does for Idea Deck. ChatGPT has no equivalent for ordinary users, so the prompt is the default path and the mod is extra.
- `HANDOVER.md` gains a short "Keep building with your own AI" section that matches the prompt.
- **How the mod gets the notes** (Claude's call): Send to my AI can also save the notes as a `NOTES.md` file; the client drops it into the app's folder, and the mod reads `NOTES.md` from there. No sync, no server.
- **The harness is free and standard.** This replaces the earlier idea of a paid (~$9) add-on to keep the notes panel after handover.

## Path 2 quote

- **Every brief carries a quoted option** (owner decision, 2026-12-15). A bigger idea gets "The full version" (their whole idea). An idea that fits Path 1 gets "The recommended version": their brief plus 2-3 ideas of our own that would make it great, at a moderate, enticing price, shown as the middle option with an "Our pick" badge. Same quote formula, same payments, same queue. Mockup: `/mnt/project-files/plan-4a/three-options-mockup-v2.png`.

- **The quote comes with the brief** (owner decision). Every brief whose idea goes past Path 1 carries the estimated Path 2 price, its line-by-line breakdown and the expected finish date. There is no "Get a quote" step (it reads as expensive). The order page then offers three buttons: **Build the full version ($X)**, **Build the $39 version**, or **No thanks** (keep the brief). Choosing the full version releases the $24 hold, takes $24 off the price, and charges the first half.
- Claude drafts the quote with the brief (hours estimated from the build plan, Claude use estimated from measured builds); the owner checks it before Send brief, as with the brief itself.

- **Price = (Claude use + any hosting or service costs + the owner's hours at a set rate) × (1 + margin).** Starting values: **$40 an hour** and **15%** margin, both owner settings.
- The quote shows each line ("Review and setup, 6 hours"), then the $24 credit, then the total.
- Underneath, a **comparison** with doing it yourself (an AI subscription's monthly cost and a rough count of hours), so the client sees the saving.
- **Who builds it (owner decision):** the owner, with Claude Code in the cloud, driven from the phone. The client creates their own Supabase account and invites the owner, so it is theirs from day one. This plan covers the quote, the payments and the Path 2 order stage; teaching the robot backend builds is a later plan.
- **Protecting the owner's time (owner decision): a queue, not "back soon".** A Floor limit on Path 2 jobs in progress (starting at 2, can be raised to 3 once real hours are known) and a Floor switch to pause new Path 2 offers. Every quote carries a real **estimated finish date**, worked out from the jobs ahead of it, their estimated hours, and the owner's weekly hours (a Floor setting). A client who says yes when the slots are full goes into the queue at that date; the first half is charged when their job starts, not when they join the queue.
- Scope and inclusions start from the earlier "bigger-project tier" proposal: sign-in and data synced across devices, sharing with a small group, up to about 10 screens and 2-3 main jobs, the client's own Supabase project in their name. Not included: payments, app-store publishing, public launch, sensitive data.
- Owner-approved: Path 2 includes **2 weeks of changes** (bigger builds need a settling-in period that Path 1 does not); payment is **half up front, half when the client is happy** (a card hold lasts about 7 days, too short for a bigger build); jobs quoting over about $1,000 are past our line and we say so.
- Worked example: $15 Claude + $0 hosting (client's own free Supabase) + 6 h × $40 = $255; × 1.15 = $293; less $24 = **$269**. At 12 hours: about $570. So typical quotes land around **$300-600**.
- As the starter app (below) cuts the owner's hours, quotes go down: we get more competitive rather than pad the margin.

## Does $39 pay for Path 1?

Measured robot costs (Dec 2026): a full build $2.50-4.50 in Claude use, a "Make again" about $0.90, small runs $0.20-0.50; whole order #1012 came to $7.22. Brief drafting adds an Opus call (well under $1, not yet measured). Stripe takes about $1.75 across the two charges.

So a Path 1 order costs roughly **$6-8 before the owner's time**, leaving about **$31-33**: about 45-50 minutes of the owner's time at $40 an hour. Path 1 only works if the owner's review of the brief and the handover stays light, which is what the starter app and "the system does more as quality proves out" are for. Path 2 is where the real margin is.

## Building it cheaper: the scaffold

Approaches considered:

- **A. A starter app every build begins from.** One finished base app in the studio repo (or a few, one per common kind of app, if a single base proves too general): the notes harness, the voice mind dump, Send to my AI, install and offline support, the browser smoke tests, the handover files, and **security built in** (owner request): a strict content security policy, no third-party scripts or trackers, data kept on the device, input escaped by default, no secrets in the code, a dependency audit in the tests, and clear export and delete-my-data controls. The robot copies it and writes only the client's own screens. It is a base, not a look, so every app's style can still differ.
- **B. A kit of ready-made parts** (lists, swipe decks, timers, settings screens) on top of A. Saves more per build, but takes longer to make and pushes apps toward looking alike.
- **C. The right model for each step.** Opus writes the brief and build plan (as today); **Sonnet builds** on the starter app; Opus comes back only when tests fail twice.

**Owner's choice: A and C now.** B grows slowly: a part joins the kit only after we have built the same thing three times.

Today the robot pins no model (Claude Code's default for the API key, `--max-turns 200`, `scripts/claude-wrapper.sh` in the studio repo), so C means pinning Sonnet for builds and adding the Opus rescue.

## The questionnaire

From the earlier tier proposal, carried over:

- Replace "more than one device?" and "what should stay in step?" with one question: "Do you need to sign in, use it on several devices, or share it with other people?" A yes means the brief will offer a Path 2 quote alongside a phone-only Path 1.
- Help text under "Who will use it?": "Each person has their own copy on their own phone. Shared lists need a quoted build."
- Reminders: say in the help text that Path 1 apps show reminders when opened or add them to the phone's calendar; alerts that pop up on their own need a quoted build (unless the robot already does real alerts).

## Goals, non-goals, anti-goals

- Goals: one simple price to start; a useful result for every client; big jobs priced fairly and profitably; lower cost per build.
- Non-goals (for now): free general apps with paid customization (owner parked it: keep on the idea list); subscriptions; app-store publishing.
- Anti-goals: Path 1 turning into unpaid revision work; quotes that hide where the money goes; a starter app that makes every client app look the same; anything that needs our servers to keep running for a client after handover.

## What changes in the system (for the plan)

- Prices: settings and checkout move to one $15 fee + $24 hold; the brief promise becomes 24 hours everywhere (page copy, emails, the Floor's overdue clock); the plan dial screen becomes a single price; the three plans and founding tier leave the client site.
- Brief and order page: the brief carries the two paths and, where it applies, the quote; the order page gets "Build the full version ($X)", "Build the $39 version" and "No thanks" in place of approve/decline. Revision rounds are switched off for Path 1.
- Floor: the pause switch, the jobs-in-progress limit, weekly hours and the queue with its estimated dates; a quote section next to the brief draft (Claude use estimate, hours, rate, margin, credit) that goes out with Send brief; a Path 2 order stage with the half-up-front payment.
- Studio: the starter app; Sonnet pinned for builds with an Opus rescue; the handover adds the notes harness, Send to my AI and the Claude Code mod.
- Clickable preview: removed from the client site and Floor.
- Questionnaire changes above.

## Order of work

Claude's call: after Plan 3a-3 is merged and Trial 3 passes, this plan comes next, ahead of Plan 3b (the usage meter). The Clickable preview is removed in this plan, not taken out of the open 3a-3 pull request. The old plans, founding tier and round limits are switched off rather than deleted where removing them would need risky migrations; the plan decides which.

## Later

- **Game-theory stress test** (owner request): once the model is built, run scenarios against it (a client who always picks Path 1 for a big idea, a client who takes the brief and walks, quote shopping, hold expiry, a Path 2 build that runs over its hours) and adjust.
- Free general apps with paid customization (parked).
- An AI-guided questionnaire (owner idea, 2026-12-15): static questions for the facts, a tightly scoped AI guide for describing the idea. Its own plan after this one.
