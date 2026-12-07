# Pearl cube, intro splash, order page and email summaries: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring the pearl cube back where there is room for it, add an intro splash after Begin, and turn the order page and the order and save-for-later emails into a receipt that includes the client's request.

**Architecture:**
- **Client:** a shared `PearlHero` in the app frame (question and links routes) that spins on each step change; an `Intro` overlay driven by a transient (not persisted) flag in `useFlow`; the Paid stamp is replaced by the pearl cube; the order page gains 4 sections.
- **Server:**
  - `renderEmail` gains a header image, `reply_to` and an optional list of cards.
  - The webhook passes the order's summary cards.
  - draft-save passes the draft's cards, or the answers as cards.
  - order-view returns `refLinks` and `photos`.

**Tech Stack:** Vite React TS, zustand, Playwright, Vitest; Deno edge functions with `deno test`.

**Spec:** `docs/superpowers/specs/2026-12-07-pearl-cube-intro-order-page-design.md`

## Global Constraints

- The 15 questions don't change.
- Home is unchanged, with no pearl cube on it.
- Every animation is off under `prefers-reduced-motion: reduce`, and each one lasts 500 ms or less, except the splash's 3.5 s auto-continue.
- Email image: `https://ninthwindow.app/icons/email-cube.png`, alt "NinthWindow". `reply_to` is `team@ninthwindow.app` on client emails; the owner alert has no image.
- Email cards: text cut at 600 characters, at most 20 cards, everything HTML-escaped.
- Copy, verbatim:
  - "A few quick questions."
  - "Answer as best you can — you'll review and edit everything with us before you submit."
  - "Let's go"
  - "What happens next"
  - "What you asked for"
  - "Your plan and payment"
  - "Questions?"
  - "Email team@ninthwindow.app, or reply to any email from us."
  - "Questions? Just reply to this email."
  - "Here's what you've told us so far"
- Secrets are never committed (the repo is public).

## Review Focus

- **A resumed or picked-up client** (with answers, or arriving by `#resume-`) never sees the splash. Test in Task 2.
- **The Back key on question 1** goes home, and the splash doesn't come back on the next Begin once answers exist. Test in Task 2.
- **Card text holding `<script>` or `"`** is escaped in the email HTML, and the plain-text part has no HTML. Test in Task 4.
- **An order with no summary**, such as an old order or a failed summary, still gets the order email, with the answers as cards. The order page hides "What you asked for" when there is nothing to show. Tests in Tasks 4 and 5.
- **A `ref_links` entry that isn't https, or is malformed,** in an order's answers is never returned by order-view. Test in Task 5.

---

### Task 1: Pearl cube in the frame, on Paid, and the app icons

**Files:**
- Create: `apps/client/src/ui/PearlHero.tsx`
- Modify:
  - `apps/client/src/App.tsx`
  - `apps/client/src/screens/Paid.tsx`
  - `apps/client/src/theme.css`
  - `apps/client/public/icons/{icon.svg,maskable.svg,icon-192.png,icon-512.png,maskable-512.png,apple-touch-icon.png}`
- Create: `apps/client/public/icons/email-cube.png` (240×240, transparent)
- Test: `apps/client/e2e/flow.spec.ts`

**Interfaces:**
- **Produces:** `PearlHero({ step }: { step: number })`. It renders a `div.nw-hero` holding `<Cube variant="pearl" size={96} />`. When `step` goes up it adds the class `nw-hero--fwd`; when it goes down, `nw-hero--back`. The class is removed on `animationend`.

- [ ] **Step 1: Write the failing e2e tests** in `flow.spec.ts`:
  - `pearl cube above the step bar on questions, not on home`:
    - On `#home`, `.nw-hero` has count 0.
    - After Begin, on the first question, `.nw-hero` is visible.
    - After Next, `.nw-hero` has class `nw-hero--fwd`.
  - `paid page shows the pearl cube, not the stamp`: `.nw-paid__stamp` has count 0, and `.nw-paid__cube svg` is visible.
- [ ] **Step 2: Run them.** Run `cd apps/client && npx playwright test e2e/flow.spec.ts --trace off`. Expected: they FAIL.
- [ ] **Step 3: Implement.**
  - **App.tsx:** for `q` and `refs` routes, render `<PearlHero step={…}/>` between the header and `<main>`. The step comes from `stepOf` in `flow.ts`: for `q` routes, the route's question id; for `refs`, the id `'refs'`.
  - **CSS:** keyframes `nw-hop-fwd` (translateY -8px and rotateY 360deg) and `nw-hop-back` (rotateY -360deg), 450 ms, with a mint `drop-shadow` at the midpoint. Under reduced motion, `animation: none`.
  - **Paid:** replace the stamp div with `<div className="nw-paid__cube"><Cube variant="pearl" size={150}/></div>`, centred, with a 500 ms spin-in.
  - **Icons:** use the pearl cube geometry from `public/icons/cube-pearl.svg` on an `#eef0f2` tile. Keep the existing rx of 112 for `icon.svg`, a full bleed for maskable, and the same inner sizes as today. Rasterise the PNGs with a one-off Playwright script in the scratchpad; the script is not committed.
