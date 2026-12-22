# Server kit and multi-pass full builds: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On a full version, the robot builds and tests sign-in and sync as a "server kit" that the client switches on in their own Supabase, and a full build gets up to 3 robot passes without the owner starting each one.

**Architecture:** A tested reference kit lives in the studio's `house/server-kit/` (read-only). The robot copies it into `apps/<slug>/` when the build plan's `Server:` line names it. The kit has one generic `records` table with row security, a phone-first sync layer, email-code sign-in and a Your account screen. The robot tests the SQL in PGlite inside its run, and the verify job runs the same tests on real Postgres. The main app writes the `Server:` line, tells the studio (`serverKit`), and starts the next head start pass from the robot's own report.

**Tech Stack:** Studio: Vite + React + TypeScript template, Vitest, Playwright, `@supabase/supabase-js` 2.121.0, `@electric-sql/pglite` 0.6.4 (dev), GitHub Actions. Main: Supabase (Postgres, Deno edge functions), pgTAP, the Floor (React).

**Spec:** `docs/superpowers/specs/2026-12-19-server-kit-design.md` (merged 2026-12-22; first kit is one person on several phones).

## Global Constraints

- No key, token or password in either repo, the robot's inputs, the logs or an app's code. The public (anon) key is typed in by the client on their phone only.
- The robot's sandbox is unchanged: no network, no Docker, no sudo, and writes only in `apps/<slug>/` plus `.studio/summary.txt`.
- Only full versions get the kit, and only when the build plan has the line `Server: kit (sign-in, sync)`. Every other app keeps `connect-src 'self'` and stays phone-only exactly as today.
- Kit apps' CSP: `connect-src 'self' https://*.supabase.co`. Nothing else is added.
- The phone is the first copy. A kit app works fully with no server, and never loses phone data because the server is down or missing.
- Sign-in uses Supabase email one-time codes (`signInWithOtp` with no redirect; `verifyOtp` type `email`). No passwords, no magic links.
- Sync rule: last write wins per record, by `updated_at`; deletes are soft (`deleted = true`).
- Full-version passes: at most 3 automatic head start passes per order (the owner's own head starts stay at 3 in all on top).
- Pass N+1 starts only when the robot's report has at least one unchecked item not marked `needs the owner`, and pass N checked more items than pass N-1.
- Copy: plain words, no "API", "backend" or "database" on client-facing screens. Say "your server" and "your account".

## Review Focus

1. **A $39 app gets the kit's CSP or packages in use.** check-dist must fail any app whose CSP names supabase.co unless the app has `server/migrations/`. Test in Task 3.
2. **Offline or never connected.** A kit app with no server address saves, edits and deletes normally, and the Your account screen says it works on this phone alone. Test in Task 1 (sync with no remote).
3. **The same record edited on two phones.** The later `updated_at` wins on both, and a delete on one phone removes it on the other after sync. Test in Task 1.
4. **Another person's rows.** With a second signed-in user, select, insert, update and delete of the first user's rows all fail. Tested in PGlite (Task 1) and real Postgres (Task 3).
5. **A runaway pass loop.** A pass that checks no new items, or a fourth automatic pass, must never start. Test in Task 6.

---

### Task 1: The reference server kit (studio repo)

**Files:**
- Create: `house/server-kit/README.md` (what it is, when to use it, what to copy where)
- Create: `house/server-kit/server/migrations/0001_records.sql`
- Create: `house/server-kit/server/auth-stub.sql` (test-only `auth` schema: `auth.uid()` from `request.jwt.claim.sub`, role `authenticated`)
- Create: `house/server-kit/server/tests/records.sql` (security checks as plain SQL that raise on failure)
- Create: `house/server-kit/src/sync/remote.ts`, `house/server-kit/src/sync/sync.ts`, `house/server-kit/src/sync/supabaseRemote.ts`, `house/server-kit/src/sync/config.ts`
- Create: `house/server-kit/src/screens/Account.tsx`
- Create: `house/server-kit/tests/server.test.ts`, `house/server-kit/tests/sync.test.ts`
- Create: `house/server-kit/server/SETUP.md`, `house/server-kit/server/AI-PROMPT.md`
- Create: `scripts/server-kit.test.mjs` (studio CI: copies the kit into a temp copy of `template/` and runs its tests)

**Interfaces:**
- Produces (SQL): table `public.records (user_id uuid not null default auth.uid(), store text not null, id text not null, data jsonb not null, updated_at timestamptz not null, deleted boolean not null default false, primary key (user_id, store, id))`, row security on, one policy `own` for `authenticated` with `user_id = auth.uid()` in both using and with check; grants select, insert, update, delete to `authenticated` only.
- Produces (TS):
  - `interface Remote { pull(since: string | null): Promise<RemoteRow[]>; push(rows: RemoteRow[]): Promise<void>; }`
  - `type RemoteRow = { store: string; id: string; data: unknown; updated_at: string; deleted: boolean }`
  - `syncOnce(remote: Remote | null, now: () => Date): Promise<{ pushed: number; pulled: number; at: string | null }>`: with `remote === null`, it returns `{ pushed: 0, pulled: 0, at: null }` and touches nothing.
  - `config.ts`: `getServer(): { url: string; anonKey: string } | null`, `setServer(v)`, `clearServer()` (localStorage key `studio-server`). The url must match `^https://[a-z0-9-]+\.supabase\.co$`.
  - `supabaseRemote(cfg): Remote & { sendCode(email: string): Promise<void>; verify(email: string, code: string): Promise<void>; signOut(): Promise<void>; user(): Promise<string | null> }`
  - `Account` screen, `data-screen="Account"`: Connect your server (address and public key), Send me a code, Enter the code, Sync now, Last synced, Sign out. With no server it says "This app works fully on this phone. Connect your own server to use it on more phones."
- Consumes: the template's `src/storage.ts` (`exportAll`, `putRecord`) for the phone copy. Sync keeps its own `updated_at` and `deleted` per record in the same `records` store, so the notes harness is untouched.

- [ ] **Step 1: Write the failing SQL security test** (`tests/server.test.ts`): load `auth-stub.sql`, then `migrations/*.sql`, into a new `PGlite()`. As user A (`set role authenticated; select set_config('request.jwt.claim.sub', A, false)`), insert a row. As user B, assert `select count(*)` is 0, an `insert` with `user_id = A` throws `row-level security`, and `update`/`delete` of A's row change 0 rows. Then run `server/tests/records.sql` and assert it does not throw.
- [ ] **Step 2: Write the failing sync tests** (`tests/sync.test.ts`, with fake-indexeddb and an in-memory `Remote`):
  - `syncOnce(null, now)` returns `{ pushed: 0, pulled: 0, at: null }`, and the phone data is unchanged.
  - A local edit at t2 beats a remote edit at t1 on both sides. A remote edit at t3 beats a local edit at t2.
  - A local delete reaches the remote as `deleted: true`, and the record is gone from the second phone after its sync.
  - A remote failure throws, and the phone data is unchanged.
- [ ] **Step 3: Run both and see them fail.** Run `node --test scripts/server-kit.test.mjs`. Expected: FAIL, files missing.
- [ ] **Step 4: Write the migration, the stub, the SQL checks, the sync layer, the Supabase remote and the Account screen** to the interfaces above. `supabaseRemote` uses `createClient(url, anonKey, { auth: { persistSession: true, storageKey: 'studio-auth' } })`, `from('records').select().gt('updated_at', since)` and `upsert(rows, { onConflict: 'user_id,store,id' })`.
- [ ] **Step 5: Write `SETUP.md` and `AI-PROMPT.md`.** SETUP.md has the four steps from the spec in plain words, where to find the project address and the public key, and that the secret key never goes in the app. AI-PROMPT.md gives the client's AI the same steps and the SQL file's name, and tells it never to ask for the secret key.
- [ ] **Step 6: Run the tests.** Run `node --test scripts/server-kit.test.mjs`. Expected: PASS, all security and sync cases.
- [ ] **Step 7: Commit.** "Server kit: the reference kit in house/".

### Task 2: Template packages and the robot's rules (studio repo)

**Files:**
- Modify: `template/package.json`, `template/package-lock.json` (add `"@supabase/supabase-js": "2.121.0"` to dependencies and `"@electric-sql/pglite": "0.6.4"` to devDependencies; exact versions)
- Modify: `scripts/inputs.mjs` (`meta.serverKit = true` when the answer has `serverKit: true` and `headStart: true`), `scripts/inputs.test.mjs`
- Modify: `.github/workflows/build.yml`, the "Fill in the prompt" step. When `meta.serverKit`, the full-version text adds: "The build plan's Server line names the server kit: copy house/server-kit/ as its README says and follow the Server kit rule in CLAUDE.md." Use no apostrophes inside the single-quoted `node -e` (actionlint).
- Modify: `CLAUDE.md` (new bullet under rule 3, and one exception line under "Phone-only")
- Modify: `house/README.md` (list server-kit)

**Interfaces:**
- Consumes: studio-order's `serverKit: true` (Task 5).
- Produces: `meta.json` `serverKit: true`. CLAUDE.md "Server kit" rule: copy `house/server-kit/server/` to `apps/<slug>/server/` and `src/sync/` and `src/screens/Account.tsx` into the app; wire every record type the plan names through sync; add the Account screen (not counted in the 5); set CSP `connect-src 'self' https://*.supabase.co`; keep `server/tests/` and `tests/server.test.ts` passing; mark each server item in `full-version.md` `[x]` when the kit covers it ("works once the client connects their server"). The Phone-only exception reads: "Except the server kit, on a full version whose build plan names it: the app may talk to the client's own Supabase address, typed in by the client, and to nothing else."

- [ ] **Step 1: Failing test.** In inputs.test.mjs: `serverKit: true` with `headStart: true` gives `meta.serverKit === true`. Without headStart, or with any non-true value, it gives undefined.
- [ ] **Step 2: Implement** inputs.mjs, the prompt line, CLAUDE.md and house/README.md.
- [ ] **Step 3: Install and check** the template: `npm install --prefix template` (lock updated), then `npm test` at the root. Expected: all pass. Template tests: 62 pass.
- [ ] **Step 4: Check the prompt script**: extract the run block to a file and run `bash -n` on it, then run it on a sample meta with `fullVersion` and `serverKit`. The prompt must contain "Server kit rule".
- [ ] **Step 5: Commit.** "Robot: the server kit rule, template packages".

### Task 3: Verify the kit for real, and keep the CSP honest (studio repo)

**Files:**
- Modify: `scripts/check-dist.mjs`, `scripts/check-dist.test.mjs` (CSP check)
- Create: `scripts/server-check.sh` (load `server/auth-stub.sql`, `server/migrations/*.sql` in order, then `server/tests/*.sql`, with `psql -v ON_ERROR_STOP=1`)
- Modify: `.github/workflows/build.yml`, the verify job: a `postgres:16` service container (no secrets, a random password from `openssl rand`), and a step "Check the server kit" that runs only when `apps/<slug>/server/migrations/` exists
- Modify: `.github/workflows/ops.yml` if its publish path runs check-dist (same flag)

**Interfaces:**
- `checkCsp(indexHtml: string, serverKit: boolean): string | null` returns the problem in words, or null. Allowed `connect-src` is exactly `'self'` when serverKit is false, and exactly `'self' https://*.supabase.co` when it is true. Every other directive must match the template's.
- check-dist gains `--server-kit` (set by verify when `server/migrations/` exists in the app).

- [ ] **Step 1: Failing tests** for `checkCsp`:
  - The template CSP with false gives null.
  - Kit CSP with true gives null.
  - Kit CSP with false gives "a phone-only app may not reach supabase.co".
  - `https://*.supabase.co https://evil.example` with true gives an error.
  - A missing CSP gives an error.
- [ ] **Step 2: Implement** `checkCsp` and wire it into check-dist.
- [ ] **Step 3: Write server-check.sh** and the verify step. Locally, run it against a throwaway `postgres:16` (docker) with the kit from Task 1 copied into a temp app. Expected: exit 0, and a planted bad policy (`using (true)`) gives exit non-zero.
- [ ] **Step 4: Root `npm test`** passes and actionlint is clean in CI.
- [ ] **Step 5: Commit.** "Verify: the server kit on real Postgres; check the CSP".

### Task 4: The report tells "needs the owner" apart, and the handover carries the kit (studio repo)

**Files:**
- Modify: `scripts/full-report.mjs`, `scripts/full-report.test.mjs`
- Modify: `CLAUDE.md` Full version rule: a left item that the robot can't build reads `- [ ] <item>: needs the owner: <why>`, and an item it ran out of time for reads `- [ ] <item>: not yet: <what is left>`
- Modify: `scripts/handover.mjs`, `scripts/handover-doc.md`, `scripts/handover.test.mjs`: when the latest version has `server/`, add `server/` to the zip plus one ready `server/kit.sql` (auth-free: migrations only, concatenated in order). Add a "Connect your server" section with SETUP.md's steps and the AI prompt.

**Interfaces:**
- `parseFullReport(text)` returns `{ built, left, note, more }`. `more` counts left items whose text, after the item name, starts with `not yet` (case-insensitive). Older reports without either marker count as `more: 0`.

- [ ] **Step 1: Failing tests.** "needs the owner" items are not counted in `more`, "not yet" items are, and the handover zip of a kit app holds `server/kit.sql` and its guide has "Connect your server".
- [ ] **Step 2: Implement.** In ship's "Report finished", `fullReport.more` rides along unchanged.
- [ ] **Step 3: Root `npm test`** passes.
- [ ] **Step 4: Commit.** "Report: needs the owner vs not yet; handover carries the kit".

### Task 5: The Server line and serverKit (main repo)

**Files:**
- Modify: `supabase/functions/_shared/briefDraft.ts` (prompt: after `Look:`, a line `Server: kit (sign-in, sync)` when the full version's items include sign-in, accounts, or the same data on several phones; else `Server: none`), `supabase/functions/_shared/briefDraft.test.ts`
- Modify: `supabase/functions/_shared/headStart.ts`: `export function serverKitOf(plan: string): boolean` (true when a line matches `/^Server:\s*kit\b/im`)
- Modify: `supabase/functions/studio-order/index.ts`: a head start answer adds `serverKit: true` when `serverKitOf(order.build_plan)`; `supabase/functions/studio-order/index.test.ts`
- Modify: `apps/floor/src/screens/QuoteFold.tsx` or the brief options text (only if the drafter's items show it): a full-version item covered by the kit reads "works once you connect your own server". Builder's call where this line shows; keep it in the client's brief.

- [ ] **Step 1: Failing tests:**
  - `serverKitOf` is true for "Server: kit (sign-in, sync)" and false for "Server: none" and for no line.
  - studio-order's head start answer has `serverKit: true` only then.
  - The draft prompt asks for the Server line.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run** `deno test -A supabase/functions/`. Expected: all pass.
- [ ] **Step 4: Commit.** "Server line in the build plan; studio-order sends serverKit".

### Task 6: Up to 3 automatic passes (main repo)

**Files:**
- Create: `supabase/migrations/0045_head_start_passes.sql`: `start_build` lets `auto` start a head start while fewer than 3 automatic head starts exist (was 1). The owner's own limit stays 3 owner head starts. Same function signature.
- Create: `supabase/tests/0045_head_start_passes.test.sql`
- Modify: `supabase/functions/studio-report/index.ts` (`readFullReport` accepts `more`, an integer 0 to 20; on `full_ready` the next-pass decision below), its tests
- Modify: `supabase/functions/_shared/db.ts` (`FullReport.more?: number`)
- Modify: `apps/floor/src/screens/Path2Panel.tsx` (head start line shows "pass n of 3"), its test

**Interfaces:**
- `nextPass(reports: (FullReport | null)[], autoCount: number): boolean`, in `_shared/headStart.ts`. `reports` holds this order's ok head starts, oldest first, and the last one is the pass that just finished. It returns true only when the last report's `more > 0`, `autoCount < 3`, and the last `built.length` is greater than the previous pass's (or there is no previous pass).
- On `full_ready`, when `nextPass` is true: `startAndDispatch(deps, orderId, 'build', 'auto', null)`, and the alert is `build_ready` "Full build pass n done: #number, the robot is doing more". Otherwise the alert is the existing head start ready alert.

- [ ] **Step 1: Failing tests:**
  - `nextPass` cases: more 0 gives false; a 4th pass gives false; no progress gives false; the first pass with more gives true.
  - studio-report starts pass 2 and not pass 4.
  - pgTAP: a 4th auto head start answers `limit`.
- [ ] **Step 2: Implement** the migration, `nextPass` and the studio-report branch.
- [ ] **Step 3: Run** `deno test -A supabase/functions/` and `supabase test db` (CI). Expected: all pass.
- [ ] **Step 4: Commit.** "Head start: up to 3 automatic passes from the robot's report".

### Task 7 (waits on the owner's answer): halfway check auto-send

The spec's open question: should the halfway check go to the client by itself 3 hours after the last pass if the owner hasn't answered? Build this task only if the owner says yes. If he does:
- the hourly job sends the pre-filled halfway check (owner-order's `halfway()` path) 3 hours after the last ok pass, with reminders at 1 hour and 30 minutes left (the same as briefs);
- the Floor shows "Goes to the client by itself at <time>" with **Send now** and **Hold**.

Tests: no send before 3 hours or while held; one send only; nothing sent if the client stopped.

### Task 8: Docs and trial

**Files:**
- Modify: `docs/setup-studio.md`: a "Server kit" section and Trial 8. Use a fresh test order whose full version has sign-in. Check that the robot's report marks sign-in and sync as built with the kit, and that the preview's Your account screen works with no server. Then connect a throwaway free Supabase project with SETUP.md and sign in on two browsers.
- Modify: `docs/decisions.md` (the kit, the CSP exception, the pass rule)
- Modify: `docs/handoff.md` (status)

- [ ] **Step 1: Write the docs.**
- [ ] **Step 2: Commit.** "Docs: server kit, Trial 8".

## Order and merge

Studio Tasks 1–4 go in one studio PR and main Tasks 5, 6 and 8 in one main PR. Merge the studio PR first. The main PR's `serverKit` and passes are harmless to an older studio, which ignores unknown fields.
