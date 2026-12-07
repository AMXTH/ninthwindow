# Summary card updates and plan descriptions: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the summary screen, every flagged card gets its own **Update this card** button, which rewrites that card at once (up to 10 per order), and no note is dropped silently. On the plan page, each plan explains itself in one line.

**Architecture:**
- The `summarize` edge function learns an optional `key` in rewrite mode, so it rewrites only that card. Its cap moves from 3 to 10, in the function and in the SQL claim function (new migration 0012).
- The client's `Summary` screen swaps the batch rewrite for a per-card update, and adds the "Drop your note?" and "note isn't applied yet" guards.
- `Plan` shows one line per plan under the dial.

**Tech stack:**
- Supabase Postgres (pgTAP tests)
- Deno edge functions (`deno test`)
- React and Vite client (Vitest, Playwright)

**Spec:** `docs/superpowers/specs/2026-12-07-summary-card-updates-and-plan-copy-design.md`

## Global constraints

- The card-update cap is exactly **10** per draft. The server enforces it: the SQL claim and `MAX_ROUNDS` in summarize. The client shows `N card updates left` (`1 card update left` when N is 1).
- A round is claimed before the Claude call and released when the call fails or falls back, as today.
- The note rules in summarize's `SYSTEM` prompt stay unchanged.
- The fallback mode (`fallback: true`, cards edited directly) stays unchanged.
- The `rewrite_rounds` column stays. Only the cap changes.
- Exact copy:
  - Button: `Update this card`
  - Busy: `Updating…`
  - Done: `Updated ✓`
  - Drop prompt: `Drop your note?`, with `Keep editing` and `Drop it`
  - Unapplied: `A note isn't applied yet — we'll still read it with your request.`
  - Plan lines:
    - Starter: `3 rounds of changes within 72 hours.`
    - 2 weeks: `Up to 14 rounds of changes over 2 weeks.`
    - 30 days: `Changes any day for 30 days, up to 3 rounds a day.`
  - Shared plan line: `A round is one list of fixes and tweaks you send from your app. Changes refine the app in your brief, not a new idea.`
- Logs never carry note text, tokens or card text. Keep summarize's content-free warning codes.

## Review focus

1. **Two Update taps in a row on different cards**, the second while the first is still running. Expected: only one update runs at a time, the other buttons are disabled, and neither card's note is lost. Pinned in Task 3, the test `two updates do not overlap`.
2. **A flagged card whose note is only spaces.** Expected: Update stays disabled, and no Claude call is made. Pinned in Task 2 (server refuses with `no_note`) and Task 3 (button disabled).
3. **Another card is flagged with a note while one card updates.** Expected: the other card keeps its flag and note, and the server does not rewrite it. Pinned in Task 2, `rewrite with key leaves other flagged cards untouched`.
4. **The last update is used.** Expected: every Update button is disabled, the counter reads `0 card updates left`, and the notes stay. Pinned in Task 3, `no updates left`.
5. **Looks right tapped twice with an unapplied note.** Expected: the first tap warns, and the second tap goes on to the plan page. Pinned in Task 3, `unapplied note warns once`.

---

### Task 1: Card-update cap 10 in SQL

**Files:**
- Create: `supabase/migrations/0012_card_updates.sql`
- Modify: `supabase/tests/0004_rewrite_rounds.test.sql` (the cap assertions)

**Interfaces:**
- Produces: `claim_rewrite_round(p_hash text) returns int`, now capped at 10. The signature and grants are unchanged. `create or replace` keeps the grants, but restate them as 0008 does.

- [ ] **Step 1:** Change the 0004 test. Claims 1 to 10 return 1…10, the 11th returns `null`, the counter stays at 10, a release gives back 9, and a claim then returns 10 again. Keep the `unknown draft` and `anon cannot claim` assertions. Update the `plan(n)` count to match.
- [ ] **Step 2:** Push the branch and check that CI's `db` job fails on the 4th claim. (No local Postgres is available in this session. CI is the test runner for SQL.)
- [ ] **Step 3:** Write 0012: `create or replace function public.claim_rewrite_round(p_hash text)` with `rewrite_rounds < 10`, the same body otherwise, and the revoke and grant restated.
- [ ] **Step 4:** Check that CI's `db` job passes.
- [ ] **Step 5:** Commit: `feat(db): card updates, cap 10 per draft`.