- [ ] **Step 4: Run the tests again.** Expected: they PASS. Then run the whole e2e suite, so `order.spec` and `summary-pay` still pass.
- [ ] **Step 5: Commit** with the message `feat(client): pearl cube on questions and Paid; pearl app icons`.

### Task 2: Intro splash after Begin

**Files:**
- Create: `apps/client/src/screens/Intro.tsx`
- Modify:
  - `apps/client/src/state.ts`: the transient `intro: boolean` and `setIntro(v)`, excluded from persist via `partialize`.
  - `apps/client/src/screens/Home.tsx`
  - `apps/client/src/App.tsx`
  - `apps/client/src/theme.css`
- Test: `apps/client/e2e/flow.spec.ts`, `apps/client/src/state.test.ts`

**Interfaces:**
- **Consumes:** `isFresh(answers)` from `flow.ts`.
- **Produces:** `useFlow.getState().setIntro(true)`. `<Intro onDone={() => setIntro(false)} />` is rendered by App while `intro` is true. It is a `role="dialog"` with `aria-modal`, `aria-labelledby` on its h2, and focus on **Let's go**.

- [ ] **Step 1: Write the failing tests.**
  - **state.test:** `intro is not persisted`. Call setIntro(true), then check that the `nw-flow` JSON in localStorage has no `intro` key.
  - **e2e `intro shows once for a fresh start`:**
    - Begin shows the dialog "A few quick questions.".
    - Pressing **Let's go** hides it and shows the first question's heading.
    - Type an answer, go Back to Home and press Begin again: the dialog doesn't appear.
  - **e2e `intro moves on by itself`:** the dialog is gone within 5 s with no input.
  - **e2e `no intro on resume`:** start with answers seeded in storage, press Begin, and the dialog count is 0.
- [ ] **Step 2: Run them.** Expected: they FAIL.
- [ ] **Step 3: Implement.**
  - **Home:** `begin` calls `setIntro(true)` when the answers are fresh.
  - **App:** in the `start` route effect, call `setIntro(true)` under the same condition.
  - **Intro:** auto-continue at 3500 ms. A tap on the backdrop or the button, or Escape, continues. It contains the pearl cube (size 120) with a spin-in, the two lines of copy, and the **Let's go** pill. Clean up the timer on unmount.
- [ ] **Step 4: Run them again.** Expected: they PASS. Also run `npx vitest run` and `npx tsc -b`.
- [ ] **Step 5: Commit** with the message `feat(client): intro splash after Begin`.

### Task 3: Email template: image, reply_to, cards

**Files:**
- Modify: `supabase/functions/_shared/email.ts`
- Create: `supabase/functions/_shared/email.test.ts`

**Interfaces:**
- **Produces:**
  - `renderEmail(template, vars, cards?: { title: string; text: string }[])` returns `{ subject, html, text }`.
  - `sendEmail(to, template, vars, opts, fetchFn?, cards?)`. The request body adds `reply_to: 'team@ninthwindow.app'` for every template except `owner_alert`.
  - `EMAIL_CUBE = 'https://ninthwindow.app/icons/email-cube.png'`
  - `REPLY_TO = 'team@ninthwindow.app'`

- [ ] **Step 1: Write the failing tests** (Deno):
  - `client emails carry the cube and reply_to`: render `draft_saved`. The html includes `EMAIL_CUBE` and `alt="NinthWindow"`. The sendEmail body sent through a fake fetch has `reply_to === REPLY_TO`.
  - `owner_alert has no cube or reply_to`.
  - `order_received lists the 3 steps and the cards`: the html includes "What happens next", 3 `<li>` items, "What you asked for" and each card's title. The text part includes each card's text and "Questions? Just reply to this email."
  - `draft_saved with cards`: includes "Here's what you've told us so far".
  - `cards are escaped and capped`: a card with text `<script>"x"` shows as `&lt;script&gt;&quot;x&quot;`. A 700-character text is cut to 600 plus "…". 25 cards give 20.
- [ ] **Step 2: Run them.** Run `cd supabase/functions && deno test _shared/email.test.ts`. Expected: they FAIL.
- [ ] **Step 3: Implement.**
  - The `Copy` type gains `steps?: string[]` and `cardsHeading?: string`.
  - **order_received:**
    - lines: "Thank you, <name>." and "Your brief will be ready in up to 72 hours, often sooner."
    - steps:
      1. "We write your brief: a plan of your app."
      2. "You read it on your order page. Approve, and we charge the amount we're holding; decline, and the hold is released and you keep the brief."
      3. "We build it, you test it with your plan's rounds of changes, and you get your app and its code."
    - cardsHeading: "What you asked for"
    - closing line: "Questions? Just reply to this email."
  - **draft_saved:** cardsHeading "Here's what you've told us so far".
