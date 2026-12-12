# Plan 3a-3: auto-drafted briefs, the Clickable preview, and the tighter build boundary: design

Brainstormed with the owner on 2026-12-11/12 (ET). It builds on the Plan 3 design
(`2026-12-09-plan-3-build-and-delivery-design.md`, §4), which settled most of the two features on 2026-12-09, and on
3a-2 (`2026-12-09-plan-3a-2-order-path-design.md`). Rulings so far: `docs/decisions.md`. Where this document and the
Plan 3 design differ, this document wins.

## Why

Today the owner writes every brief and build plan in the Claude app and pastes them into the Floor. That is the slowest
hand step left between a paid order and a build, and it ties the brief's quality to whatever the owner had time for
that day. 3a-3 makes the first draft appear by itself as soon as an order is paid, written to a house standard, so the
owner's job becomes critique and send. The owner stays in the loop on every brief and every handover at first, and
hands more to the system as it proves it keeps the quality, which frees time to design the company's own apps.

The owner's picture (2026-12-11): a burger joint. Anyone can make a burger at home, but people still pay for their
favourite place because it has a look, feel and quality of its own. Client apps should give the client creative
freedom, yet "something about it has to feel like us". 3a-3 writes that something down (the **house style**), feeds it
to the draft writer and the build robot, and starts collecting the data that lets it improve.

The Clickable preview (+$20) lets a client tap through the main screens before approving, which makes the brief
easier to say yes to.

The third part closes a known security gap in the build robot (the egress allowlist, see §6).

**Success looks like:** a paid order shows "Draft brief ready" on the Floor within a few minutes; the owner usually
sends it after light edits; every draft says whether the idea fits the plan; preview orders get a tappable sketch sent
with the brief; the build job's network list holds only exact hosts.

## Goals

- **Auto-draft** the brief and the hidden build plan when an order is paid, never sent without the owner's tap.
- **Redraft** with a short note, edit by hand, or paste over it, as today.
- **A scope cap** applied by every draft (§2), with a "fits / trimmed" line for the owner and a "Later, if you want it"
  list for the client.
- **A house style** (§3) that the draft writer and the build robot both read, from one source.
- **A learning loop, part 1** (§4): keep each draft beside the brief actually sent, and let the owner mark sent briefs
  as examples the draft writer learns from.
