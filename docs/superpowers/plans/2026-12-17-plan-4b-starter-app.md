# Plan 4b: Starter App, Sonnet Builds and the Keep-Building Handover — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every client app starts from a starter app that already carries the client's own notes harness (voice mind dump, Send to my AI) and the security basics; builds run on Sonnet with one Opus rescue; the handover zip tells the client (and their AI, or Claude Code) how to keep building.

**Architecture:** All work is in the studio repo (`AMXTH/ninthwindow-studio`). The harness is ordinary source in `template/src/notes/`, so it is part of the code the client owns and their AI can change; it hides itself while the studio's own notes panel (`nw-notes.js`) is on the page, so previews never show two. The wrapper gains fixed model modes and a sandboxed check, and the build step runs Sonnet, checks, and gives Opus one turn when the check fails. The handover adds a "Keep building with your own AI" section and, in the latest version folder, a `CLAUDE.md` plus a Claude Code `SessionStart` hook that reads `NOTES.md`.

**Tech Stack:** Vite + React + TypeScript (template), vitest, Playwright, Node 22 scripts with `node --test`, GitHub Actions, the pinned Claude Code CLI (2.1.337).

**Spec:** `docs/superpowers/specs/2026-12-15-pricing-two-paths-design.md` ("Path 1 handover", "Building it cheaper: the scaffold"), on main.

## Global Constraints

- Phone-only: no servers, accounts, analytics, third-party scripts or fonts; nothing the harness does leaves the phone except what the client shares on purpose (share sheet, clipboard, file download).
- Keep the template's CSP (`connect-src 'self'`) exactly; the harness needs no change to it.
- No new dependencies in `template/package.json` (the harness is React + plain DOM APIs).
- Touch targets ≥ 44 x 44 px; `prefers-reduced-motion` respected; 360 px wide first.
- The robot never removes or edits `src/notes/` (new CLAUDE.md rule); the verify job enforces it.
- Model IDs exactly `claude-sonnet-5-5` and `claude-opus-5-5`, chosen inside the root-owned wrapper by a fixed mode word, never passed through from a file or input.
- Client words never pass through us after handover: no network call from the harness.
- The Send to my AI prompt, `HANDOVER.md`'s new section and the mod's `CLAUDE.md` say the same thing in the same words.

## Calls made (Claude's, from the spec; the owner can change any)

1. **Harness lives in the template source**, not injected at handover. Why: the client's AI rebuilds from source, so an injected script would vanish on their first rebuild.
2. **Hidden while the studio panel is present**, so previews show only our panel; it appears on the client's own builds and on the hosted app once our panel is taken off at handover.
3. **Screen tag:** each screen's root element carries `data-screen="<name>"` (new robot rule); the harness reads the visible one, else the first `h1`, else the page title.
4. **Robot rule for the skin:** the robot sets the template's `--app-*` variables to the app's look; the harness never hard-codes a colour.
5. **"Your data" lives in the harness menu:** Export my data (one JSON file of everything `storage.ts` saved) and Delete my data (asks once). This covers the spec's export and delete-my-data controls without the robot building them per app.
6. **Models:** builds and rounds run on Sonnet; if the sandboxed check fails after Sonnet, Opus gets one run in the same folder. **Mockups stay on Opus** (the brief's pictures are the main selling point and a mockup costs well under $1). Sketches are gone from the client site, so they follow builds.
7. **The mod** is two files added only to the zip's latest version folder: `CLAUDE.md` (the keep-building instructions) and `.claude/settings.json` with a `SessionStart` hook that prints `NOTES.md` when it exists. They are never in the template, so the studio robot never reads them.
8. **Dependency audit** runs in the verify job (it has the network; the robot does not): `npm audit --omit=dev --audit-level=high` on the app. A high or critical finding fails the build.

## The Notes look (owner, 2026-12-17)

- **Same scaffold, the app's skin.** The harness's structure, buttons and behaviour are identical in every app; its colours, corners and font come from the app. The template defines five CSS variables on `:root` (`--app-bg`, `--app-surface`, `--app-text`, `--app-muted`, `--app-accent`) plus `--app-font` and `--app-radius`; the robot sets them to the app's look (new rule, the same five colours as the brief's `theme.json`), and the harness styles itself only from them. Contrast is checked at run time: when the accent is too close to the surface, the harness uses the text colour for its record button.
- **Recorder like Idea Deck, but a notes sheet, not a recorder.** No speaker grille, level meter or minute counter. One large round button in the middle: a filled **circle** (record) when idle; while the client is talking it morphs to a **square** (stop); when they pause it morphs to a **pause** sign, and back to the square when they talk again. The morph is a short shape tween (none under reduced motion). Words appear live in the text area above it.
- **Summary switch,** a small slide switch like Idea Deck's, beside the button. Off: the full words of the rant (editable). On: the summary of the rant (see the summary call below), with the words a tap away.
- **Our mint on the pillow (owner):** the Notes parts are built in the tactile-gadget-ui style (house/tactile-gadget-ui), tinted with the app's colours: the sheet is a lit device body with grain, the words sit in a recessed well, the record key is a satin rubber key in a dark ring that latches down and glows while recording, Summary is a slide switch in a recessed track, Save / Send to my AI / Save as file are rubber pads, a small LED lights while listening, and the Notes button is a rubber key in a little well. Approved mockup: `/mnt/project-files/plan-4b/notes-mockup-gadget.png`.
- **The summary is a tidy made on the phone, no AI (owner chose):** fillers and repeats taken out, one point per thought, headed by the screen and the count; the client's own AI makes the change list.
- The look is reviewed on screenshots in three sample skins (light, dark, colourful) before the task is done.