- [ ] **Step 4: Run them again.** Expected: they PASS. Then run `deno test .` and check that nothing else broke.
- [ ] **Step 5: Commit** with the message `feat(email): pearl cube header, reply-to team@, request summary`.

### Task 4: Send the cards with the order and save-for-later emails

**Files:**
- Modify:
  - `supabase/functions/stripe-webhook/index.ts` (`sendOnce`)
  - `supabase/functions/draft-save/index.ts`
  - `supabase/functions/_shared/db.ts`: `OrderRow.answers?: unknown`
- Create: `supabase/functions/_shared/emailCards.ts`
- Test: `stripe-webhook/index.test.ts`, `draft-save/index.test.ts`, `_shared/email.test.ts`

**Interfaces:**
- **Produces:** `emailCards(summary: unknown, answers: unknown): { title: string; text: string }[]`.
  - It uses the stored `summary.cards` when there are any (a card's title and text, non-empty text only).
  - Otherwise it uses `cardsFromAnswers(visibleAnswers(answers))` from `_shared/summary.ts` and `_shared/questions.ts`.

- [ ] **Step 1: Write the failing tests.**
  - `emailCards prefers summary cards; falls back to answers; [] for junk`.
  - **webhook:** the order_received email body sent to the fake Resend contains a summary card's title.
  - **webhook:** with `summary: null` and answers `{ purpose: 'Track my plants' }`, the email contains "Track my plants".
  - **draft-save:** the first save with an email and answers `{ purpose: 'Track my plants' }` sends a draft_saved email containing "Track my plants".
- [ ] **Step 2: Run them.** Expected: they FAIL.
- [ ] **Step 3: Implement.** `sendOnce` passes `emailCards(o.summary, o.answers)` for `order_received` only. draft-save passes `emailCards(<the summary written>, b.answers)`.
- [ ] **Step 4: Run `deno test .`.** Expected: all tests PASS.
- [ ] **Step 5: Commit** with the message `feat(email): the client's request in the order and save-for-later emails`.

### Task 5: The order page as a receipt

**Files:**
- Modify:
  - `supabase/functions/order-view/index.ts`
  - `apps/client/src/api.ts`: `OrderView.refLinks?: RefLink[]` and `photos?: number`
  - `apps/client/src/screens/Order.tsx`
  - `apps/client/src/theme.css`
- Test: `supabase/functions/order-view/index.test.ts`, `apps/client/e2e/order.spec.ts`

**Interfaces:**
- **Consumes:** `validRefLinks` and `normaliseRefUrl` from `_shared/refs.ts`; `PLAN_LINE` from `ui/PlanDial.tsx`; `dollars` from `Plan.tsx`.
- **Produces:**
  - order-view adds `refLinks`, built from `answers.ref_links`. Only entries whose url passes `normaliseRefUrl` are kept, at most 10.
  - It also adds `photos`, the count of entries in `uploads` that have a string `path`.

- [ ] **Step 1: Write the failing tests.**
  - **order-view:** `returns refLinks and a photo count`.
  - **order-view:** `drops non-https ref links` (`javascript:alert(1)` and `http://x.com`).
  - **e2e, submitted order:**
    - It shows the headings "What happens next" (3 list items), "What you asked for" (the mocked cards' titles, "2 photos" and the link text), "Your plan and payment" (the fee and "held, not charged until you approve") and "Questions?" with a `mailto:team@ninthwindow.app` link.
    - At stage `building`, "What happens next" is gone.
    - With an empty summary, no links and no photos, "What you asked for" is gone.
- [ ] **Step 2: Run them.** Expected: they FAIL.
- [ ] **Step 3: Implement** the sections below the stage cards in this order: steps (stages submitted and brief only), request, plan and payment, questions. Links open with `rel="noopener noreferrer"` and `target="_blank"`. The plan name comes from the existing plan labels in `Plan.tsx`/`PlanDial.tsx`.
- [ ] **Step 4: Run them again.** Expected: they PASS. Then run the full e2e suite, `npx vitest run`, `npx tsc -b` and `deno test .`.
- [ ] **Step 5: Commit** with the message `feat(order): what happens next, the request, plan and payment, questions`.

### Task 6: Docs, review, PR

- [ ] Update the docs:
  - `docs/decisions.md`: the pearl placement, the email image and reply-to, the intro.
  - `docs/handoff.md`: what shipped.
  - Marketing note: the pearl icons are the marketing images.
- [ ] Get a final fresh review of the branch and fix what it finds.
- [ ] Push `claude/festive-ride-x709oe` and open a draft PR against main.
- [ ] Wait for CI, then tell the owner the PR is ready, with the link.
