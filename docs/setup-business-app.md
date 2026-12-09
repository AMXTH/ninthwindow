# Setting up the NinthWindow business app (the Floor)

This guide sets up **your** side of NinthWindow: the business app at **https://ninthwindow.app/floor/**, the phone
alerts, the uptime checker, your sign-in and (optionally) text messages to clients.

**Do the main guide first.** [setup.md](setup.md) sets up the client site (domain, Supabase, Stripe, email, the first
deploy). This guide assumes that is done and the site is live. The same three rules apply: secret keys go only in
Supabase's function secrets, never in GitHub, a chat or an email.

Seven small jobs, about an hour in all (Twilio, step 6, is optional and takes days to approve, so you can start it early
and finish later). Do them in order: step 3 uses step 1, and step 3's alerts come from step 2.

| Step | What | Needed? |
|---|---|---|
| 1 | Pushover: alerts on your phone | Yes |
| 2 | The hourly job | Yes |
| 3 | Uptime checker (UptimeRobot) | Yes |
| 4 | Gmail label for client mail | Recommended |
| 5 | Your owner account and sign-in | Yes |
| 6 | Twilio text messages to clients | Optional |
| 7 | Checks after the first deploy | Once |

Wherever this guide says `<ref>`, use your Supabase project's reference id (main guide, step 3).

---

## 1. Pushover: alerts on your phone

Pushover is a small app that turns the server's messages into loud phone alerts. It costs a **one-off $4.99 per
platform** (one for iPhone/iPad, or one for Android) with a 30-day free trial and no subscription. Source:
pushover.net/pricing. Check the price on that page when you buy, as it can change.

1. Install **Pushover** on your phone and make an account at pushover.net. Your **User Key** is shown on the front page
   after you log in (a 30-character code). Copy it into your private note.
2. On pushover.net scroll to **Your Applications** → **Create an Application/API Token**. Name: `NinthWindow`. Leave the
   rest, tick the box, **Create Application**. Copy the **API Token** into your note.