### Task 2: summarize rewrites one named card

**Files:**
- Modify: `supabase/functions/summarize/index.ts`
- Test: `supabase/functions/summarize/index.test.ts`

**Interfaces:**
- Consumes: Task 1's cap of 10.
- Produces: request body `{ resumeToken, mode: 'rewrite', key?: string, turnstile }`.
  - With `key`, only that card is sent to Claude and replaced.
  - Every other card, flagged or not, comes back exactly as stored.
  - The response shape is unchanged: `{ cards, roundsLeft, fallback }`.
  - New 400 errors:
    - `bad_key`: `key` is not a string, or names no stored card;
    - `no_flagged`: the card isn't flagged;
    - `no_note`: the note is blank after trimming.
  - Without `key`, the batch behaviour stays as it is.

- [ ] **Step 1: Write the failing tests.** Follow the file's existing fake-Claude style.
  - `rewrite with key: only that card changes; round 0 -> 1; roundsLeft 9`.
  - `rewrite with key leaves other flagged cards untouched`. Two cards are flagged with notes, and the call names one. The Claude payload holds exactly one card. The other card comes back with `flagged: true` and its note.
  - `rewrite with an unknown key is 400 bad_key and calls no Claude`. Do the same for `key: 5`.
  - `rewrite with key on an unflagged card is 400 no_flagged; blank note is 400 no_note`.
  - `11th update is 429 no_rounds`. The draft has `rewrite_rounds: 10`.
  - Change `4th rewrite is 429` to the new cap (`rewrite_rounds: 10`). Change `concurrent rewrites cannot exceed 3` to 10. Update every `roundsLeft` expectation that assumed 3.
- [ ] **Step 2:** Run `deno test --config supabase/functions/deno.json --allow-read=supabase/functions supabase/functions/summarize`. The new tests should fail.
- [ ] **Step 3: Implement.**
  - Set `MAX_ROUNDS = 10`.
  - In rewrite mode, validate `b.key` before the cap check and before claiming a round.
  - The Claude task line for one card: `'Rewrite the flagged card below so it follows the client note. Return exactly this key.'`
  - Use the same `want` and `repl` checks, with `want` holding the one key.
- [ ] **Step 4:** Run the same command. It should pass, along with the whole `supabase/functions` suite.
- [ ] **Step 5:** Commit: `feat(summarize): rewrite one card by key, cap 10`.

### Task 3: Summary screen, per-card update

**Files:**
- Modify: `apps/client/src/api.ts:250` (`summarize`)
- Modify: `apps/client/src/state.ts:17` (`MAX_ROUNDS = 10`)
- Modify: `apps/client/src/screens/Summary.tsx`
- Modify: the CSS file that holds `.nw-sumcard`. Find it with `grep -rn "nw-sumcard__note" apps/client/src`.
- Test: `apps/client/e2e/summary-pay.spec.ts`. Replace the three `Rewrite flagged` tests at lines 27–111.
- Modify: `apps/client/e2e/shots.spec.ts:72-83`, so the screenshot shows the Update button.

**Interfaces:**
- Consumes: Task 2's body and errors.
- Produces: `api.summarize(resumeToken: string, mode: 'initial' | 'rewrite', key?: string): Promise<SummaryResult>`. It sends `key` only when it is given.

Behaviour, from the spec:
- `updateCard(k: string)` replaces `rewrite()`:
  1. Save the cards (`syncDraft({ summary: true })`), then call `api.summarize(token, 'rewrite', k)`.
  2. Merge only card `k` from the reply.
  3. On success, mark it fresh: the mint glow plus `Updated ✓` for 2.5 s.
- Only one update runs at a time, and the `rewriting` and `skipped` refs keep their current meaning.
- Errors show inside that card, using `rewriteError`. The `no_rounds` copy becomes `You've used all 10 card updates. Your notes stay with your request, so we'll still see them.`
- Ticking a flagged card whose note has non-space text shows the drop prompt inside the card instead of ticking. **Drop it** clears the flag and the note, then ticks. **Keep editing** closes the prompt.
- **Looks right** with any flagged card that has a non-blank note: the first tap shows the unapplied line (`role="status"`) and stays on the screen. The next tap carries on as today.
- The bottom line reads `{n} card updates left · Save for later`, and the `Rewrite flagged` pill is removed.