## Review Focus

1. Speech recognition missing (Firefox, some in-app browsers) or permission denied: the harness must fall back to typing with a plain message, never a dead button.
2. `navigator.share` missing or cancelled by the client: Send to my AI falls back to copying; a cancelled share is not an error.
3. Delete my data while a screen holds data in memory: after delete the app reloads, so nothing old reappears.
4. The Sonnet run times out or hits max turns (no summary): the check still runs and Opus still gets its turn, inside the job's time limit.
5. An app built before this plan (no `src/notes/`): verify's "notes untouched" check must skip it, and the handover must still work.

---

### Task 1: The notes harness in the template

**Files:**
- Create: `template/src/notes/store.ts`, `template/src/notes/speech.ts` (copied from `panel/src/speech.ts`), `template/src/notes/screen.ts`, `template/src/notes/prompt.ts`, `template/src/notes/Notes.tsx`, `template/src/notes/notes.css`, tests beside each (`*.test.ts(x)`)
- Modify: `template/src/main.tsx` (mount `<Notes />` beside `<App />`), `template/e2e/` (new `notes.spec.ts`)

**Interfaces:**
- Produces: `store.ts`: `type Note = { id: string; text: string; screen: string; at: string }`; `loadNotes(): Note[]`, `saveNotes(n: Note[])`, key `nw-keep-notes`.
- `screen.ts`: `currentScreen(doc = document): string`.
- `prompt.ts`: `notesPrompt(appName: string, notes: Note[]): string` and `notesMarkdown(appName, notes): string` (the `NOTES.md` text).
- `Notes.tsx`: `export function Notes()`; renders nothing when `document.querySelector('script[src*="nw-notes.js"]')` exists.

- [ ] **Step 1: Write the failing tests**
  - `store.test.ts`: saves and loads; a broken value loads as `[]`.
  - `screen.test.ts`: `data-screen` wins over `h1`; `h1` over `document.title`; `"App"` when all are empty.
  - `prompt.test.ts`: the prompt names the app, says the code and `HANDOVER.md` are in the zip, contains the line `Turn these notes into an itemized change list, then make the changes.`, and lists each note as `- [Screen] text`; `notesMarkdown` starts `# Notes for <app>`.
  - `Notes.test.tsx`: the button is ≥ 44 px, opens the sheet; typing a note and Save adds it with the current screen; delete removes it; with the studio panel script on the page nothing renders; without `SpeechRecognition` the mic button reads "Typing only on this browser"; Send to my AI calls `navigator.share({ title, text })` when present, else `navigator.clipboard.writeText`; a share rejected with `AbortError` shows no error; "Save as NOTES.md" makes a download named `NOTES.md`.
