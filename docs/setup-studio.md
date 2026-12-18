# Setting up the studio (the build robot)

This guide sets up the robot that builds a client's app when you tap **Build** in the Floor. The robot lives in a
private GitHub repo, **AMXTH/ninthwindow-studio**. It runs Claude on GitHub's computers, tests the app, puts a preview
on the web and tells the Floor when it is ready. You check the preview on your phone, then tap **Send back** (and
build again) or move on.

**Do the other two guides first.** [setup.md](setup.md) (the client site) and [setup-business-app.md](setup-business-app.md)
(the Floor and phone alerts). This guide assumes both are done and the Floor works on your phone.

The same rules apply, plus one more:

- Secret keys go **only** into a GitHub or Supabase **settings page** (where each step says), never into a chat, an
  email, a note in this repo or a text message. Claude never needs you to paste a key into the chat.
- This repo is public, so no key is ever written in a file here.
- **Keep client contact details out of the brief and the build plan** (names, emails, phone numbers). The robot never
  needs them, and what you paste into the build plan is read by Claude and kept in the private studio repo.

Eight small jobs, about an hour and a half in all. Most are done on a phone. Step 2 may need a computer for one command
(see option A). Do them in order.

| Step | What | Needed? |
|---|---|---|
| 1 | The studio repo: add a README, then merge the first pull request | Yes |
| 2 | Claude access for the robot | Yes |
| 3 | Cloudflare: where previews are published | Yes |
| 4 | `STUDIO_KEY`: the password between the robot and the Floor's server | Yes |
| 5 | A GitHub token so the Floor can start the robot | Yes |
| 6 | Deploy the new server functions and database change | Yes |
| 7 | Dry run: prove the wiring before spending anything | Once |
| 8 | The trial: one test order, start to finish | Once |

Wherever this guide says `<ref>`, use your Supabase project's reference id (main guide, step 3).

**Key dates.** Some of the keys below expire. For each one that does, add a key date on the Floor as you make it, so the
Floor reminds you 5 days ahead: Floor → gear (**Settings**) → **Key dates** → **Add a key date**. Give it a **Name**,
the **Expires on** date, and a **Doc link** (where to remake it). The three this guide may need:

| Name | When | Doc link |
|---|---|---|
| `Studio Claude token` | Step 2, option A only | `setup-studio.md §2` |
| `Studio Cloudflare token` | Step 3, only if you gave the token an expiry | `setup-studio.md §3` |
| `Studio GitHub token` | Step 5 | `setup-studio.md §5` |

When one is due, make a new token the same way, replace the secret, then tap **Done** on the Floor and give the new
date.

An uploaded PDF brief goes to the robot as it is, so keep the order number and the client's names and contact details
out of it.

---

## 1. The studio repo, and its first pull request

The repo exists but is empty, and GitHub will not let Claude start it. It needs a first file from you.

1. On your phone, open `https://github.com/AMXTH/ninthwindow-studio` (sign in if asked).
2. Tap **Add a README**, then **Commit changes...** and **Commit changes** again (keep the default message and
   **Commit directly to the main branch**).