- [ ] **Step 1: Write the failing Playwright tests.** Use the file's `atSummary` and `mock` helpers.
  - `Summary: Update this card rewrites only that card; "Updated ✓" shows; line reads "9 card updates left"`. The summarize call has `{ mode: 'rewrite', key: 'remembers' }`, and the last `draft-save` before it carries the flag and note, as in the old test.
  - `Summary: two updates do not overlap`. Hold the first reply open. The other card's Update button is disabled, and both notes stay.
  - `Summary: Update is disabled for a blank note`. Fill `'   '`.
  - `Summary: no updates left (429 no_rounds) disables every Update, says "used all 10 card updates", line reads "0 card updates left"`.
  - `Summary: ticking a flagged card with a note asks "Drop your note?"`. **Keep editing** keeps the note and flag. **Drop it** ticks and clears both.
  - `Summary: unapplied note warns once`. The first **Looks right** shows the line and stays on the summary. The second goes to the plan page.
  - Keep the fallback (editable) and offline tests from lines 112 onward, updated only for the copy.
- [ ] **Step 2:** Run `npm run e2e -w apps/client -- e2e/summary-pay.spec.ts`. The new tests should fail.
- [ ] **Step 3:** Implement in `api.ts`, `state.ts`, `Summary.tsx` and the CSS. The card's Update button is a `Pill` (`wide`, inside the card under the note) with the label `Update this card` and the `aria-label` `Update ${card.title}`.
- [ ] **Step 4:** Run `npm run typecheck && npm test --workspaces --if-present && npm run e2e -w apps/client`. Everything should pass.
- [ ] **Step 5:** Commit: `feat(summary): update each card at once; never drop a note silently`.

### Task 4: One line per plan on the plan page

**Files:**
- Modify: `apps/client/src/ui/PlanDial.tsx:6`. Add `PLAN_LINE: Record<PlanId, string>` beside `PLAN_NAME`.
- Modify: `apps/client/src/screens/Plan.tsx`. Show the line inside the readout (`aria-live` region), and the shared line under the breakdown.
- Test: `apps/client/e2e/summary-pay.spec.ts`, in the Plan tests at line 144 onward.

**Interfaces:**
- Produces: `export const PLAN_LINE: Record<PlanId, string>`, with the three exact lines from Global constraints.

- [ ] **Step 1:** Write the failing test `Plan: each plan explains itself in one line`. The default `two_weeks` shows `Up to 14 rounds of changes over 2 weeks.` Turning the dial to Starter shows `3 rounds of changes within 72 hours.`, and to 30 days shows `Changes any day for 30 days, up to 3 rounds a day.` The shared line is visible once. The line still shows while prices are loading.
- [ ] **Step 2:** Run `npm run e2e -w apps/client -- e2e/summary-pay.spec.ts -g "explains itself"`. It should fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the full client check from Task 3, Step 4. It should pass.
- [ ] **Step 5:** Commit: `feat(plan): one line per plan`.

### Task 5: Docs follow the owner's revision model

**Files:**
- Modify: `docs/spec/business-plan.html:87`. Change `Starter: 2 revision rounds` to `Starter: 3 rounds within 72 hours`. In the offer section, add one paragraph with the revision model from the spec, covering rounds, boundaries and early approval.
- Modify: `docs/spec/design-brief.html:160`. Change `Starter (2 revision rounds)` to `Starter (3 rounds of changes within 72 hours)`, and change the Revisions item at line 164 to the same model.
- Modify: `docs/decisions.md`. Add one entry: card updates are capped at 10 per draft, and the reason.
- Modify: `docs/handoff.md`. Add to Next plans: "Brainstorm with the owner what else each tier could include, without piling on options (owner request, 2026-12-07)". Add the revision model as Plan 2 input.

- [ ] **Step 1:** Make the edits.
- [ ] **Step 2:** Run `grep -rn "2 revision" docs/spec`. Expected: no matches.
- [ ] **Step 3:** Commit: `docs: 3-round Starter and the revision model; tier brainstorm reminder`.