- [ ] **Step 2: Run them to see them fail:** `npm test --prefix template` → failures on missing modules.
- [ ] **Step 3: Implement.** A small round "Notes" button fixed bottom-left above the safe area; the sheet holds the text area, the big record button (circle → square while talking → pause on silence) with the summary switch beside it, Save, the list (newest first, each with its screen), **Send to my AI**, **Save as NOTES.md**, and a "Your data" row (Task 2). Styled only from the `--app-*` variables (see "The Notes look"). No animation under `prefers-reduced-motion`. Styles scoped under `.nw-keep` so the app's own look is untouched. Add tests: the button's shape follows idle / talking / paused; the switch shows the summary and back; the sheet's colours change when `--app-accent` changes.
- [ ] **Step 4: Run** `npm test --prefix template` and `npm run --prefix template e2e` → pass (e2e: open, type a note, see it listed, reload, still there).
- [ ] **Step 5: Commit** `Template: the client's own notes harness (voice, Send to my AI, NOTES.md)`.

### Task 2: Your data: export and delete (security basics)

**Files:**
- Modify: `template/src/storage.ts`, `template/src/storage.test.ts`, `template/src/notes/Notes.tsx`
- Create: `template/e2e/data.spec.ts`

**Interfaces:**
- Consumes: Task 1's `Notes`.
- Produces: `exportAll(): Promise<{ settings: Record<string, unknown>; records: Record<string, unknown> }>` and `deleteAll(): Promise<void>` (clears localStorage and deletes the `studio-app` IndexedDB) in `storage.ts`.

- [ ] **Step 1: Tests:** `exportAll` returns what `saveSetting`/`saveRecord` stored (fake-indexeddb is not a dependency: test IndexedDB through Playwright in `data.spec.ts`; unit-test the localStorage half); `deleteAll` leaves nothing in either. In the sheet, Export downloads `my-data.json`; Delete asks "Delete everything this app saved on this phone? This can't be undone." and on yes clears and reloads.
- [ ] **Step 2: Run, see fail. Step 3: Implement. Step 4: Run** `npm test --prefix template` and the e2e → pass.
- [ ] **Step 5: Commit** `Template: export and delete my data`.

### Task 3: Robot rules for the starter app

**Files:**
- Modify: `CLAUDE.md` (studio robot rules), `template/src/App.tsx` (its `<main>` gets `data-screen="Home"`), `scripts/check-paths.mjs` + test (or a new `scripts/check-notes.mjs` + test), `.github/workflows/build.yml` (verify job runs it)

**Interfaces:**
- Produces: `checkNotes(appDir: string, templateDir: string): { ok: true } | { ok: false; reason: string }`: when `appDir/src/notes/` exists, every file in it matches the template's byte for byte and `src/main.tsx` still renders `<Notes />`; an app without `src/notes/` passes (built before this plan).

- [ ] **Step 1: Tests** for `checkNotes`: unchanged passes; an edited `Notes.tsx` fails with `src/notes/Notes.tsx changed`; a missing file fails; a `main.tsx` without `<Notes` fails; no `src/notes/` passes.
- [ ] **Step 2: Run, fail. Step 3: Implement** and add the verify step `node scripts/check-notes.mjs "$RUNNER_TEMP/app/apps/$SLUG" template`.
- [ ] **Step 4: CLAUDE.md:** rule 5 becomes: "Never add a Dev tools panel or our notes panel. The template's own notes harness (`src/notes/` and the `<Notes />` in `src/main.tsx`) is the client's and stays exactly as it is: never edit, move or remove it. Give each screen's root element `data-screen="<the screen's name from the build plan>"`."" Set the `--app-*` variables in `src/styles.css` to the app's look (on a mockup, the same colours as `mockup/theme.json`)." The sketch and mockup bullets say the harness stays but needs no tests from you.
- [ ] **Step 5: Run** `npm test` (root) → pass. **Commit** `Robot rules: keep the client's notes harness; screens carry data-screen`.

### Task 4: Sonnet builds with one Opus rescue

**Files:**
- Modify: `scripts/claude-wrapper.sh`, `scripts/claude-wrapper.test.mjs`, `scripts/claude-sandbox.sh` (if it lists modes), `scripts/claude-selftest.sh` (if needed), `.github/workflows/build.yml` (build step and job timeout)