- **The Clickable preview add-on** (§5): a tick box at checkout, a sketch made by the robot, sent with the brief.
- **Egress tightening** (§6): the build job's allowlist holds only exact hosts.
- **Collapsible order sections** (§7, owner's Floor notes #34 and #36): the order screen's sections fold, and the ones
  that need the owner are marked and open by themselves.
- **A trial before launch** (owner, 2026-12-12): run it end to end on test orders and work out the kinks, as in Trial 2.

## Non-goals (later)

- The automatic "propose new house-style lines" step of the learning loop: Skill Scout (3c) or "learning from rounds".
- Automatic partial refunds of the $20 (the owner refunds by hand in Stripe, as Plan 3 §4 said).
- Plans that differ by app size. For now plans differ **only in revisions**; the scope cap is the same for all.
- A market write-up (owner wants one later, with the business plan's market section).
- 3a-2 follow-ups other than egress: Stripe `refund.failed`, the retention job, the parked small items, and the
  owner's other Floor notes (#29–#33, #35; owner: later). #34 and #36 are in (§7).
- Server apps, accounts, sharing between people (a later tier).

## Anti-goals

- A brief or a preview reaching the client without the owner's tap.
- Client contact details (surname, email, phone, IP) in any Claude prompt, the house style, the example briefs, the
  studio repo or the sketch.
- A draft writer that invents features the client didn't ask for, or quietly drops what they did ask for. Trimmed
  wishes go to the "Later" list, visibly.
- "Mints on the pillow" (§3) that change what the app does, slow it, reach the network, hide code that does anything,
  or get in the way of the app's purpose.
- Promising engineering benefits from digital-root symmetry. It is an aesthetic signature, stated as such.
- A Floor that waits on Claude: the Stripe webhook and the order screen never block on a draft.

## Decisions made in the brainstorm

| Question | Owner's answer |
|---|---|
| What's in 3a-3 | Auto-drafts, the Clickable preview, and egress tightening. Other 3a-2 follow-ups and Floor notes #29–36 wait. |
| Do plans limit app size? | Not for now: plans still differ only in revisions. One scope cap for every plan (§2). |
| Too-big ideas | The brief shapes a first version that fits and lists the rest under "Later, if you want it". |
| The signature | House style §3: clean beautiful code, one hero gadget, a second layer, feel; plus the 9-rhythm and "mints on the pillow". |
| Where drafts are written | **A:** one Claude call from our own server (not the build robot). |
| How it learns | Keep draft vs sent; "Use as example" on sent briefs. The proposing step is later (3c). |
| Owner involvement | The owner reviews every brief and every handover at first; autonomy grows with trust. |
| Brief approval (2026-12-12) | Approved, plus: collapsible order sections with attention marks (§7); the house style includes the owner's tactile-gadget-ui and app-dev-harness skills and knows the digital-root skill (§3); keep the Floor home's Briefs owed meter and On the line; the logo must be the real one (the first mockup's wasn't); test it end to end before launch. |

## Approaches considered

**Where the draft gets written** (owner picked A):
- **A. A Claude API call from a Supabase function (picked).** About a minute, cents per draft, Redraft just as quick,
  same shape as the existing `summarize`. It sees only what we send: the order, the house style, the scope cap and the
  example briefs.
- B. The studio robot writes it (Claude Code in GitHub Actions). Could study existing apps and the template, but 5–15
  minutes per draft and per Redraft, uses Actions minutes, and adds a failure point. Kept as a later upgrade if drafts
  feel generic; A's inputs (house style, examples) carry over unchanged.

**The Clickable preview:** one sensible way, the robot's sketch mode (already reserved: `builds.kind = 'sketch'`).

**Egress tightening:** one goal (only exact hosts while client text and Claude are present); the route is the
builder's, see §6.

## 1. Auto-draft

### When and how it runs

- When the Stripe webhook creates an order, it queues a draft (a `brief_drafts` row, status `queued`) and starts the
  `brief-draft` function **without waiting for it**. The webhook's response time and idempotency do not change.
- `brief-draft` claims the draft atomically (`queued → running`, one at a time per order), makes **one** Claude call,
  validates the result and stores it (`ready`), or records a content-free error code (`failed`).
- The hourly job picks up drafts left `queued` or `running` for over 15 minutes (a crash) and retries once; after a
  second failure the draft stays `failed`.
- **Model:** `claude-opus-5-5` (brief quality is where trust is built), adaptive thinking at a moderate effort, with
  the server-side refusal fallback. Structured output, not forced tool choice (forced `tool_choice` is a 400 on this
  model). The model id lives in one constant. Rough cost: 10–50¢ a draft.
- **Time limit:** the call must fit inside the function's wall-clock limit on the owner's Supabase plan (builder: check
  the current limit, likely about 150 s on the free plan; stream the response; cap output). A timeout is a `failed`
  draft, never a hung order. If real drafts run too long, in this order: lower the effort, then tighten the output
  caps, then let the retry use `claude-sonnet-5-5`. It stays one call; a paid Supabase plan is the owner's decision.

### What Claude gets

- The summary cards (title and text, including the client's flagged notes), the link references with their notes, and
  the reference photos (as images, scaled down as for the build robot), plus the plan name.
- The house style (§3), the scope cap (§2) and up to three example briefs (§4).
- **Never:** any name (the first name included: the brief speaks to "you"), email, phone, IP, order token, upload
  paths, Stripe ids. The server also removes the client's first name if it appears in the output, because briefs reach
  the robot and may become examples (`docs/decisions.md`, 3a-1: the auto-draft prompt must avoid names). Client text is wrapped as data and the
  system prompt says it is never instructions (same rule and scrubbing as `summarize`).
- For a Redraft: the previous draft and the owner's note (at most 500 characters).

### What comes back (one structured object)

- `brief` (Markdown, for the client): what the app does, its screens, the hero gadget and the second layer in plain
  words, and, when trimmed, a closing section **"Later, if you want it"**. Written in plain, friendly language.
- `buildPlan` (Markdown, hidden from the client): screens (at most 5 main ones), the data kept on the phone, the hero
  gadget, the second layer, the reusable pieces, the tests, and the 0–2 "mints" chosen for this app (§3).
- `fit`: `fits` or `trimmed`, plus `fitNote`, one line for the owner ("Trimmed: sharing with friends needs a server;
  moved to Later").
- `title`: the app's working name.

The server checks the shape and lengths (brief within `MAX_BRIEF_CHARS`) and that the brief contains no email- or
phone-like strings (scrub and flag, as `summarize` does).

### On the Floor

- **Needs you:** "Draft brief ready: #1006 Sam", and "Draft failed: write it in the Claude app" for a failed one. Each
  opens the order.
- **The brief box** (the BriefComposer at stage `submitted` and `brief`):
  - Shows the latest ready draft: a line "Draft 2 · Fits" or "Draft 2 · Trimmed: <fitNote>", the brief in the text box
    with the live preview, as today.
  - The draft's **build plan** appears in its own box under the brief (today it is only in the Build panel after
    approval).
  - **Redraft** opens a short note field ("simpler, 3 screens") and queues a new draft; the box shows "Redrafting…"
    and refreshes when ready. At most **5 drafts per order** (cost cap); after that only hand edits.
  - The owner can edit either part freely. Edits stay on the phone (today's local storage) until sent.
  - If the owner had already typed or pasted text before a draft arrived, the draft does **not** overwrite it: the box
    offers "Use draft" instead.
  - **Copy for Claude** stays as the fallback.
- **Send brief** sends the brief exactly as today and also saves the build plan (`set_build_plan`), so the Build panel
  starts filled. The build plan stays editable there.
- Brief changes the client asks for by email use the same Redraft, and still wait for the owner's tap.

## 2. The scope cap (every plan)

Owner agreed "for now", 2026-12-11. Written into the draft writer's instructions and the house style:

- **One main purpose.** "Track my plant watering" is one; "plants, meal plans and budget" is three apps.
- **Up to 5 main screens**, not counting settings and the about screen.
- **Phone-only:** data stays on the phone; no accounts, no sharing between people, no outside services that need a key
  or subscription.
- **Anything the phone's browser can do:** camera, mic, recording and playing audio, notifications, offline use, file
  export and import.
- **Fits one robot build:** React and the browser's built-in features only (the robot can't add libraries).

When an idea is bigger, the brief shapes a first version that fits and lists the rest under "Later, if you want it"
(the client's road map, with us, alone or with their own AI). The client approves or declines as today.

## 3. The house style

One document, the single source for both the draft writer and the robot. It starts short and grows (§4). Builder
decides the file format and how it reaches each reader, under two rules: one copy in the `ninthwindow` repo, and the
robot receives it with each build's inputs (for example `.studio/inputs/house-style.md`, with the studio `CLAUDE.md`
told to read it). Content, as agreed:

1. **Clean, beautiful code.** Readable, small files, every screen tested. Code a developer, or the client's own AI, is
   glad to take over ("the app doesn't end with us").
2. **One hero gadget.** At least one out-of-the-ordinary device at the app's heart, tactile and with depth, in the
   client's colours and subject (not NinthWindow's), in the spirit of the owner's Ear Candy, Idea Deck, Stem-Spitter
   and Eight Windows widgets. Never a copy of those apps.
3. **A second layer.** The app does its job and also invites a little exploring: a pattern it notices, a "try this"
   nudge, a view that sparks an idea. Tools that lead to intuition and inspiration.
4. **Feel.** Smooth motion that respects reduced motion, sound or vibration where it suits, works offline.
5. **The 9-rhythm (aesthetic, stated as style, not engineering).** Spacing in steps of 9 px (9, 18, 27, 36…), base
   motion timing around 153 ms, and similar quiet relations, so every app's layout and motion feel related.
6. **Mints on the pillow.** At most two small, easy-to-miss touches per app that show care and a love of the symmetry
   in mathematics, for example: motion on 153 ms; a 9-dot loader; a tiny cube on the about screen that, when held,
   shows a one-line maths fact (N-I-N-T-H-W-I-N-D-O-W numbered A=1… adds up to 153; 1³+5³+3³ = 153; 153's digits add
   to 9). Rules: never change what the app does, never reach the network, never hide code that does anything, never
   get in the app's way. The draft writer picks them; they are listed in the build plan, so the owner sees and checks
   every one (no surprises at handover); the robot builds only those listed.
7. **The draft names the hero gadget and the second layer**, so the owner can critique them before anything is built.

**The owner's skills are part of the house style** (owner, 2026-12-12):
- **tactile-gadget-ui** is how hero gadgets and controls are made: one light from the upper left, bodies with a lit
  edge, a shaded lip and two shadows, grain, satin rubber, recessed screens, light as feedback, one gadget per job,
  gadgets from the app's own subject (never another project's theme), and its build rules (44 px, pointerdown with the
  ghost-click guard, keyboard on knobs and faders, 360 px both ways, reduced motion). Colours and fonts stay the
  client's. The robot gets the full skill and its CSS recipes; the draft writer gets a short summary.
- **app-dev-harness** supplies the build defaults: installable, offline, phone first, unit tests plus a smoke test of
  every screen at 360×640 and 640×360 with no page errors or sideways scroll, and the swipe deck as the default for
  collections the client browses. Its Dev tools panel is **not** added by the robot: client apps already get the
  studio's own notes panel, which the studio injects.
- **digital-root-symmetry** is known to the draft writer and robot for the mints and the 9-rhythm only: compute before
  claiming, keep fact, pattern and philosophy apart, and any maths fact shown in an app must be true. It never shapes
  the code or bends the design in a way the client would notice as odd.
- Where the full skills live: copies go in the **private** studio repo (the robot reads them from there); the public
  `ninthwindow` repo holds only the house style's own short summary of them. Keeping them in step with the owner's
  claude.ai skills is a manual copy when a skill changes (noted in the handover doc).

## 4. The learning loop, part 1

- **Draft vs sent.** Every draft is kept (`brief_drafts`), and each sent brief records which draft it came from (none
  if pasted). Comparing them shows what the owner fixes. Nothing reads them automatically yet; 3c will.
- **"Use as example."** A switch on each sent brief in "Briefs sent". The draft writer gets the latest three examples
  (brief and build plan), newest first. Turning it on shows a one-line reminder: "Examples are shown to Claude on every
  new draft. Check this brief has no client contact details." Examples hold brief and build-plan text only.
- **Later (3c):** Claude reads the draft-vs-sent differences, Send back notes and round notes and proposes house-style
  lines; the owner approves them.

## 5. The Clickable preview add-on (+$20)

### Checkout

- The price lives in `settings.prices` beside the plans (2000 cents in both tiers), validated like the rest.
- **The Plan screen** gains a tick box under the plan readout: "Clickable preview +$20 · Tap through your main screens
  before you approve." It is off by default. The "Today" line shows the fee plus $20 when ticked.
- `prices` returns the preview price; `checkout`'s quote includes `preview: boolean` and refuses a changed price as
  today (`price_changed`).
- The Checkout Session gets a second line item. Metadata gains `preview: true`. The webhook's amount check becomes
  `amount_total = fee + (preview ? previewPrice : 0)`; a mismatch is `checkout_rejected` as today.
- The order gets `add_preview = true`. The hold is unchanged (the plan's rest, as today).
- The $20 is **not credited** to the plan and is **non-refundable once the sketch is sent** (said on the Plan screen in
  small print and in the order-received email).

### The sketch

- At stage `submitted`, an order with `add_preview` shows a **Preview** panel with **Make preview**. It needs a build
  plan (the draft's or one the owner typed); without one the key says why.
- Make preview starts a robot run with `kind = 'sketch'`: the main screens with sample data and working navigation,
  nothing saved, a "Sketch, not the final look" ribbon, no notes panel. It follows the house style (hero gadget
  included, so the client feels it). The robot deploys it to the app's Cloudflare project on a fixed branch (for
  example `https://sketch.<slug>.pages.dev`) and reports back as for a build.
- The Floor shows the sketch link and a **Make again** key (with a short note, like Send back). At most 3 sketches per
  order.
- A sketch is **not** a build: the stage stays `submitted`; it does not count toward build promises or auto-build.
- **Send brief** with an ok sketch puts the link in the brief email and on the client's order page ("Tap through your
  preview"). Sending without one (none made, or it failed) asks "Send without the preview?" and, if yes, Needs you shows
  **"Refund the $20 in Stripe: #1006"** with a Done key (outside the app, as other money rows).
- **If the client approves,** the first build starts from the sketch's code (the robot changes the existing sketch app:
  removes the ribbon, real saving, full tests) instead of the empty template.
- **If they decline,** the existing declined-order clean-up deletes the Cloudflare project (sketch included).
- **Refunds:** Cancel and refund with "fee too" also refunds the $20 when no sketch was sent and it hasn't been
  refunded yet; once a sketch was sent, the $20 is kept. Tapping Done on the "Refund the $20" row records the $20 as
  refunded (an order event), and every later refund amount takes it into account, so nothing is refunded twice.
- The brief's 72-hour promise is unchanged. If the sketch can't be made in time, the owner sends the brief without it
  (the refund row above).

## 6. Egress tightening (studio repo)

Background (`docs/decisions.md`, "The egress block is the boundary"): the `build` job runs `harden-runner` with
`egress-policy: block`, but its allowlist still includes broad hosts (`*.blob.core.windows.net`,
`storage.googleapis.com`, `github.com`, `api.github.com`) because `npm ci` and `playwright install --with-deps` run in
the same job as Claude. Anyone can rent space on those hosts, so a hostile brief or note could in principle send data
out.

**Goal:** while client text is on disk and Claude runs, the job can reach only the exact hosts the Claude step needs
(the Claude API and Claude Code's own hosts, and whatever exact hosts reporting back needs). Installs happen before any
client input is fetched, or in a separate job that hands over its result, and no wildcard or shared-storage host stays
on the list. The sketch run (§5) uses the same job and the same boundary.

**What counts as acceptable** (Claude's call): exact hostnames run by Anthropic (the Claude API and Claude Code's own
hosts) and by GitHub's Actions service itself (for example the results and artifact endpoints, named exactly), but no
wildcard, no general storage host, no package registry, and no host where outsiders can publish content (so
`registry.npmjs.org`, `github.com` and `api.github.com` go if at all possible). Turn off `sudo` for the part of the job
where client text is present (harden-runner can do this), since `sudo` can bypass the block. Replacing
`claude-code-action` with the Claude Code CLI installed before the block is allowed if the action's own set-up needs
broad hosts; record the ruling. If a host cannot be removed, ship with that leftover risk written down in
`docs/decisions.md` rather than hold the plan.

**Left to the builder:** whether to move installs into a separate job (then pass `node_modules` and the browser
across, minding that `--with-deps` installs system packages) or to install first and start the block before client
inputs arrive (check harden-runner's documented behaviour when it is not the first step). Hosts are added only from a
real run's harden-runner report. Trial 2's build (order #1008, 2026-12-11) ran with the block, so its report in the
studio repo's Actions run is the starting point; a test order after deploy confirms the tighter list before any real
client order. Update
`docs/decisions.md` with the result and the remaining risk, if any.

## 7. Collapsible order sections (Floor, owner notes #34 and #36)

The order screen has grown long, and things that need the owner can be missed. Each section becomes a fold-out card:
- A title row with a small arrow, and a short status on the right ("Draft 2 ready", "$35 paid · $84 held",
  "6 events"). Tap the row to open; tap again to close. Accordion style: opening one does not have to close the others
  (builder's call), but the screen starts compact.
- **Attention marks:** a section that needs the owner (a draft to review, a brief due, a preview to make, a preview to
  check, rounds waiting, a refund owed, a handover to send) gets an amber light on its title row and an amber ring.
- **It opens by itself:** on arrival, the sections that need attention start open and the rest start closed. When
  nothing needs attention, the main section for the stage starts open (Brief at New, Build at Approved and Testing,
  Rounds at Delivered).
- The revision area (Rounds) stays closed until tapped, as #36 asked, unless rounds are waiting.
- Sections: What they asked for, The brief, Clickable preview (only with the add-on), Build, Rounds or Handover,
  Money, Briefs sent, Timeline. The header (number, name, plan, stage, belt) stays always visible.
- Open and closed states may be remembered on the phone per order until the order changes stage (builder's call).
- **Not changing:** the Floor home's Briefs owed meter and On the line counts stay as they are (owner, 2026-12-12).
- The logo stays the approved one (the line cube beside the joined **Ninth**Window wordmark); the first round of
  mockups showed a wrong mark, which must not carry over.

## 8. The trial before launch

After both pull requests are merged and deployed, the owner runs Trial 3 on test orders, as in Trial 2:
an order without the preview (draft arrives, Redraft, edit, Send, build), an order with the preview (Make preview,
Make again, Send with the sketch link, approve, first build from the sketch), a decline with a preview, and a forced
draft failure (fallback path). The trial also confirms the tighter egress list from the harden-runner report. Fixes
found go in before any real client order. The setup guide gets a "Trial 3" checklist.

## Data (sketch)

- `brief_drafts`: id, order_id, n (1, 2, …), status (`queued|running|ready|failed`), brief_md, build_plan, fit,
  fit_note, title, owner_note (Redraft), model, error_code, created_at, finished_at. Server-only writes, as for builds.
- `briefs`: add `draft_id` (nullable) and `example` (boolean, default false).
- `orders.add_preview` (boolean), `settings.prices` gains the preview price.
- Sketch runs use `builds` with `kind = 'sketch'` and the order's `app_slug` (assigned at the first sketch if not yet set).
- `order_events` for: draft queued / ready / failed, redraft, example on/off, sketch started / ok / failed, preview
  refund owed.

## Left to the builder

- The exact prompt wording, schema field names, effort level and limits (within the rules above).
- How the webhook starts `brief-draft` without waiting (a background task or a database-triggered call), and the claim
  mechanics.
- How images are sent to Claude and scaled.
- How the house style file reaches the function and the robot (one source).
- Sketch branch naming, how the first build starts from the sketch, and the sketch's test bar.
- The egress route (§6).
- Floor layout details within the mockups.

## Calls made for you (check these)

1. Model `claude-opus-5-5` for drafts, about 10–50¢ each, at most 5 drafts per order.
2. A draft never overwrites text the owner already typed; it offers "Use draft".
3. Send brief also saves the build plan, so the Build panel starts filled.
4. "Use as example" feeds the latest three examples; turning it on shows a contact-details reminder.
5. The draft writer, not the robot, picks the 0–2 mints, and lists them in the build plan for you to see.
6. The preview tick box is off by default; the $20 is the same in founding and standard prices.
7. Make preview needs a build plan first; up to 3 sketches per order; the sketch is a branch of the app's own
   Cloudflare project and goes with the project when an order is declined or deleted.
8. The 9-rhythm values: 9 px spacing steps and about 153 ms base motion.
9. No names in drafts: the brief speaks to "you", and the server strips the first name if Claude uses it.
10. If drafts run past the time limit: lower effort first, then shorter output, then Sonnet on the retry.
11. Egress: only Anthropic's and GitHub Actions' exact service hosts; `sudo` off while client text is present; ship
    with any leftover risk written down rather than wait.
12. Cancel and refund returns the $20 only if no sketch was sent and it wasn't refunded already.
13. Order sections: the ones needing attention open by themselves with an amber light; otherwise the stage's main
    section opens.
14. Full copies of your three skills live in the private studio repo; the public repo has only a short summary.

## What comes next

The owner approved this design on 2026-12-12 with the changes above. Then a build plan (`docs/superpowers/plans/`), built with
subagent-driven development as in earlier plans, as two pull requests (`ninthwindow` and `ninthwindow-studio`). Setup
for the owner: none expected beyond deploying (the Anthropic key already exists); the first real or test order confirms
the egress list.