3. Tell Claude you did it. Claude pushes the robot's files to a branch and opens a pull request in the studio repo.
4. Open that pull request. Wait until its checks show a green tick, then tap **Merge pull request** and **Confirm
   merge**. (Claude tells you when it is ready, as with this repo's pull requests.)

Check it worked: `https://github.com/AMXTH/ninthwindow-studio` now shows folders (`scripts`, `template`, `.github`) and
the file `CLAUDE.md`.

Two settings in the studio repo, once. Without the first one, the robot cannot save a finished app:

1. Studio repo → **Settings → Actions → General**. Scroll to **Workflow permissions**, choose **Read and write
   permissions**, and tap **Save**. (The robot's last job saves each built app onto the `main` branch.)
2. Studio repo → **Settings → Branches**. If a rule is listed for `main`, delete it or make sure it does not block
   GitHub Actions from pushing. (A fresh repo has none; leave it that way.)

## 2. Claude access for the robot

The robot needs permission to use Claude. Pick **one** of these two. Save only one: if both secrets exist, delete one.

**A. Your Claude subscription token (`CLAUDE_CODE_OAUTH_TOKEN`).** It is paid for by your Claude plan, but it needs one
command on a computer with Claude Code installed, it **expires** and must be remade, and the plan's usage limits are
shared with your own use of Claude.

- **First check Anthropic's current terms** (anthropic.com → Legal) on using a subscription for unattended business
  automation. If it is not clearly allowed, use option B.
- On the computer: `claude setup-token`. Sign in when the browser opens. It prints a long token: copy it into your
  private note.
- Add a key date for it (see **Key dates** above), with the expiry the token has.
- Save it as an Actions secret named `CLAUDE_CODE_OAUTH_TOKEN` (below).

**B. An Anthropic Console API key (`ANTHROPIC_API_KEY`).** Pay per use, no expiry unless you set one, nothing to run on
a computer. Easiest from a phone.

- Open `https://console.anthropic.com` → **API keys** → **Create key**. Name: `ninthwindow-studio`. Copy it into
  your private note. (Use a different key from the site's summary key in setup.md step 7, so either can be switched off
  alone.)
- Save it as an Actions secret named `ANTHROPIC_API_KEY` (below).
- A build can use a lot of tokens. Set a spend limit under **Settings → Limits** in the Console.

**Save the one you chose.** Studio repo → **Settings → Secrets and variables → Actions → Secrets tab → New repository
secret**. Name exactly as above, paste the value, **Add secret**.

Check it worked: the secret is listed (GitHub never shows the value again).

## 3. Cloudflare: where previews are published

Each built app is published as a preview web page by Cloudflare Pages (free). The robot needs a key that can do only
that.

1. Make a free account at `https://dash.cloudflare.com` if you have none. Confirm your email.
2. Find your **Account ID**: **Workers & Pages** (left menu). It is shown on the right side of that page, with a copy
   button. Copy it into your private note.
3. **My Profile** (picture, top right) → **API Tokens** → **Create Token** → **Create Custom Token**:
   - Token name: `ninthwindow-studio`
   - Permissions: **Account** → **Cloudflare Pages** → **Edit**. Nothing else.
   - Account Resources: **Include** → your account.
   - **Continue to summary** → **Create Token**. Copy the token into your note (it is shown once).
4. **Check the free plan's limits** before the first real order, on Cloudflare's own Pages limits page (search
   "Cloudflare Pages limits"). Look at: how many Pages projects one account can have (each client's app is its own
   project), the file-count and file-size limits for direct uploads, and the monthly limits. If the project count is
   low, tell Claude: it matters once you have many clients.
5. Save two Actions secrets in the studio repo (same page as step 2): `CLOUDFLARE_API_TOKEN` (the token) and
   `CLOUDFLARE_ACCOUNT_ID` (the account id).

If you gave the token an expiry, add a key date for it (see **Key dates** above).

## 4. `STUDIO_KEY`: the password between the robot and the server

The robot asks the Floor's server for an order's brief and reports back when done. `STUDIO_KEY` is the shared password
for that. **The same value** goes in two places.

1. Make it in the browser, as you did the cron secret (setup-business-app.md step 2): Supabase **SQL Editor**, run
   `select encode(extensions.gen_random_bytes(36), 'hex');`. It gives a 72-character value (letters and numbers only).
   Copy it into your private note. Delete that query from the SQL Editor's list afterwards.
2. **Supabase** → **Edge Functions → Secrets → Add new secret**: name `STUDIO_KEY`, the value. (At least 32
   characters are required.)
3. **Studio repo** → **Settings → Secrets and variables → Actions → Secrets tab → New repository secret**: name
   `STUDIO_KEY`, the **same** value.
4. Still in the studio repo, open the **Variables** tab → **New repository variable**: name `FUNCTIONS_URL`, value
   `https://<ref>.supabase.co/functions/v1` (with your `<ref>`; no slash at the end). A variable is not secret.

Check it worked: both secrets and the variable are listed. If the robot later says the key was refused (401), the two
`STUDIO_KEY` values differ: set both again.

## 5. A GitHub token so the Floor can start the robot

When you tap **Build**, the server asks GitHub to run the robot. It needs its own token, limited to that.

1. GitHub → your picture → **Settings → Developer settings → Fine-grained tokens → Generate new token**.
2. Name `ninthwindow-studio-dispatch`. Expiration: **90 days**. Resource owner: AMXTH.
3. **Repository access: Only select repositories** → `AMXTH/ninthwindow-studio`. Nothing else.
4. **Repository permissions → Actions: Read and write** (it must be able to start and stop runs). Leave every other
   permission at "No access". (**Metadata: Read-only** appears by itself; that is fine.) **Generate token**, copy it
   into your private note.
5. Save two **Supabase** function secrets (**Edge Functions → Secrets → Add new secret**):
   - `STUDIO_GITHUB_TOKEN`: the token;
   - `STUDIO_REPO`: `AMXTH/ninthwindow-studio` (not secret, but it lives there).
6. **Add a key date** for the GitHub token (see **Key dates** above).

## 6. Deploy the new server functions and database change

This is how the Floor's Build panel and the studio's functions reach the server. It is the same as setup.md step 9.

1. After the pull request for this work (the one Claude opened in this repo) is merged, GitHub → **Actions → Deploy
   Supabase**. It runs by itself on a merge; if it did not, tap **Run workflow**. Wait for the green tick. It adds the
   database change (builds) and the functions `owner-build`, `studio-order` and `studio-report`.
2. **Actions → Deploy client** the same way (the Floor's new Build panel).
3. Reload the Floor on your phone. An approved order now shows a **Build** box.

Check it worked: open an approved order (or place a test one, step 8). The **Build** box shows **Build plan** and **Save
plan**.

## 7. Dry run: prove the wiring before the trial

This costs nothing and starts no Claude. It checks that the studio's secrets and `FUNCTIONS_URL` are right.

1. Studio repo → **Actions** tab → **build** (left list) → **Run workflow**.
2. In **build_id** type `999999` (no such build exists) → **Run workflow**.
3. Wait a minute and open the run.

**Expected:** the run **fails**, on purpose. In the first job (`fetch`), its first step "Report started" gets a **409**
(there is no such build running), so `fetch` fails; then the last job (`report-failure`) **runs** and gets a **404**
(no such build). Those two together mean the robot reached your server, the keys match and `FUNCTIONS_URL` is right.

- A **401** in either job: the two `STUDIO_KEY` values differ (step 4). Set both again.
- A connection error or "could not resolve": `FUNCTIONS_URL` is wrong (step 4: no slash at the end, and your `<ref>`
  right).

Fix it and run again.

## 8. The trial: one test order, start to finish

Stripe is still in test mode, so this costs only the robot's Claude and Cloudflare use. Do it on your phone.

1. **Place an order** on `https://ninthwindow.app/` with a Stripe test card (setup.md step 10). Use your own email.
2. In the Floor, send its brief and approve it as the client (setup.md step 10). The order is now **Approved**.
3. Open the order. In **Build plan**, paste this small sample, tap **Save plan**:

       App: a one-screen "Water tracker".
       Screen 1 (Home): a big button "Add a glass"; today's count in large type; a "Reset today" button.
       Saved on the phone only. Blue and white. Works offline.

4. Tap **Build**. The box says **Building**. (Otherwise it starts by itself after 6 hours. The phone then gets the tugboat
   sound at normal priority, titled "Auto-build started: #n plan".) Never use **Re-run** in the Actions tab; tap **Build again** on the Floor.
5. **Wait.** A first build usually takes 10 to 30 minutes. Expect it within the hour: Pushover rings **Build ready**
   (the bugle). Tap the alert to open the order.
6. Tap **Open preview**. The app opens at its own web address. Check it on the phone: the button counts. (If the sample
   plan made an installable app, it should also work in airplane mode after the first load; skip this check if not.)
7. Tap **Send back**, write `Make the count bigger`, tap **Build again**. A second build runs and a second **Preview
   ready** arrives. Open the preview again.

**If it fails:** the Floor shows "Last build failed" with a short reason, and Pushover plays the falling sound. Tell
Claude the reason. The run's logs are in the studio repo → **Actions** tab. They show build numbers and tags only,
never client details.

When the trial works, the build robot is ready. The test order can stay until you go live; then it is cleared with
the others (setup.md §11, step 4, "Clear the test orders").

---

## Plan 3a-2: the order path

Plan 3a-2 adds rounds of changes, the handover and Cancel and refund. Two things are new for you to check. Do them
after both pull requests are merged and deployed (the studio pull request merges first).

### Check that the Cloudflare token can delete Pages projects

Delete test order, Cancel and refund and the end of hosting all remove a client's preview from Cloudflare. The
token from step 3 needs permission to do that.

1. On your phone, open `https://dash.cloudflare.com` and sign in. Tap the picture (top right), then **My Profile**,
   then **API Tokens**.
2. Find `ninthwindow-studio` and tap **Edit** (or the three dots, then **Edit**).
3. Under **Permissions**, look for one line: **Account**, **Cloudflare Pages**, **Edit**. That permission covers
   deleting a project.
4. If the line is there, you are done. If it is not, add it: tap **Add more**, choose **Account**, then **Cloudflare
   Pages**, then **Edit**. Tap **Continue to summary**, then **Save**. The token value stays the same, so nothing
   else changes.

Check it worked: the token shows **Cloudflare Pages: Edit**. The real proof is Trial 2, step 17: the test order's
preview address stops working after Delete test order.

### The studio build now blocks outbound network

The robot's build job used to be able to reach any website. Now it uses a guard (harden-runner) that allows only a
short list of hosts: Claude, the package registry, GitHub and the few others a build needs. This stops a hostile brief
from sending anything out.

The list could only be tested for real by a real build. So the first real build (your Trial 2) is the check.

- If the build works, nothing to do.
- If the build fails and the run's log says a host was blocked, **tell Claude the host name**. Claude adds it to the
  list. Do not add anything yourself.

**Update (Plan 3a-3):** it turned out this guard only *watched* and never blocked, because the studio repo is private
and has no paid StepSecurity plan. Since Plan 3a-3 the robot blocks the network itself (see "Plan 3a-3" below).

---

## Trial 2: the whole order path on your phone

Stripe is in test mode, so this costs only the robot's use of Claude and Cloudflare. You need two phones or one phone
and a laptop: your own phone (as the owner) and the same phone, or another, as the client. Android Chrome is the one
that must be tested for the talk-through. Use your own email as the client's email. Keep the Floor and the client's
order page in separate tabs or apps.

**Part A: a full order, start to finish (test order 1)**

1. **Order.** On `https://ninthwindow.app/` place an order with a Stripe test card (setup.md step 10), on the
   2 weeks plan. You should see the Thank you page and get the order email.
2. **Brief.** In the Floor, open the order and tap **Send brief**. The order moves to **Brief**. As the client, open
   the order page from the email and approve the brief. The Floor now shows **Approved**.
3. **Build.** In **Build plan**, paste the small sample plan from step 8 above and tap **Save plan**, then **Build**.
   The box says **Building**. Wait for the **Build ready** alert (10 to 30 minutes). This is the first real build
   with the new network guard. If it fails with a blocked host, tell Claude the host name (see above). Keep the
   harden-runner report from this run (Actions, the run, then the **Harden Runner** insights). Claude uses it to
   tighten the list later (superseded by Plan 3a-3: the robot's own firewall).
4. **Check the preview.** Tap **Open preview** and try the app. The order is now at **Testing**.
5. **Deliver.** Back on the order, tap **Deliver**. The deliver job runs for a minute or two. Then the Floor shows
   **Delivered** in teal, and the client gets the "Your app is ready" email with a link to their order page.
6. **Install.** As the client, open the order page. You should see **Your app is ready** and an **Install** button.
   Tap it, open the app on the phone and add it to the Home Screen. Check it opens by itself and works with the
   phone in airplane mode.
7. **Connect.** On the order page, tap **Connect my app**. You should see a code of six characters. Open the
   installed app and tap the **Notes** tab. The first time it opens, three tutorial cards show (**Talk it through**,
   **Check the list**, **Send when ready**). Tap **Next** through them, then enter the code and tap **Connect**. The
   panel shows **Rounds left: 14 of 14** and the date the plan ends.
8. **Talk it through.** On Android Chrome, in the Notes panel, tap **Talk** and say three changes in your own words,
   in one breath, for example: "make the button bigger and the count blue, and add a second screen for history".
   Tap **Stop**. Your words become lines in the list.
9. **Check the split and flags.** Tap **Check & send**. You should see your words split into separate lines, one
   change each, with a note such as "This had 3 changes, so it counts as 3." Look for a line marked "May be outside a
   revision" (say something large, like "add a login with accounts", to see one). Fix a line, remove one, add one.
   Tap **Photo** on one line and add a picture from your phone (this tests the photo path, so use a real one). You
   should see "Photo added".
10. **Send.** Tap **Send**. You should see "Sent. Round 1 is on its way." and the panel show **Rounds left: 13 of 14**.
    On the Floor, the owner's phone rings **Round received** and the order shows a round, with your photo on its
    line.
11. **Rule on flags, then build the round.** On the Floor, open the round. For any flagged line, tap **Let through**
    or **Strike** (Strike needs a reason, which the client sees). Tap **Build the changes**. When the **Build ready**
    alert comes, tap **Open preview** and check the changes. To test Send back, tap **Send back**, type one more
    change, and tap **Build again**. Wait for **Build ready** again.
12. **Deliver the round.** Tap **Deliver the changes**. The client gets the "Your changes are in your app" email.
    Open the installed app; it should show the changes after it updates (close and open it once).
13. **I'm happy.** As the client, on the order page, tap **I'm happy: finish my app** and confirm. You should see
    "We're finishing your app." The Floor shows the order closing.
14. **Handover ready.** Wait for the **Handover ready** alert. The Floor shows **Send to client** with the handover
    details. (If you wait, it sends by itself after 6 hours, with a reminder an hour before.) Tap **Send to client**.
    The order moves to **Complete**. The client gets the "Your app is finished" email.
15. **Download.** As the client, open the order page and tap **Download your app**. You should get a zip file with
    `HANDOVER.md` inside. Open `HANDOVER.md` and check it reads clearly.

**Part B: Cancel and refund (test order 2)**

16. Place a second test order, send the brief and approve it (steps 1 and 2). At **Approved**, open the order in the
    Floor and tap **Cancel and refund**. It asks you to type the order number. Type it and confirm. You should see
    the order become **Declined** and the client get a refund email. In the Stripe dashboard (test mode) the
    payment shows as refunded.

**Part C: Delete test order (test order 1, then test order 3)**

17. Go back to test order 1 (it is complete and has a Cloudflare Pages project, so it tests the clean-up). First
    note its preview address, `https://<slug>.pages.dev` (the app address in the Floor's order). On the Floor, open
    the order and tap **Delete test order** (it appears only on test orders). Confirm. The order disappears from the
    Floor. A minute or two later, check that the preview address no longer opens, and in the Cloudflare dashboard
    (Workers & Pages) that the project is gone. In the Floor's alerts there should be no **Clean-up failed**. If
    there is one, the token is missing the delete permission (see the Cloudflare section above). Tell Claude.
18. Place a third test order and leave it **New**. Delete it the same way. It has no preview, so it only checks that
    the order itself goes away.

**If anything fails:** the Floor shows what failed. Tell Claude what you saw and on which step number. Claude fixes it
on a new branch and asks you to merge it.

---

## Plan 3a-3: drafted briefs, the Clickable preview and a locked-down robot

Plan 3a-3 adds three things: Claude drafts each paid order's brief and build plan for you to check and send; clients
can add a **Clickable preview** ($20) that the robot makes before they approve; and the robot's build is locked so
Claude can reach only Anthropic's servers while it works on a client's app.

### Deploy, in this order

1. **Merge the studio pull request first** (`AMXTH/ninthwindow-studio`), once its checks are green.
2. **Then merge the main pull request** (`AMXTH/ninthwindow`), once its checks are green.
3. **Wait for Deploy Supabase to finish.** It starts by itself: main repo → **Actions** → **Deploy Supabase**. Wait
   for its green tick (a few minutes). **Deploy client** runs by itself too.
4. Only then start any real build or test order.

Between steps 1 and 3, a build fails safely: the robot refuses to build without the house style, and the Floor shows
"the robot couldn't get the order". Nothing is lost; tap **Build again** once Deploy Supabase is green.

### New secrets and settings

**None.** The drafts use the Supabase secrets you already have: `ANTHROPIC_API_KEY` (Claude) and `DAILY_CRON_SECRET`
(the same one the daily and hourly jobs use). The $20 preview price is set by the database change (in both price
tiers), so there is nothing to type.

**Optional hardening: give the robot its own API key.** The robot's Claude token sits inside the locked build, and the
code Claude writes runs there too, so a cleverly hostile brief could hide the token in a published preview (see
decisions.md, "Claude's own token is inside the sandbox"). To keep any such leak small and cheap to fix:

1. Open `https://console.anthropic.com` → **Settings → Workspaces** → **Create workspace**. Name: `ninthwindow-studio`.
2. In that workspace: **API keys → Create key**. Name: `ninthwindow-studio-robot`. Copy it into your private note.
3. **Settings → Limits** for that workspace: set a monthly spend limit you are comfortable losing (for example a little
   above a busy month's builds).
4. Studio repo → **Settings → Secrets and variables → Actions**: save it as `ANTHROPIC_API_KEY`, and delete
   `CLAUDE_CODE_OAUTH_TOKEN` if it is there (only one may exist).
5. If you ever think it leaked (a strange bill, or Claude tells you): Console → that workspace → **API keys** → disable
   the key, make a new one, and save it over the old secret.

This is optional: builds keep working with either secret.

**One thing to look at first: GitHub's storage.** Each build now keeps about 285 MB of tools on GitHub for the length of
the build, then deletes them. GitHub's free plan allows 500 MB for a private repo, so run **one build at a time** during
the trial. If a build ever fails on an upload, tell Claude.

---

## Trial 3: drafts, the preview and the locked robot

Stripe is in test mode, so this costs only Claude and Cloudflare use. Use your own phone as the owner and as the client,
and your own email as the client's. Keep the Floor and the client's order page in separate tabs. Keep client contact
details out of every brief, as always.

**1. A draft, without a preview (test order 1)**

- [ ] Place a test order on `https://ninthwindow.app/` and leave **Clickable preview** unticked.
- [ ] Within a few minutes, Pushover rings **Draft brief ready: #n · Fits** (or **Trimmed**). Open the order: the brief
      box holds the draft and the build plan.
- [ ] Tap **Redraft…**, write `simpler`, and send it. The box says **Redrafting…**, then shows a new, simpler draft.
- [ ] Change a word or two yourself, then tap **Send brief**.
- [ ] As the client, approve the brief. On the Floor, open **Build**: the build plan from the brief box is there.
- [ ] Tap **Build** and wait for **Build ready**.

**2. A Clickable preview (test order 2)**

- [ ] Place a test order and tick **Clickable preview +$20**. Check the total goes up by $20 before you pay.
- [ ] When the draft is in, open **Clickable preview** and tap **Make preview**. Wait for **Preview ready**.
- [ ] Open it. It says **Sketch, not the final look** across the top, and its address is
      `https://sketch.<slug>.pages.dev`.
- [ ] Tap **Make again…**, write a short change, and send it. When it is ready, open it again: same address, with your
      change.
- [ ] Tap **Send brief**. As the client, open the order page: it shows **Tap through your preview**. Tap it.
- [ ] Approve as the client, then tap **Build** on the Floor. This first build starts from the sketch. Its preview has
      **no** "Sketch" ribbon.

**3. A declined preview (test order 3)**

- [ ] Place a test order with the preview, make the preview, send the brief, and as the client tap **Decline**.
- [ ] Within about an hour, the sketch address stops opening and the project is gone from Cloudflare (Workers &
      Pages). There is no **Clean-up failed** alert.

**4. The $39 start and the 24-hour brief (test order 4)**

Plan 4a changed the order: there is no preview tick box any more, and the start price is $39 ($15 charged now, $24 held
on the card). This step checks that.

- [ ] Place a test order. The Plan screen shows one price, **$39**, and no **Clickable preview** box. Pay with the Stripe
      test card.
- [ ] In Stripe (test mode) the payment list shows $15 charged and a $24 hold ("uncaptured").
- [ ] The order email says the brief comes **in up to 24 hours**, and its steps name "Build the $39 version" and
      "No thanks, I'll keep my brief".
- [ ] When the draft is in, tap **Send brief**. On the Floor there is no **Clickable preview** section and no
      **Send without the preview?** question.

**5. A draft that fails (test order 5)**

Do this only before real clients are ordering. There is no test switch for this, so for a few minutes the drafts are given no Claude key. While the key is out, the
client site's summaries and round notes do not work either, so put it back as soon as the alert comes.

- [ ] Have your Anthropic key ready to paste back (from your notes; or make a new one in the Anthropic Console).
      Supabase does not show it again.
- [ ] Start a test order and answer the questions as usual (the summaries need the key). Stop at the Plan screen.
- [ ] In Supabase → **Edge Functions** → **Secrets**, delete `ANTHROPIC_API_KEY`. Then pay the $39 for the test order.
- [ ] Within a minute or two, Needs you shows **Draft failed: write it in the Claude app**.
- [ ] **Right away**, add `ANTHROPIC_API_KEY` back in Supabase (**Add new secret**) and paste the key.
- [ ] Use the fallback: tap **Copy for Claude**, write the brief in the Claude app, paste it into the brief box and
      tap **Send brief**.
- [ ] Check the key works again: start another test order on the client site and answer a question, or place a test
      order, and see the summary appear. If it does not, the key was pasted wrong; add it again.

**6. The locked robot (any build above)**

The old network guard (harden-runner) now only watches: its report will say a subscription is needed. That is
expected. Check the robot's own lock instead. In the studio repo → **Actions** → open the build's run → the **build**
job:

- [ ] Step **Set up Claude's sandbox and turn off sudo and Docker**: a last line, `the Claude sandbox is ready (N local TCP ports closed to it)`. Tell Claude the number N and how long
      the step took (GitHub shows the duration next to the step's name).
- [ ] Step **Test the sandbox from inside**: every line starts with `works:` or `blocked:`. None says `NOT BLOCKED` or
      `DOES NOT WORK`.
- [ ] Step **Build the app with Claude**: the line `claude stderr lines: N` and the line after it, which shows
      `"is_error":false`. Tell Claude both lines: they show whether Claude's search tools (Grep and Glob) worked.
- [ ] The **clean-up** job says `deleted tools` and `deleted deps`, and the run's **Artifacts** list no longer shows
      `tools` or `deps`.

**7. Fold-out sections (any order)**

- [ ] Open an order that needs you. Only the first section with a light is open; other lit sections show their light
      but stay closed. Tap a section title to open or close it.

**8. Examples (test order 6)**

- [ ] On test order 1, open **Briefs sent** and switch on **Use as example**.
- [ ] Place another test order. When its draft comes, it reads like that brief (layout and tone).

When all eight pass, delete the test orders (**Delete test order**, which removes their previews too). **If anything
fails:** tell Claude what you saw and the step number.

---

## Plan 4a: the $39 start and two paths

Plan 4a replaces the three plans with one **$39 start** ($15 brief fee charged, $24 held on the card). Every brief now
carries a quoted bigger option. The client picks one of three buttons on the order page:

- **Path 1, "Build the $39 version":** the $24 is charged, we build, the client gets one check and one "Something's
  broken" fix, then the handover.
- **Path 2, "Build the full version ($X)"** (or **"Build the recommended version ($X)"** for an idea that fits, shown in
  the middle with an **Our pick** badge): you build it; half is paid at the start. At the halfway point you send a
  **halfway check** (a working preview and the plan for the rest): the client pays the second half to finish, or stops
  there and keeps the halfway build. You deliver the finished app only once the second half is paid. At any point
  after the start the client can stop the build: you send them what's built so far, and nothing they paid is refunded.
- **"No thanks, I'll keep my brief":** the hold is released.

Briefs now go out **within 24 hours**, and a brief **sends itself 3 hours** after its draft is ready.

### Deploy, in this order

0. **Before merging the halfway-check pull request (AMXTH/ninthwindow#51), check for old in-flight full builds.**
   In the Supabase dashboard → **SQL Editor**, run
   `select count(*) from path2_jobs where state = 'awaiting_second' and halfway_at is null` — it should be **0**. If
   it is not, those clients are waiting on the second half under the old flow (no halfway check stored, so their page
   shows no Stop): tell Claude the order numbers before merging, so each is finished or settled by hand.
1. **Merge the pull request** (AMXTH/ninthwindow#46) once its checks are green. Nothing is needed in the studio
   repo for Plan 4a.
2. **Wait for Deploy Supabase** to finish (main repo → **Actions** → **Deploy Supabase**; a few minutes). It applies
   the database changes and deploys every function by itself. **Deploy client** runs by itself too, and the Floor
   deploys with it. Client, Floor and the `checkout` function go out in the same merge, which matters: an old client
   sends the old plan name and gets an error from the new `checkout`.
3. Only then place a test order.

**Database changes, applied in this order** (the workflow does it): `0030_two_paths`, `0031_brief_auto`,
`0032_offer_path2`, `0033_choose_full_busy`, `0034_path2_payments`, `0035_brief_auto_since`, `0036_choose_full_basic`,
`0037_path2_base`, `0038_path2_halfway`.

- `0031` adds a job that runs every 10 minutes (`ninthwindow-brief-auto`) and calls the hourly function with
  `{"job":"brief-auto"}`. It uses the Vault entries `hourly_url` and `cron_secret` you already set for the hourly job,
  so **nothing new to set up**. If the hourly job works, this one does.

- `0035` records the moment it was applied (`settings.brief_auto_since`). **Drafts that were ready before the deploy
  are never sent by themselves:** for every order still waiting for its first brief at deploy time, send the brief by
  hand from the Floor as before. Only drafts finished after the deploy send themselves after 3 hours.
- `0036`: only `basic` orders (the $39 start) can choose the full version. Orders on the old plans get no quote with
  their brief, and the Floor shows no quote box for them.
- `0037`: the quote gets a base price. It sets your rate to **$25 an hour** and your margin to **5%**, and adds the full
  version's base (**$150 for the first 5 hours**) and the recommended version's (**$75 for the first 3 hours**).
  Quotes already sent keep the price they were sent with.
- `0038`: the halfway check. A full build's second half is now asked for at a **halfway check** (a preview and the
  plan for the rest), and the finished app is delivered after it is paid. The client may stop the build at any point
  after the start (in progress, at the halfway check, or finishing) and gets what's built so far; nothing paid is
  refunded. **Ready: ask for the second half** is gone. A full build already **In progress** at deploy gets the halfway
  check. One already **Waiting on the second half** at deploy has no check stored: its client sees only the pay
  button (no Stop). Step 0 above checks for these.

**What you will notice around the deploy:**

- **Orders placed before the deploy get the 24-hour promise.** An order placed under the old 72-hour brief promise
  that is still waiting for its brief now shows a "due by" date 24 hours after it was placed, and the brief-due alert
  rings on that date (it may ring at once for an order more than a day old). Send those briefs first.
- **Between the database step and the function deploy** (a few minutes inside Deploy Supabase), the new 10-minute job
  already calls the old hourly function, which does not know `{"job":"brief-auto"}` and runs its usual hourly steps
  instead, up to every 10 minutes. That is harmless: every hourly step only acts once per order. It stops as soon as
  the new hourly function is deployed.

**New function:** `order-full` (the client's "Build the full version" tap and the first-half page).

**Functions that changed themselves:** `checkout`, `hourly`, `order-full`, `order-view`, `owner-brief`, `owner-floor`,
`owner-order`, `owner-settings`, `prices`, `stripe-webhook`, `studio-report`.

**The halfway check (`0038`) changes:** `order-full` (the client's stop: **Stop and take what's built**, or **Stop here
and keep the halfway build** at the halfway check),
`order-view` (the halfway check on the order page), `owner-order` (**Send the halfway check** and **Deliver the
finished app**; **Ready: ask for the second half** is gone), `stripe-webhook` (the second half moves the job to
finishing). Shared files changed: `_shared/db.ts`, `_shared/email.ts` (two new emails), `_shared/path2Pay.ts`,
`_shared/quote.ts` ("half at the halfway check"), `_shared/alerts.ts` (a new alert, **Client stopped the build**),
`_shared/timeline.ts`. Deploy the migration and the functions together, as the workflow does: between the two, the
old **Ready: ask for the second half** fails (its database function is gone).

**Functions redeployed because a shared file they use changed:** `brief-draft`, `client-notes`, `daily`,
`draft-resume`, `draft-save`, `health`, `hold-confirm`, `order-app`, `order-approve`, `order-decline`, `order-link`,
`owner-alerts`, `owner-build`, `owner-close`, `owner-login-link`, `owner-tidy`, `studio-order`, `summarize`, `track`,
`upload-remove`, `upload-url`. The workflow deploys all of them anyway; this list is only so you know what moved. If
you ever deploy by hand, deploy every function.

### New secrets, settings and Stripe events

- **Secrets: none.** **Stripe events: none new.** The first and second halves are ordinary Checkout payments (marked
  `path2_half`), and they finish on `checkout.session.completed`, which the webhook already receives. The four events
  in setup.md step 4 stay exactly as they are. Do not add more.
- **Floor → Settings** gains the Path 2 numbers: **Full version base ($, 0 to 1,000)** ($150), **Hours the base covers (0 to 20)** (5), **Recommended version base ($, 0 to 1,000)** ($75), **Hours the recommended base covers (0 to 20)** (3), **Rate ($ an hour past the base, 10 to 500)** ($25), **Margin (%, 0 to 100)** (5%), **Jobs at once (1 to 5)** (default 2), **Your hours a week (1 to 60)** (default 15), the **Pause full-version offers** switch (hides the bigger option from new
  briefs), and **Brief wait (hours)** (default 3, from 1 to 23). Auto-build and auto-handover now default to 3 hours.
  Your saved auto-build and handover hours were reset to 3 by the database change.

---

## Trial 4: the $39 start and the two paths

Stripe is in test mode. Use the Stripe test card, your own phone as owner and client, and your own email as the
client's. Keep the Floor and the order page in separate tabs. Keep client contact details out of every brief. Run one
build at a time (GitHub storage). Times in the Floor and emails are Eastern (ET).

Finish **Trial 3** first (resume it at step 4, which is now written for Plan 4a).

**1. An idea that fits (test order A)**

- [ ] Place a test order for a small, simple idea. Pay $39. Wait for the draft and tap **Send brief** (or leave it:
      see check 5).
- [ ] The brief email has a **recommended version** with a price, a line-by-line breakdown and a finish date. Open the
      order page: three options, with **The recommended version** in the **middle** under an **Our pick** badge, **The
      $39 version** first, and **No thanks, I'll keep my brief**. The buttons read exactly **Build the recommended
      version ($X)**, **Build the $39 version** and **No thanks, I'll keep my brief**.
- [ ] Tap **Build the $39 version**. In Stripe the $24 is **captured** (paid, no longer a hold). The Floor shows the
      build plan; tap **Build** and wait for **Build ready**.
- [ ] As the client, open the preview and tap **Something's broken**. It points to the notes panel inside the app:
      write one note there and send it. There is only **one** such fix; the page does not offer a second.
- [ ] Run the fix, then **Works for me**. Check the handover: the email, **Download**, and the zip.

**2. A bigger idea, trimmed (test order B)**

- [ ] Place a test order with a big idea (several jobs, sign-in, many screens). Wait for the draft: it says **Trimmed**.
- [ ] On the Floor, open the quote: **Build, first 5 hours** ($150), the **Extra hours** at $25 (when the job is over
      5 hours), **AI use**, hosting, the 5% margin, the $24 credit, the total, and the finish date. Under it: "$150
      covers the first 5 hours, then $25 an hour; 5% margin, less the $24 start. The total is a whole number of dollars. Change a number if you like, then **Send
      brief**.
- [ ] The brief **email and the PDF** both show **The full version** with the quote. The order page shows **Build the
      full version ($X)** on top, then the $39 version, then **No thanks**.
- [ ] As the client, tap **Build the full version ($X)**. In Stripe the **$24 hold is released** (cancelled). The page
      shows a **Pay the first half** button.
- [ ] Pay it with the test card. Stripe shows a payment of half the price, rounded **up** to the dollar. The order
      moves to the full build and the Floor shows the Path 2 panel. The quote says "half to start, half at the halfway
      check".
- [ ] Stop here for now: order B is paid for the first half and its build has started. Do not finish it yet. Check 3
      needs it still in progress.
- [ ] Rate check: in Settings, change **Rate ($ an hour past the base, 10 to 500)**. Reload the client's order page for order B. The
      price is **unchanged** (it was frozen when you tapped Send brief). Put the rate back.

**3. The queue (test order C)**

- [ ] In Settings, set **Jobs at once (1 to 5)** to **1**. Order B is still in progress, so it fills the one slot.
      Place order C and send its brief as in check 2.
- [ ] As the client, tap **Build the full version ($X)**. The page says you are in the queue and shows a **real finish
      date** (ET), not "soon". Nothing is charged. The $24 hold is released.
- [ ] Now take order B to its halfway check: build part of it (you build this one yourself) and put a preview of it
      online. On B's Path 2 panel, under **Send the halfway check**, fill in **Preview link (https)**, **Built so far**
      and **Still to build** (one item a line), then tap **Send the halfway check**. The panel says **Halfway check
      sent: waiting on the second half**.
- [ ] The client gets **"Your halfway check is ready"**: **Try the halfway build** (the preview link), **Built so
      far**, **Still to build**, "To finish, pay the second half ($X). Or stop here and keep the halfway build.", the
      pay link and the order page. The order page shows the same lists, **Pay the second half ($X) and finish** and a
      quieter **Stop here and keep the halfway build**.
- [ ] As the client, pay the second half with the test card. The page says **"Paid in full. We're finishing your
      app."** You get **Second half paid: #n — finish the build**. B stays in the full build (not Complete yet): its
      panel says **Second half paid: finish the build** and is lit.
- [ ] Finish B, put the finished app online, then on the panel fill in **App link (https)** and tap **Deliver the
      finished app**. The client gets **"Your app is finished"** with the link. B goes to **Complete**, and its page
      says **Your app is finished** with **Open your app**.
- [ ] On order C's Path 2 panel, tap **Start the build**. The client gets the **first-half email** and the page shows
      **Pay the first half** only now.
- [ ] Put **Jobs at once (1 to 5)** back to **2**.

**3b. Stop at the halfway check (order C, or a new full-build order)**

- [ ] Take order C to its first half paid, then send its halfway check as in check 3.
- [ ] As the client, tap **Stop here and keep the halfway build**. A sheet asks **Stop at the halfway check?** Tap
      **Keep going**: nothing changes. Tap the stop again, then **Stop here**.
- [ ] The page says **"You stopped the build. We'll send you everything built so far."** and offers no payment.
      Needs you shows **Client stopped the build: #n — send them what's built so far (stopped at the halfway
      check)**. C goes to **Complete**; its panel says **Client stopped the build at the halfway check — send them
      what's built so far**. In Stripe, the second half's payment page is **expired**, and nothing is refunded.
- [ ] Send the client what's built so far yourself, then tap **Done** on the alert.
- [ ] If you still have the halfway email's pay link open from before the stop, it no longer takes a payment. (If a
      payment ever lands after a stop, Needs you shows **Refund needed**: refund it in Stripe.)

**3c. Stop mid-build (a new full-build order D2)**

- [ ] Place a new test order with a big idea, send its brief, choose the full version, start it and pay the first
      half, so its panel says **In progress**. Before you send any halfway check, open the client's order page.
- [ ] The page shows **We're building it** and, below, a quiet **Stop and take what's built** (no pay button). In
      **Queued** or **Waiting on the first half** there is no such key: only "reply to any email to cancel".
- [ ] Tap **Stop and take what's built**. A sheet asks **Stop the build?** and says "We'll stop work and send you
      everything built so far. What you've paid covers the work started, so it isn't refunded." Tap **Keep going**:
      nothing changes. Tap it again, then **Stop the build**.
- [ ] The page says **"You stopped the build. We'll send you everything built so far."**, still shows the first half
      as paid, and offers no payment. Needs you shows **Client stopped the build: #n — send them what's built so far
      (stopped mid-build)**; the panel says **Client stopped the build mid-build — send them what's built so far** and
      shows no halfway form. In Stripe nothing is refunded.
- [ ] Send the client what's built so far, then tap **Done** on the alert.

**4. The pause switch (test order D)**

- [ ] Switch **Pause full-version offers** on in Settings. Place a test order with a big idea and send its brief.
- [ ] The brief and the order page show **no quote card** and only two buttons: **Build the $39 version** and **No
      thanks, I'll keep my brief**. The email's steps say "the bigger version if we quote one", which is fine.
- [ ] Switch the pause off again.

**5. The auto-send (test order E)**

- [ ] Place a test order and leave its draft alone. Do not tap **Send brief**.
- [ ] You get a reminder with **1 hour left** and another with **30 minutes left** (the draft time plus 3 hours, in ET).
- [ ] At 3 hours the brief **sends itself**. The order moves to **Brief** and the client gets the brief email.
- [ ] The auto-sent brief carries a standard quote: Claude use $15, hosting $0, and the draft's estimated hours.
      Check the price on the order page looks right for that.
- [ ] **Brief wait (hours)** in Settings is 3 by default, which shows both reminders. At **1** you get the
      1-hour-left reminder as soon as the draft is ready. Put it back to 3 after.

**6. Problems with payment (look only, don't force them)**

- [ ] If a Path 2 payment ever fails or is refunded oddly, Needs you shows **Refund needed** for that order.
      Do the refund in the Stripe dashboard, then tap **Done**.

When all checks pass, delete the test orders (**Delete test order**). **If anything fails:** tell Claude what you saw
and the check number.

---

## Brief mockups: the designed brief with pictures of the app

Every brief draft of a **$39 order** now gets a **mockup**: the studio robot builds 2 or 3 still screens of the client's
app, and a second job lays the brief out as a designed PDF in the app's own colours, with the NinthWindow logo on page 1.
Mockups are only made for $39 orders (plan `basic`); any other order's brief stays plain. The brief goes out as that
designed PDF, with the "Your options" page added at the end: the first picture (the hero) is on page 1, the other
pictures on page 4, all of them small on page 5, and page 6 is **Your options**. The order page shows the same
pictures on the brief card. If the mockup is missing, failed or still running, or you edited the draft text, the brief
goes out as the plain PDF instead; a brief is never late because of a mockup. A mockup costs about $1 to $2 and takes
10 to 20 minutes. It never changes an order's stage and never publishes anything.

### Deploy, in this order

1. **Merge the studio pull request first** (AMXTH/ninthwindow-studio, branch `claude/project-thread-m7ko8y`). The brief
   job runs the studio's `main` version of the brief renderer, so it must be there before any mockup starts.
2. **Then merge the main pull request** and wait for **Deploy Supabase** (main repo, **Actions**; a few minutes). It
   applies migration **0040_brief_mockups** and deploys every function. **Deploy client** and the Floor deploy by
   themselves from `main` too.
3. Only then place a test order.

- **Migration 0040** adds the draft's short pieces (the deck) and the mockup columns to `brief_drafts`, a new build kind
  `mockup`, the mockup lines on each sent brief, and recreates the build and brief database functions. It **makes the
  private `brief-mockups` bucket itself**: there is nothing to create by hand in Supabase Storage.
- **Functions that changed:** `brief-draft`, `hourly`, `studio-order`, `studio-report`, `owner-order`, `order-view`.
  Functions that use a changed shared file are redeployed by the workflow too: `owner-brief`, `owner-floor`,
  `owner-build`, `order-full`, `order-app`, `stripe-webhook`, `daily`. If you ever deploy by hand, deploy every function.
- **Secrets, Stripe events, new settings: none.** The studio's existing `STUDIO_KEY` and tokens are used as they are.

### What you will notice

- A draft that becomes ready starts its mockup **at once**. The 10-minute job is only a fallback: it starts one for a
  draft whose order was busy, or after a Redraft while the old run was still going; it starts none when the brief goes
  out by itself in under 25 minutes (it would come too late), and never starts a failed one again. The Floor's brief
  card shows **Making the mockup…** (with **Stop the mockup**), then **Mockup ready** with the pictures, or **Mockup
  failed**. The 1-hour and 30-minute reminders before the auto-send end with **mockup ready** or **no mockup yet**.
- **Send** and the auto-send use the designed PDF only when the draft is unedited, the mockup is ready, the order is a
  $39 one and its card hold is active. Once the mockup is ready, the Floor says before you send when your edits mean
  the brief goes plain: an edited draft goes out plain, because the pictures would show the old words.
- If the mockup fails you get the alert **Mockup failed: #n**; open the order and tap **Try the mockup again**. That
  never holds the brief back.
- **Redraft** starts a fresh mockup so the pictures match the new words, but only before the first brief is sent:
  after that a Redraft's brief goes plain.
- The first real build starts from the mockup's code, like a build from a sketch.

---

## Trial 5: a brief with a mockup

Stripe is in test mode. Use your own phone and email as the client. Run one build at a time.

- [ ] Place a test order and pay the $15 (hold the $24). Wait for the draft to be ready (about 5 minutes).
- [ ] The mockup starts as soon as the draft is ready: the Floor's brief card shows **Making the mockup…**. Wait about
      15 more minutes until it shows **Mockup ready** and the pictures. (Over 30 minutes with nothing: check the studio
      repo's Actions for a failed run.)
- [ ] Send the brief by hand. Open the PDF from the email: page 1 has the NinthWindow logo, the app's own colours and
      the first picture, page 4 has the other pictures, page 5 shows them all small, and page 6 is **Your options**.
- [ ] Check how long the designed send took: in Supabase, **Edge Functions**, `owner-brief`, **Logs**, find the line
      `designed_pdf_ms` and its number (milliseconds). Tell Claude the number, and any `designed_pdf_failed` or
      CPU-time error you see there.
- [ ] Open the order page from the email link: the brief card shows the same pictures.
- [ ] Place a second test order; wait for **Mockup ready**, then edit a word in the draft. The Floor shows the note
      that the brief goes as the plain PDF. Send: the brief must be the plain PDF.
- [ ] Optional: approve an order that has a ready mockup and start its build. The preview should start from the
      mockup's look.

---

## Full version preview pictures

The mockup run now also draws **2 preview pictures of the quoted bigger version** (the full version, or our recommended
version when the idea fits) for $39 orders while full-version offers are on. The designed brief gets a page for it
before **Your options** (7 pages in all), and the order page shows the 2 pictures on that version's card, above its
button. Nothing is built: they are still pictures, like the others. If they fail, the brief still goes out designed
without them.

### Deploy, in this order

1. **Merge the studio pull request first** (the robot rule, the renderer and the upload step).
2. **Then merge the main pull request** and wait for **Deploy Supabase**: it applies migration **0041_full_mockups**
   (a designed brief may record 5 pictures) and redeploys the functions. Nothing to set by hand.

### Check it (Trial 6)

- [ ] Floor **Settings**, **Test ideas**, **Family chore chart** (a trimmed idea). Pay, wait for **Mockup ready**: the card
      shows a second row, **Full version preview**, with 2 pictures.
- [ ] Send the brief: the PDF has 7 pages; page 6 is **The full version** with the 2 phones and what it adds.
- [ ] The order page: the full version's card shows **A peek at the full version** with the 2 pictures, above its price.
- [ ] The brief card's **Download your brief (PDF)** button is black and sits right under the pictures.

---

## Plan 4b: the starter app and the Notes gift

Every new client app now starts from a starter app with our **Notes** gift built in: a gadget-look notes sheet in the
app's own colours, a talk key like Idea Deck's (circle, square while talking, pause when quiet), a **Summary** switch
(a tidy made on the phone, no AI), **Send to my AI**, **Save as file** (NOTES.md), and **Your data** (export and
delete). It is hidden on our previews (our own panel shows there) and appears once the app is handed over. Builds,
rounds and sketches now run on **Sonnet**; if the checks fail, **Opus** gets one rescue run. Mockups stay on Opus.
The handover zip gains a "Keep building with your own AI" section and a small Claude Code mod in the latest folder.
The verify job also runs a dependency audit; a high or critical finding fails the build.

### Deploy

1. **Merge the studio pull request.** Nothing to set by hand: no new secrets, no migration.
2. **Merge the main pull request** (this doc and the plan). Main has no code changes for 4b.

### Check it (Trial 7)

- [ ] Floor **Settings**, **Test ideas**: place a test order and let it build. The preview shows **only our notes
      panel**, not the new Notes key.
- [ ] The build log's result line shows **sonnet**, its cost, and **rescue: no** (or **yes** with an Opus line after it).
      Note how long the Sonnet run took (its limit is 40 minutes).
- [ ] Hand the order over. Open the hosted app: the **Notes** key sits bottom left, in the app's colours.
- [ ] Talk a note: the key goes circle, square while you talk, pause when you stop. Flip **Summary**.
- [ ] **Send to my AI** on the iPhone opens the share sheet. **Save as file** downloads NOTES.md.
- [ ] **Your data**: Export gives my-data.json; Delete asks once, then the app starts fresh.
- [ ] Unzip the handover on a computer, put NOTES.md in the latest `v` folder, open Claude Code there: it shows the
      notes at the start and offers a change list.
- [ ] If a run stops at its time limit, check the log shows it ended cleanly (the limit is passed through sudo; this
      is the first real test of it).

## AI spend warnings

In December the Anthropic Console's monthly spend limit ($40) was reached with no warning, and brief drafts then failed
as "Draft failed". Two alerts now cover this:

- **AI limit reached** (siren, emergency): Anthropic is refusing calls because the account is out of credit or at its
  monthly limit (or is rate limiting us). It rings the moment a brief draft, a notes tidy, a summary or a robot run is
  refused, at most once a day. Raise the limit or add credit in the Console (**Settings → Limits → Spend limits**), then
  tap **Done** on the Floor. Drafts that failed meanwhile need a **Redraft**.
- **AI spend warning** (climb, high): our estimate of this month's spend has passed **75%**, then **90%**, of the
  limit you set. Each rings once a month. The month runs on UTC, like Anthropic's (it resets at 00:00 UTC on the 1st).

### Set it up (after the deploy)

1. **Deploy.** Merge the studio pull request and the main pull request, and wait for Deploy Supabase (migration 0042,
   and the functions `brief-draft`, `client-notes`, `owner-tidy`, `summarize`, `studio-report`, `hourly` and
   `owner-settings`). No new secrets.
2. In the Anthropic Console, open **Settings → Limits** and note the monthly **spend limit** (it was $40).
3. On the Floor, open **Settings → Monthly AI limit ($)**, type the same number, and tap **Save**. Leave it blank to
   turn the 75% and 90% warnings off (the "AI limit reached" alert always works). Change it whenever you change the
   Console's limit.
4. Under it, **This month so far** shows our estimate. It counts brief drafts, notes tidies, summaries and the robot's
   runs, priced from their token counts. It is an estimate: any other use of the same API key (for example the Claude
   app, or another tool using the key) is not counted, so compare it with the Console's **Usage** page now and then.
5. Optional: in **Settings → Alerts**, **Test** "AI limit reached" and "AI spend warning" to hear their sounds.

## Full version: the robot's head start (2026-12-18)

When a client pays the first half of the full version, the robot now starts building it at once (a normal build, into
its own preview). You get **"Full build head start ready: #n — review it, then send the halfway check"**. Nothing
goes to the client by itself. Open the order's **Full build** panel: **Open the head start preview** to check it, then
**Send the halfway check**, which is already filled in from the head start (change anything you like).

- **Deploy:** merge the pull request and wait for Deploy Supabase (migration `0043_path2_head_start`, and the functions
  `stripe-webhook`, `studio-order`, `studio-report`, `owner-build`, `owner-order` and `hourly`). No new secrets.
- **An order already in progress** (first half paid before this shipped, like your test order): open it on the Floor,
  **Full build** panel, and tap **Robot head start**. It works only while the job says **In progress**, and needs a
  build plan on the order.
- If a head start fails, you get "Full build head start failed: #n"; **Run the head start again** is on the same panel
  (three head starts per order in all).

---

## The studio's secrets, in one place

| Where | Name | What it is |
|---|---|---|
| Supabase function secret | `STUDIO_KEY` | Password between the robot and the Floor's server (step 4). Same value as below |
| Supabase function secret | `STUDIO_GITHUB_TOKEN` | Lets the Floor start and stop the robot (step 5). Expires |
| Supabase function secret | `STUDIO_REPO` | `AMXTH/ninthwindow-studio` |
| Studio Actions secret | `STUDIO_KEY` | Same value as in Supabase |
| Studio Actions secret | `CLAUDE_CODE_OAUTH_TOKEN` **or** `ANTHROPIC_API_KEY` | Claude access (step 2). One only |
| Studio Actions secret | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | Publish previews (step 3) |
| Studio Actions variable | `FUNCTIONS_URL` | `https://<ref>.supabase.co/functions/v1` (step 4). Not secret |

Never paste any of these into GitHub files, a chat or an email.
