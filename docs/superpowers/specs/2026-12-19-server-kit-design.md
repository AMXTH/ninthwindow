# Server kit and multi-pass full builds: design

Date: 2026-12-19. Status: draft for the owner's review.

## Why

A full version (Path 2) usually asks for things a phone-only app can't do: sign-in, the same data on two phones, sharing
or recording with someone else, and notifications. Today the robot may not build any of them (CLAUDE.md: no servers,
accounts or sign-in), so they fall to the owner. The owner is often on the road. Each server feature costs him hours,
and a client can wait days. Order #1027 showed it: the robot's head start built 3 screens and left the rest.

The goal: the robot builds and tests the server part too, and the client switches it on in their own Supabase. The
owner reviews; he no longer builds the server part by hand. That keeps the hand-off promise: the client owns the app,
the data and the server, and can keep improving it with the notes tool and their own AI.

## Goals

- A full version with sign-in and sync is built by the robot, tested, and handed over ready to connect.
- The robot never holds a real key, never reaches a live server, and never makes a network call while it builds.
- The app keeps working phone-only until the client connects their server. Nothing breaks if they never do.
- Connecting takes about 10 minutes, with plain steps and a ready "Send to my AI" prompt.
- Bigger builds get more robot time (several passes) without the owner starting each one.

## Non-goals (this plan)

- Record together (live sessions between phones), notifications and payments. They come in a later kit step once
  sign-in and sync are proven (Realtime, Web Push with the client's own keys).
- One-tap connect (Supabase sign-in that creates the client's project for them). Later, once the kit has proven itself.
- Hosting the client's server ourselves. We never run or pay for client servers after handover.

## Anti-goals (would make this a failure even if it works)

- A key, token or password in the repo, the robot's inputs, the logs or the app's code.
- A $39 app that changes: the kit is for full versions only; a $39 app stays phone-only exactly as today.
- An app that stops working, or loses the phone's data, when the server is down or never set up.
- Setup steps a non-technical client can't follow without the owner.

## Approaches considered

1. **Server kit the robot writes and tests, the client switches on (chosen, owner 2026-12-19).** The robot writes the
   database part and the app's sync layer and tests them against a practice database inside the build. The client
   adds their Supabase address and public key at setup. The owner only reviews.
2. **One-tap connect.** Like 1, but our system creates and fills the client's Supabase project after they approve in
   Supabase. Smoothest for the client, but it needs Supabase's partner sign-in, project-creation calls and careful
   handling of their access. Planned after 1, on top of it.
3. **The owner keeps building server parts (today).** No new work, but every server feature waits for him and costs
   hours. This is what we are replacing.

## The design

### What the robot builds (full version, when the plan asks for sign-in or sync)

- `apps/<slug>/server/`: the Supabase part, as files the client's Supabase can load.
  - `migrations/*.sql`: the tables for the app's records, each with row security so a person only sees their own rows
    (and rows shared with them, when sharing is in the plan).
  - `tests/*.sql`: checks that the security rules hold (another person can't read or change your rows).
  - `README.md`: what the server part does, in plain words.
- In the app, `src/sync/`: one sync layer between `src/storage.ts` (the phone) and the server.
  - The phone stays the first copy. Changes are saved on the phone, then sent when the server is connected and
    reachable, and pulled back on open. When the same record was changed on both sides, the later change wins.
    (Builder's call: last-write-wins per record with an updated_at stamp; good enough for one person on two phones.)
  - Sign-in by an email code (Supabase Auth one-time code), so there is no password to forget and no link to open on
    another device.
  - A **Your account** screen (it doesn't count toward the 5 main screens): Connect your server (address and public
    key), Sign in, Sync now, last synced time, and Sign out. Before setup it says the app works fine on this phone alone.
- The robot also writes the setup part of the handover: `server/SETUP.md` (the steps below) and the "Send to my AI"
  prompt that walks the client's AI through the same steps.

### How the robot tests it without a real server

- Inside its run (no network, no Docker): the template ships **PGlite** (Postgres compiled to run inside Node, as a dev
  dependency), and a small stand-in for Supabase's `auth.uid()`. The robot's unit tests load `server/migrations/` into
  PGlite and run `server/tests/`, and test the sync layer against a fake server in memory.
- After the run, the **verify** job (no Claude, no secrets) starts a throwaway local Supabase (`supabase start`), loads
  the migrations and runs the same tests on the real thing. A failure there fails the build like any test.
  (Builder's call: if `supabase start` proves too slow or flaky on the runner, verify falls back to plain Postgres in a
  service container plus the auth stand-in.)

### What changes in the robot's rules (CLAUDE.md)

- The phone-only rule gains one exception, for full versions only: "When the build plan's `Server:` line names the kit,
  build it as the Server kit rule says." Everything else stays: no keys, no network calls while building, no other
  servers, no analytics.
- The app's Content-Security-Policy allows `connect-src 'self' https://*.supabase.co` in kit apps only, and nothing
  else. A $39 app keeps `connect-src 'self'`. (check-dist enforces both.)
- The template gains `@supabase/supabase-js` (used only by kit apps) and PGlite (dev only). The robot still adds no
  packages itself.

### What the client does at handover (about 10 minutes)

1. Make a free Supabase project (the guide links the sign-up and names the free plan).
2. Paste the kit's SQL into Supabase's SQL editor and run it (one file, made from `server/migrations/`).
3. Turn on email sign-in with codes (one switch in Supabase, shown with a picture).
4. In the app: Your account → Connect your server → paste the project address and the public key. Sign in with the code.

Or tap **Send to my AI** and let their own AI walk them through the same four steps. The guide says plainly that the
public key is safe to paste (the security rules protect the data), and that the secret key never goes in the app.

### More robot time for bigger builds (multi-pass)

- A full build may run up to 3 robot passes. After each pass the studio reads the robot's report (`full-version.md`,
  shipped 2026-12-19). If items the robot can build are still unchecked and the last pass made progress, the studio
  starts the next pass on its own. Items marked "needs the owner" never trigger a pass.
- The halfway check is still the owner's: it is pre-filled from the last pass's report, and he sends it from his
  phone. (Open question for the owner, below: an auto-send after 3 hours, like the $39 handover.)
- The quote's finish date counts the passes. Each pass costs about $1.50 to $3 on Sonnet; at most 3 a job.

### Quote and pricing

- The quote's Build line stays as it is. Work the kit covers comes out of the owner's hours, so quotes for server
  features drop. The brief's "do it yourself" box mentions that the client will need a free Supabase account.
- The brief marks which full-version items come from the kit ("works once you connect your server").

## Constraints

- The repo is public: no secrets in files, ever. The robot's inputs never carry keys.
- The robot's sandbox stays as it is: no network, no Docker, no sudo, writes only in `apps/<slug>/`.
- Only full versions (Path 2) get the kit. The build plan's `Server:` line decides (`Server: kit (sign-in, sync)` or
  `Server: none`). The brief drafter writes it, and the owner can change it.

## Left to the builder

- The exact sync table shape (one `records` table keyed by the app's store and id, or a table per record type).
- How the guide shows the Supabase steps (pictures or short clips) and how the single SQL file is made.
- The auth stand-in for PGlite, and the verify job's choice between `supabase start` and plain Postgres.

## Open questions for the owner

1. Halfway check auto-send: should it go to the client by itself 3 hours after the robot's last pass if you haven't
   answered (like the $39 handover), or always wait for you?
2. Should the first kit include sharing with one other person (a partner or bandmate), or only one person on several
   phones? Sharing adds a few days of work and more testing.