3. Set the two function secrets (the same way as the main guide's step 8b, in a terminal):

       npx supabase@3.5.0 secrets set --project-ref <ref> PUSHOVER_APP_TOKEN='<the API Token>' PUSHOVER_USER_KEY='<your User Key>'

4. Check it: run `select public.invoke_hourly();` or place a test order (main guide, step 10). If no alert arrives within a minute,
   the email to `OWNER_EMAIL` is your fallback; tell your developer. (The Floor's Settings has a **Test** key per
   alert, but it works only after step 5, your owner sign-in.)

You can do step 3 with no terminal: Supabase dashboard → **Edge Functions → Secrets → Add new secret**, one name and
value at a time (`PUSHOVER_USER_KEY`, then `PUSHOVER_APP_TOKEN`). Secrets take effect at once; nothing is redeployed.

Never paste these two values into GitHub, a chat or an email.

## 2. The hourly job

The hourly job (alerts for briefs coming due, holds ending, stuck orders and refunds; it also retries alerts that did
not reach you) uses the **same** `cron_secret` as the daily job (main guide, step 8c), plus its own address. In the SQL Editor run, with your
`<ref>`:

    select vault.create_secret('https://<ref>.supabase.co/functions/v1/hourly', 'hourly_url');

Delete that query from the SQL Editor's list afterwards. The job runs at minute 41 of every hour; until `hourly_url`
exists it does nothing. Check it with `select public.invoke_hourly();`, then
`select status_code, content from net._http_response order by created desc limit 1;`: `200`.

First check that `cron_secret` and `daily_url` exist: `select name from vault.secrets;` (names only, never values).

**If the check shows `401` (unauthorized):** the Vault's `cron_secret` and the function secret `DAILY_CRON_SECRET` do
not match (or the function secret is missing or under 32 characters). The daily job then fails the same way. Make a
fresh value and put it in both places (this happened on the first setup, 2026-12-09):

1. SQL Editor: `select encode(extensions.gen_random_bytes(36), 'hex');` gives a 72-character value (letters and
   numbers only). Copy it into your private note.
2. **Edge Functions → Secrets**: set `DAILY_CRON_SECRET` to it (edit it, or add it if missing).
3. SQL Editor: `select vault.update_secret((select id from vault.secrets where name = 'cron_secret'), '<the value>');`
4. Delete the queries from 1 and 3 from the SQL Editor's list. Check again: `select public.invoke_hourly();` and
   `select public.invoke_daily();` each give `200`.

## 3. Uptime checker: UptimeRobot, free

UptimeRobot looks at your site every 5 minutes on its free plan, and sends you a Pushover alert when a page stops
answering and again when it is back. It never sees anything private: it only loads public pages.

You will watch three addresses:

| Name | Address |
|---|---|
| NinthWindow home | `https://ninthwindow.app/` |
| NinthWindow floor | `https://ninthwindow.app/floor/` |
| NinthWindow server | `https://<ref>.supabase.co/functions/v1/health` |

1. Go to uptimerobot.com → **Register for FREE**. Confirm your email and log in.
2. **Connect Pushover first.** Open **Integrations** (or **Integrations & API**) → **Pushover** → **Add integration**.
   Paste your Pushover **User Key** from step 1. Choose priority **Emergency** (the loud alert that repeats until you
   tap it; checked on the free plan, 2026-12-09). The priority applies to every box you tick under it, and UptimeRobot
   allows only **one** Pushover integration per User Key ("integration already exists"), so tick **Down** only (the
   SSL/domain-expiry box too, if you want those warnings loud). Do not tick Up, or the all-clear also rings until you
   tap it. If asked for a retry time and an expiry, use 60 seconds and 1 hour. Save, then press **Send test
   notification**: your phone must ring.
   - **The all-clear by email:** UptimeRobot already made an email contact for your account address (Integrations or
     Alert contacts). Set it to notify on **Up** (and SSL/domain expiry if not on Pushover).
3. **+ New monitor** (button at top left), for each row of the table above:
   - Monitor type: **HTTP(s)**
   - HTTP method (under advanced settings): keep UptimeRobot's **HEAD**. The health address answers it like GET, and
     still checks the database
   - Friendly name: the name in the table
   - URL: the address in the table
   - Monitoring interval: **5 minutes** (the free plan's setting)
   - Alert contacts: tick **Pushover** and your **email** (Pushover rings when it is down, the email says it is back)
   - **Create monitor**
4. Check each monitor shows a green **Up** after a few minutes. The health address should show `{"ok":true}` if you open
   it in a browser.
5. Try it once: edit the *server* monitor's URL to `.../functions/v1/health-x`, wait up to 10 minutes
   for the emergency alert, then change it back and wait for the all-clear email.

**If UptimeRobot has no Emergency choice** for Pushover on the free plan (the screens change), tell your developer
before moving on. The fallback is UptimeObserver (uptimeobserver.com), which offers Pushover Emergency alerts with a
5-minute free plan; the same three addresses apply.

The health address also keeps the free database from going to sleep.

## 4. Gmail: a label for client mail

Replies from clients arrive at `team@ninthwindow.app`. This puts a label on them so you can find them in one click.

1. In Gmail click the gear → **See all settings** → **Filters and Blocked Addresses** → **Create a new filter**.
2. In **To**, type `team@ninthwindow.app`. Click **Create filter**.
3. Tick **Apply the label** → **New label…** → name it `NinthWindow · client mail` (with the dot between the words) →
   **Create**. Also tick **Never send it to Spam**. Click **Create filter**.
4. Check it: send yourself a test email from another address to `team@ninthwindow.app`. It appears in the new label
   in the left-hand list.

If the label does not show in the list, hover over **More** in the left-hand list, find the label and click **Show**.

## 5. Your owner account: sign-in to the business app

Only your account may use the owner app. Supabase Auth holds the account; nobody can sign up for it.

1. First do item 4 below (Site URL). Then in Supabase → **Authentication** → **Users** → **Add user** → **Send invitation**. Use the same address as `OWNER_EMAIL` (the Floor's sign-in link is sent there).
   Open the invitation email and follow it to set up the account.
2. Back in **Users**, click your row and copy **User UID** (a long id with dashes).
3. Save it as a function secret: **Edge Functions → Secrets → Add new secret**, name `OWNER_USER_ID` (or in a terminal:
   `supabase secrets set OWNER_USER_ID='<the User UID>'`).
   Until this is set, every owner function answers with an error and nobody gets in.
4. **Authentication** → **URL Configuration**: set **Site URL** to `https://ninthwindow.app/floor/`, then **Redirect URLs** →
   **Add URL** → `https://ninthwindow.app/floor/` → **Save**. The recovery email link lands there. Do this **before** step 1's
   invitation: Supabase's default Site URL is `http://localhost:3000`, so an invitation sent first ends on "site can't be
   reached" (the invitation still works; each email link works once, so ask the Floor for a fresh sign-in link).
5. **Authentication** → **Passkeys** (its own item in the sidebar, beside Sign In / Providers; checked 2026-12-09) → turn
   the switch **on** and save. Until it is on, the Floor answers "Passkeys aren't switched on yet". On the same page:
   - **Relying party ID** (also shown as the **site** or **domain**): `ninthwindow.app`
   - **Origin** (the allowed origin): `https://ninthwindow.app`

   A passkey only works on the address it was made for, so the ID has no `https://` and no path, and the origin has no
   trailing slash. If a field is missing or named differently, tell your developer rather than guessing.

   **Make your passkey:** sign in with the email link; straight after, the Floor offers the fingerprint. Accept it.
   ("Sign in with your fingerprint" only works once a passkey exists: before that, Google says there are no passkeys.)
   If Google says your passkeys "aren't unlocked" and offers to reset: that resets only Google's saved passkeys (check at
   passwords.google.com first; with none saved, nothing is lost). Accept, set a Google Password Manager PIN, keep it
   in your notes, and try again. Chrome uses Google's manager even when the phone prefers Samsung Pass, unless Chrome →
   Settings → Autofill services says "Autofill using another service".
6. Also in **Authentication → Sign In / Providers**, make sure **Allow new users to sign up** is off, so the invitation is
   the only way in.
6b. **Send sign-in emails through Resend** (do this before you need many links). Supabase's built-in email allows only a
   couple of emails an hour; past that the sign-in link silently never arrives (the Floor still says "check your
   email"; the owner-login-link logs show `owner_link_failed status_429`). Resend → **API Keys → Create API key**
   (`supabase-auth`, Sending access). Supabase → **Authentication → Emails → SMTP Settings** → **Enable custom SMTP**:
   sender `team@ninthwindow.app`, name `NinthWindow`, host `smtp.resend.com`, port `465`, username `resend`, password
   the new key. Save. (Done 2026-12-09.)
7. Check it after the owner app is deployed: open `https://ninthwindow.app/floor/`, ask for the sign-in link, and open it from
   your email. If you lose your passkey, the same email link signs you in again. Then **Settings (gear) → Test** beside
   any alert: the phone rings and the screen says "Test sent".

   Installing the Floor on Android: if the public NinthWindow app is installed, Chrome will not install the Floor
   separately (it covers the whole site). Remove it first, then open `/floor/` in Chrome → ⋮ → **Install app**.

## 6. Twilio: optional text updates to clients (leave off until approved)

Clients can tick "Text me order updates" at checkout. Nothing is shown or sent until you switch texts on at the end of
these steps. Carriers take days to approve a sender, so start early; the rest of the app works without it.

1. Make an account at `https://www.twilio.com` and upgrade it (a trial account can only text numbers you have verified).
2. **Phone Numbers** → **Buy a number** → choose a **toll-free** number that can send SMS. Note it in the form
   `+18885550100`.
3. Register it: **Messaging** → **Regulatory Compliance** (or **Toll-Free Verification**) → submit the toll-free
   verification. Use these answers: the messages are order updates for people who ticked a box on the checkout page, never
   marketing; the opt-in wording is the line shown under the mobile number field ("Order updates only, never marketing. Msg
   & data rates may apply. Reply STOP to opt out."); expected volume is a handful of messages a week. Wait for **Approved**.
4. Copy your **Account SID** and **Auth Token** (Twilio console home page). Save the three as function secrets, in a terminal
   on your computer:
   `supabase secrets set TWILIO_ACCOUNT_SID='AC...' TWILIO_AUTH_TOKEN='...' TWILIO_FROM='+18885550100'`
   They are never written in a file in this repository.
5. Only once the verification says Approved: open the business app → **Settings** → turn on **Texts to clients**
   (`sms_enabled`). To switch off again, turn it off there; clients who replied STOP stay opted out.

## 7. After the first deploy of the business app

Three small checks, once.

1. **Add the Dev tools GitHub token as a key date.** The Floor reminds you of keys from 5 days before they expire. The
   Supabase token and the Anthropic key are already listed; the Dev tools GitHub token (main guide, step 9, 90 days) is not, because
   only you know the day you made it. Open the business app → gear (**Settings**) → **Key dates** → **Add a key date**:
   - **Name:** `Dev tools GitHub token`
   - **Expires on:** the expiry date GitHub showed when you made the token (GitHub → your picture → **Settings →
     Developer settings → Fine-grained tokens** lists it)
   - **Doc link:** `setup.md §9`

   When it is due, make a new token the same way (main guide, step 9), paste it into the Dev tools panel on `/dev/` (and the business
   app's panel, if you use it there), then tap **Done** on the Floor and give the new expiry date.
2. **If `/floor/` shows the client site** (the order form instead of the sign-in) right after the first deploy, reload
   the page once. The phone still had the public site's older offline copy, which answered `/floor/` before the new
   one arrived; after one reload it never does again.
3. **Watch the first daily run's clean-up counts.** The daily job (09:17 UTC) now also removes leftover photo folders
   and unused brief PDFs older than a day. Within a few hours of its first run (the database keeps the answer for about
   6 hours), open Supabase → **SQL Editor** and run
   `select created, status_code, content from net._http_response order by created desc limit 5;`
   The daily answer is the one with `"orphanUploads"` in it (the hourly job's answers are there too). Look at
   `orphanUploads` (`folders`, `objects`) and `orphanBriefs` (`removed`). A few, or none, is normal. If either shows hundreds, or `failed` above 0, tell your developer before the next run.
   `deferred` means some were left for the next day (the run has a time limit); that is fine.

## The business app's secrets

These go in Supabase function secrets, the same way as the main guide's step 8b (in a terminal, or Supabase →
**Edge Functions → Secrets**). They are never written in a file in this repository.

| Name | What it is | Where it comes from |
|---|---|---|
| `PUSHOVER_APP_TOKEN`, `PUSHOVER_USER_KEY` | Send your phone alerts through Pushover (step 1). Without them the alert goes to `OWNER_EMAIL` instead | Pushover → your NinthWindow application's API Token, and your own User Key |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | **Optional.** Send order-update texts to clients (step 6). Leave them out until Twilio approves your number; without them no text is ever sent | Twilio console home page (Account SID, Auth Token) and your toll-free number, as `+18885550100` |
| `OWNER_USER_ID` | The one account allowed into the owner app: every owner function refuses any other signed-in user. A user id, not secret, but set here | Supabase → Authentication → Users → your row → User UID (step 5) |

`OWNER_EMAIL` (main guide, step 8b) is used here too: alerts fall back to it when Pushover cannot be reached, and the
sign-in link is only ever sent to it.