**Interfaces:**
- Produces: wrapper modes `run-sonnet`, `run-opus` (each the old `run` plus `--model claude-sonnet-5-5` / `--model claude-opus-5-5`), and `--check-app <slug>` (as claudebot, in `/srv/nw/ws`, runs `npm run --prefix apps/<slug> test`, `e2e`, `build`; `<slug>` must match `^nw-[a-z]{10}$`; exits 0 only if all pass; writes nothing outside the app). Plain `run` is removed.

- [ ] **Step 1: Tests** (`claude-wrapper.test.mjs`, which reads the script as text today): both run modes carry the exact model flag and the same tools, turn limit and disallowed tools as before; `--check-app` refuses a bad slug and an extra argument; unknown modes exit 2.
- [ ] **Step 2: Run, fail. Step 3: Implement** the wrapper modes, then the build step:
  - mockup: `run-opus` once (as today, now pinned).
  - build and round: `run-sonnet`; then `nw-claude --check-app "$SLUG"`; if it fails, append `.studio/rescue.md` (fixed text: "A first run left the checks failing. Make test, e2e and build pass without undoing the work.") to the prompt and run `run-opus` once. The step fails only if the Opus run fails too; the verify job still checks everything.
  - Log one line per run: model, subtype, turns, cost (from `claude-result.mjs`, as today), and `rescue: yes|no`.
  - Step timeout 55 → 80, job timeout 75 → 100.
- [ ] **Step 4: Run** `npm test` and `actionlint` → pass.
- [ ] **Step 5: Commit** `Builds run on Sonnet; Opus rescues once; mockups pinned to Opus`.

### Task 5: The keep-building handover and the Claude Code mod

**Files:**
- Modify: `scripts/handover-doc.md`, `scripts/handover.mjs`, `scripts/handover.test.mjs`
- Create: `scripts/handover/CLAUDE.md`, `scripts/handover/settings.json`

**Interfaces:**
- Consumes: Task 1's prompt wording (copy it; a test checks the three texts share the key sentence).
- Produces: the zip's latest version folder gains `CLAUDE.md` and `.claude/settings.json`; `HANDOVER.md` and `Start here.html` gain "Keep building with your own AI".

- [ ] **Step 1: Tests:** the zip's `v<latest>/CLAUDE.md` and `v<latest>/.claude/settings.json` exist and only there; `settings.json` parses and holds exactly one `SessionStart` hook whose command is `cat NOTES.md 2>/dev/null || true`; `HANDOVER.md` has the section with steps: tap Notes, talk, tap Send to my AI, paste into your AI with this folder; for Claude Code: Save as NOTES.md, put it in this folder, open Claude Code here; the old line about the notes panel being "only for our rounds" is gone; the key sentence matches `prompt.ts`.
- [ ] **Step 2: Run, fail. Step 3: Implement. Step 4: Run** `npm test` → pass.
- [ ] **Step 5: Commit** `Handover: keep building with your own AI, plus a Claude Code mod`.

### Task 6: Dependency audit in verify, docs, and a trial

**Files:**
- Modify: `.github/workflows/build.yml` (verify), `README.md`; main repo `docs/setup-studio.md` ("Plan 4b" section with Trial 7), `docs/decisions.md`

- [ ] **Step 1:** Verify job: `npm audit --omit=dev --audit-level=high --prefix "$RUNNER_TEMP/app/apps/$SLUG"`; also in the studio CI for `template/`.
- [ ] **Step 2:** `actionlint` and `npm test` pass; CI green.
- [ ] **Step 3:** Trial 7 checklist: a test order from Settings → Test ideas; the preview shows only our panel; after handover the hosted app shows the Notes button; talk a note, Send to my AI (iPhone share sheet), Save as NOTES.md; unzip, open Claude Code in `v<latest>/`, see the notes loaded; Export and Delete my data; the build log shows `sonnet` and its cost.
- [ ] **Step 4: Commit** (studio and main), open both PRs.

## Out of scope

The kit of ready-made parts (approach B, grows later), main-repo changes to the Path 1 check and handover emails (done in Plan 4a), and teaching the robot backend builds.
