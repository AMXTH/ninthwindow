# Setting up NinthWindow

This guide takes you from nothing to a live site at **https://ninthwindow.app**, one step at a time. You do not need
to be a developer. Every step says where to click and what to copy. Allow an afternoon. DNS and certificates can take a
few hours to settle, so start with GoDaddy and GitHub.

**Three rules for the whole guide**

1. **Secret keys never go in GitHub, in a chat, or in an email.** They go in exactly one place: Supabase's function
   secrets (step 8). A secret key usually starts with `sk_`, `whsec_`, `re_` or `sk-ant-`, or it is a long random string.
2. **Public values** (they start with `pk_`, the Supabase URL, the Turnstile *site* key) go in GitHub *variables*. They
   end up in the website anyway, so that is safe.
3. Keep a private note (a password manager is best) where you paste each value as you go. You need several of them
   twice.

Wherever this guide says `<ref>`, use your Supabase project's reference id (step 3), for example `abcdefghijklmnopqrst`.

---

## 1. GoDaddy: point the domain at GitHub

Log in to GoDaddy → **My Products** → next to `ninthwindow.app` click **DNS** (or **Manage DNS**).

1. **Remove what GoDaddy added by default:** any `A` record with the name `@` (often called "Parked"), and the `CNAME`
   record with the name `www` that points to `@`. Leave the `NS` and `SOA` records alone.
2. **Add four `A` records.** For each one: Type `A`, Name `@`, TTL 1 hour, and one of these values:

   | Type | Name | Value |
   |---|---|---|
   | A | @ | 185.199.108.153 |
   | A | @ | 185.199.109.153 |
   | A | @ | 185.199.110.153 |
   | A | @ | 185.199.111.153 |

3. **Add one `CNAME` record:** Type `CNAME`, Name `www`, Value `AMXTH.github.io`, TTL 1 hour.

You will add the email records in step 5. Throughout this guide, `sk_test_…` and the like mean "a value that starts
with `sk_test_`": the name to type is only the part before the brackets, for example `STRIPE_SECRET_KEY`. GoDaddy adds `.ninthwindow.app` to every Name by itself, so type only the
short part (`@`, `www`, `send`, `_dmarc`), never the full name.

## 2. GitHub Pages: switch the site on

In the GitHub repository **AMXTH/ninthwindow**:

1. **Settings → Pages → Build and deployment → Source:** choose **GitHub Actions**. (Click 1.)
2. **Settings → Pages → Custom domain:** type `ninthwindow.app` and click **Save**. GitHub checks the DNS from step 1.
   That can take from a few minutes to a few hours. When the check passes, tick **Enforce HTTPS**. (Click 2.)
   `.app` domains only work over HTTPS (every browser insists on it), so the site will not open at all until the
   certificate is ready and HTTPS is enforced. If the box is greyed out, wait and come back later.
3. Recommended, to stop anyone else from claiming the domain on GitHub: click your profile picture → **Settings →
   Pages → Add a domain**, enter `ninthwindow.app`, and add the `TXT` record GitHub shows you at GoDaddy exactly as
   shown. Then click **Verify**.

The site itself arrives with the first deploy (step 9).

## 3. Supabase: the database and the server functions

1. Go to **supabase.com**, sign in, then **New project**. Name it `ninthwindow` and pick the region closest to your
   clients. Choose a strong **database password** and save it in your note as `SUPABASE_DB_PASSWORD`. The free plan is
   fine to start.
2. When the project is ready, open **Project Settings → General** and copy the **Reference ID**. That is `<ref>`. Save
   it as `SUPABASE_PROJECT_REF`.
3. **Project Settings → API Keys**, tab **Legacy API keys**: copy the **anon / public** key. Save it as
   `VITE_SUPABASE_ANON_KEY`. Leave the legacy keys switched **on**: the server functions use the service-role key
   that Supabase hands them automatically.
   - Why the legacy key: the site uses it for the functions *and* for photo uploads into Storage. The functions
     accept either kind of key (they are deployed with JWT checks off and do their own checks), but the photo upload
     has only been tested with the anon key. Switching to a new `sb_publishable_…` key is a later, tested change.
4. **Authentication → Sign In / Providers**: switch **off** "Allow new users to sign up". Nobody signs in to the
   client site, and the owner login (Plan 2) will be invited, not signed up.
5. Your two public URLs, saved in your note:
   - `VITE_SUPABASE_URL` = `https://<ref>.supabase.co`
   - `VITE_FUNCTIONS_URL` = `https://<ref>.supabase.co/functions/v1`
6. **Access token for GitHub:** go to **supabase.com/dashboard/account/tokens → Generate new token**, name it
   `github-deploy`, set an **expiry** (for example 90 days; put a reminder in your calendar to make a new one), and
   save it as `SUPABASE_ACCESS_TOKEN`. It lets GitHub deploy the database and functions. Treat it like a password:
   it can reach **every** project in your Supabase account, not just this one. If it ever leaks, delete it on the same
   page.

Do not add schemas to **Data API → Exposed schemas**. It must stay `public` and `graphql_public` only.

## 4. Stripe, test mode first

1. Sign up at **stripe.com**. At first, work in a **sandbox**. Stripe offers one after sign-up, and the account switcher
   at the top left lists it. (Stripe used to call this **Test mode**, with a toggle at the top right.) Nothing real is
   charged in a sandbox, and its keys start with `pk_test_` and `sk_test_`. Stripe may offer its own business banking or
   "connect to a platform": choose neither. Skip the bank for now; your own bank goes in when you activate the account
   (step 11).
2. **Developers → API keys:** copy the **Publishable key** (`pk_test_…`) as `VITE_STRIPE_PUBLISHABLE_KEY` and the
   **Secret key** (`sk_test_…`) as `STRIPE_SECRET_KEY`.
3. **Workbench → Webhooks → Create an event destination** (older dashboards: **Developers → Webhooks → Add
   endpoint**). First screen: **Events from** *Your account*, **Payload style** *Snapshot* (not Thin), the API version,
   and the four events below. **Continue**, then **Destination type** *Webhook endpoint*. **Continue**, then the URL and
   any name (for example `ninthwindow`):
   - **Endpoint URL:** `https://<ref>.supabase.co/functions/v1/stripe-webhook`
   - **API version:** `2025-03-31.basil` if Stripe offers it; otherwise the newest `….basil` version it lists (the
     sandbox uses `2025-08-27.basil`). Versions within basil are compatible (decisions.md). Do not choose a version
     from a later family (for example `….clover`) without your developer.
   - **Events to send:** exactly these four, no more:
     - `checkout.session.completed`
     - `payment_intent.canceled`
     - `payment_intent.amount_capturable_updated`
     - `payment_intent.succeeded`
   - Save, then reveal the **Signing secret** (`whsec_…`) and save it as `STRIPE_WEBHOOK_SECRET`.
4. The name clients see on Checkout and on their card statement (public business name and statement descriptor, for
   example "NinthWindow" and `NINTHWINDOW`) can only be set once the account is activated. Stripe asks for both when
   you activate it in step 11. The sandbox's own account name (for example "Ninth Window Sandbox") is only a label for
   you.

## 5. Resend: sending email from ninthwindow.app

1. Sign up at **resend.com** → **Domains → Add domain** → `ninthwindow.app`.
2. If Resend offers to **autoconfigure** your DNS at GoDaddy, use it: it adds only its own records, and GoDaddy asks
   you to approve them. Afterwards, check that the four `A @` records and the `www` CNAME from step 1 are still there.
   Otherwise: Resend shows a short list of DNS records (an `MX` and a `TXT` record for SPF, usually on the name `send`, and a
   `TXT` record for DKIM named like `resend._domainkey`). **Copy them from the Resend page exactly**, one by one, into
   GoDaddy's DNS (step 1's page). Type only the short Name as Resend shows it, and set any Priority Resend gives you.
   Do not guess these values: they are made for your account.
3. Also add **DMARC** at GoDaddy: Type `TXT`, Name `_dmarc`, Value
   `v=DMARC1; p=quarantine; rua=mailto:<your email address>` (put in the address where you want the weekly DMARC
   reports, for example your own inbox).
4. Back in Resend, click **Verify DNS records**. It turns green within minutes to a few hours.
5. **API Keys → Create API key**: name `ninthwindow`, permission **Sending access**, domain `ninthwindow.app`. Save it
   as `RESEND_API_KEY` (`re_…`).
6. Decide the sender line clients see, and save it as `EMAIL_FROM`, for example: `NinthWindow <team@ninthwindow.app>`.
   Resend has no setting for it: the server sends it with every email, and any address ending `@ninthwindow.app` works
   once the domain is verified. Leave Resend's open and click tracking off (it rewrites the private order links). Note:
   nobody receives mail at that address yet, so a client's reply is lost until forwarding is set up.

## 6. Cloudflare Turnstile: the invisible bot check

1. Sign up (free) at **dash.cloudflare.com** → **Turnstile → Add widget**.
2. **Widget name** `ninthwindow`; **Hostnames** `ninthwindow.app` (add `localhost` too if a developer will test on a
   laptop); **Widget mode** **Managed**.
3. Copy the **Site key** as `VITE_TURNSTILE_SITE_KEY` (public) and the **Secret key** as `TURNSTILE_SECRET` (secret).

## 7. Anthropic: the AI that tidies the answers into a summary

1. Go to **console.anthropic.com**, sign in, add a payment method and a few dollars of credit, and set a monthly
   **spend limit** under **Settings → Limits** (a few dollars covers many summaries). A Claude Pro plan does not cover
   this: API use is billed separately, here.
2. **API Keys → Create Key**, name `ninthwindow`. If asked where it will run, it runs on a server (Supabase Edge
   Functions). Choose an expiry (for example one year) and note the date: the business app will remind you (Plan 2).
   Save it as `ANTHROPIC_API_KEY`. The key itself starts with `sk-ant-`.

The site uses the model `claude-haiku-5-5`. If Claude is unreachable, clients still see their own answers as the
summary, so nothing breaks; you just lose the tidy wording.

## 8. Put every value in its place

### 8a. Two random secrets you make yourself

Make two long random values, one for each name below. On a Mac (Terminal) or Linux:

    openssl rand -base64 48

On Windows (PowerShell 7):

    [Convert]::ToBase64String([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(48))

Run it twice. Each answer is about 64 characters; at least 32 are required.

- `ORDER_TOKEN_SECRET` makes every client's private order link and resume link. It is the most sensitive value
  you have: anyone holding it could make those links. Never change it while a payment is still being processed, and
  know that changing it breaks the day-5 reminder link of drafts already saved (their browser copy keeps working).
- `DAILY_CRON_SECRET` is the password the database uses to wake the daily job (reminders, clean-up, hold checks).

### 8b. Supabase function secrets (the secret keys)

On a computer with Node.js, in a terminal (each line once; replace the values; keep the single quotes):

    npx supabase@3.5.0 login
    npx supabase@3.5.0 secrets set --project-ref <ref> \
      STRIPE_SECRET_KEY='sk_test_…' \
      STRIPE_WEBHOOK_SECRET='whsec_…' \
      RESEND_API_KEY='re_…' \
      EMAIL_FROM='NinthWindow <hello@ninthwindow.app>' \
      OWNER_EMAIL='you@example.com' \
      TURNSTILE_SECRET='…' \
      ANTHROPIC_API_KEY='sk-ant-…' \
      ORDER_TOKEN_SECRET='…' \
      DAILY_CRON_SECRET='…'

Or, with no terminal: Supabase dashboard → **Edge Functions → Secrets → Add new secret**, one name and value at a
time. Either way the result is the same.

| Name | What it is | Where it comes from |
|---|---|---|
| `STRIPE_SECRET_KEY` | Lets the server create payments, holds and captures | Stripe → Developers → API keys (`sk_test_…`, later `sk_live_…`) |
| `STRIPE_WEBHOOK_SECRET` | Proves that a payment message really came from Stripe | Stripe → your webhook endpoint → Signing secret (`whsec_…`) |
| `RESEND_API_KEY` | Sends the emails (saved draft, reminder, order link, card check) | Resend → API Keys (`re_…`) |
| `EMAIL_FROM` | The sender line clients see (not secret, but set here) | You choose, on your verified domain |
| `OWNER_EMAIL` | Where the hourly job emails an owner alert when Pushover cannot be reached (an order it could not finish, a refund to make). Alert kind, order number and plan only | Your own address (not secret, but set here) |
| `PUSHOVER_APP_TOKEN`, `PUSHOVER_USER_KEY` | Send your phone alerts through Pushover (step 12.1). Without them the alert goes to `OWNER_EMAIL` instead | Pushover → your NinthWindow application's API Token, and your own User Key |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | **Optional.** Send order-update texts to clients (step 12.5). Leave them out until Twilio approves your number; without them no text is ever sent | Twilio console home page (Account SID, Auth Token) and your toll-free number, as `+18885550100` |
| `OWNER_USER_ID` | The one account allowed into the owner app: every owner function refuses any other signed-in user. A user id, not secret, but set here | Supabase → Authentication → Users → your row → User UID (step 12.4) |
| `TURNSTILE_SECRET` | Checks the invisible bot test on the server | Cloudflare → Turnstile → your widget → Secret key |
| `ANTHROPIC_API_KEY` | Writes the tidy summary of the client's answers | Anthropic console → API Keys (`sk-ant-…`) |
| `ORDER_TOKEN_SECRET` | Makes the private order and resume links | You make it: `openssl rand -base64 48` |
| `DAILY_CRON_SECRET` | The daily job's password | You make it: `openssl rand -base64 48` |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | The functions' own database access | **Set automatically by Supabase. Do not add them.** |

### 8c. The daily job's two Vault entries

Supabase dashboard → **SQL Editor → New query**. Paste this, put in your `DAILY_CRON_SECRET` (the **same** value as in
8b) and your `<ref>`, and click **Run**:

    select vault.create_secret('<the same DAILY_CRON_SECRET value>', 'cron_secret');
    select vault.create_secret('https://<ref>.supabase.co/functions/v1/daily', 'daily_url');

Then delete that query from the SQL Editor's list, so the secret does not stay in your saved queries. The daily job
runs at 09:17 UTC. Until both entries exist it does nothing. Run this after the first Supabase deploy (step 9), because
that deploy creates the job. To change the secret later, set the function secret again and run
`select vault.update_secret((select id from vault.secrets where name = 'cron_secret'), '<new value>');`

### 8c-2. The hourly job's Vault entry

The hourly job (alerts for briefs coming due, holds ending, stuck orders and refunds; it also retries alerts that did
not reach you) uses the **same** `cron_secret` as the daily job, plus its own address. In the SQL Editor run, with your
`<ref>`:

    select vault.create_secret('https://<ref>.supabase.co/functions/v1/hourly', 'hourly_url');

Delete that query from the SQL Editor's list afterwards. The job runs at minute 41 of every hour; until `hourly_url`
exists it does nothing. Check it with `select public.invoke_hourly();`, then
`select status_code, content from net._http_response order by created desc limit 1;`: `200`.

### 8d. GitHub: variables and secrets for the deploys

Repository **Settings → Secrets and variables → Actions**.

**Variables** tab → **New repository variable**, one each (public values):

| Variable | Value |
|---|---|
| `SUPABASE_PROJECT_REF` | `<ref>` |
| `VITE_SUPABASE_URL` | `https://<ref>.supabase.co` |
| `VITE_FUNCTIONS_URL` | `https://<ref>.supabase.co/functions/v1` |
| `VITE_SUPABASE_ANON_KEY` | the legacy anon key from step 3 |
| `VITE_STRIPE_PUBLISHABLE_KEY` | `pk_test_…` (later `pk_live_…`) |
| `VITE_TURNSTILE_SITE_KEY` | the Turnstile site key |

**Secrets** tab → **New repository secret** (only these two; they are for deploying, not for the website):

| Secret | Value |
|---|---|
| `SUPABASE_ACCESS_TOKEN` | the token from step 3.6 |
| `SUPABASE_DB_PASSWORD` | the database password from step 3.1 |

Never put a Stripe, Resend, Anthropic or Turnstile **secret** in GitHub. And never give a secret a name that starts
with `VITE_`: anything named `VITE_…` is built into the public website.

## 9. First deploy

The deploys run by themselves whenever the work is merged into the `main` branch (only with your go-ahead). The first
time, run them by hand, **Supabase first**:

1. GitHub → **Actions → Deploy Supabase → Run workflow**. It runs the server tests, sets up the database, and deploys
   every function. Wait for the green tick.
2. Now do step 8c (the Vault entries), if you have not yet.
3. **Actions → Deploy client → Run workflow**. It builds two copies of the site:
   - **https://ninthwindow.app/**: the public site.
   - **https://ninthwindow.app/dev/**: your preview with the **Dev tools** panel (notes straight to GitHub issues).
     On your phone it installs as a separate app called "NinthWindow (dev)".
     The Dev tools panel asks once for a GitHub token. Make a **fine-grained** one (GitHub → your picture →
     **Settings → Developer settings → Fine-grained tokens → Generate new token**): repository access **Only
     AMXTH/ninthwindow**, permissions **Issues: Read and write** and nothing else, expiry 90 days. It stays on that
     phone. Use only `/dev/` for notes, and never paste the token anywhere else.
   - The preview uses the same payments and database as the public site: an order paid from `/dev/` is a real order.

After that, whenever both the site and the functions change together (for example the payment step), let both
deploys finish before testing: an old page talking to new functions can refuse a payment with "bad quote" until the
page reloads.

If **Deploy Supabase** goes red, fix the cause (often a missing or mistyped GitHub secret) and click **Re-run all
jobs** before testing anything. It is safe to re-run: migrations that already went in are skipped, and the functions
are simply deployed again. Until it is green, the database may be new while the functions are old.

Both deploys only ever publish from the `main` branch, even when started by hand.

**The first merge into `main`.** It starts CI and both deploys at once. If step 8d is not finished yet, the two deploys
do not fail: they finish with a notice, "deploy skipped: not set: …", naming what is missing, and publish nothing.
Once step 8d is done, run them by hand as above (Supabase first). A deploy started by hand with something still
missing fails with an error that names it.

**Protect `main` (once).** The deploys type-check but do not run the client tests themselves, so ask GitHub to refuse
a merge whose CI is red: GitHub → **Settings → Branches → Add branch ruleset** (or *Add rule*) for `main` → turn on
**Require status checks to pass** and pick the CI checks **test**, **functions** and **db** → Save.

## 10. Owner test session (Stripe still in test mode)

Do this together with your developer (or Claude), on the real site, before you switch Stripe to live. Open the site in
desktop Chrome with **DevTools → Console** open for the CSP checks, and also try it on your phone.

1. **Full order with card 4242.** Begin → answer → add a photo and a link → summary → plan → pay with card
   `4242 4242 4242 4242`, any future expiry date, any CVC, any postcode. You land on "Thank you" and then on your order
   page.
   - Stripe dashboard (test mode) → **Payments**: a $15 payment *Succeeded*, and a hold for the rest *Uncaptured*.
   - Supabase → SQL Editor: `select number, stage, payment_state from orders order by created_at desc limit 1;` shows
     `held` (it passes through `fee_paid` for a second or two first).
   - To try approval before the owner tools exist (Plan 2), move the order to the brief stage by hand:
     `update orders set stage = 'brief' where number = <number>;`. Reload the order page and **Hold to approve**.
     The SQL shows `captured`, and Stripe shows the hold captured.
2. **3-D Secure card `4000 0027 6000 3184`.** Make a second order and pay with this card. Stripe Checkout asks you to
   confirm; click **Complete**. The hold cannot be placed without you, so the SQL shows `hold_failed` and you get a
   "Confirm your payment hold" email. Open the order page → **Confirm your card** → complete the 3-D Secure window →
   within seconds the page and the SQL show `held`.
3. **Turnstile and the security policy.** During steps 1 and 2 the Console must show **no** "Refused to load" /
   "Content-Security-Policy" messages. Note any that appear (exact text). Then decide with your developer whether the
   policy's `style-src 'unsafe-inline'` can be removed (a build without it, run through the same steps, must show no
   blocked styles).
4. **Claude summary.** On the summary screen the cards should be tidy sentences, not your raw answers. In the
   Anthropic console → **Logs** (or **Usage**), the call shows model **`claude-haiku-5-5`**.
5. **Daily job.** In the SQL Editor run `select public.invoke_daily();`, wait 10 seconds, then
   `select status_code, content from net._http_response order by created desc limit 1;`. Expect `200` and a short
   summary of steps with `"ok":true`. A `401` means the Vault `cron_secret` and the `DAILY_CRON_SECRET` function secret
   differ.
   Then the hourly job: `select public.invoke_hourly();`, wait 10 seconds and read the same table. Expect `200`
   and `"ok":true` (see 8c for its Vault entry).
6. **Photo upload into Storage.** After step 1, Supabase → **Storage → uploads** shows the photo under
   `orders/…` (or under `drafts/…` if you stopped before paying). It is a JPEG under 1 MB or so.
7. **Emails arrive.** Check that each of these reached the inbox (not spam):
   - **Save for later** on any question → "Your NinthWindow answers are saved", and its link opens your answers.
   - Step 1 → "We have your order #…", and its link opens the order page.
   - Step 2 → "Confirm your payment hold".
   - The day-5 reminder (optional): with a saved draft, run
     `update drafts set created_at = now() - interval '5 days' where email is not null;` then step 5's
     `select public.invoke_daily();`. → "Your NinthWindow draft expires soon".
8. **Decline.** On a third test order at the brief stage, **Decline → Decline**. Stripe shows the hold *Canceled*; the
   SQL shows `declined` and `released`.
9. **The hold's real end date (`capture_before`).** After step 1, in the SQL Editor:
   `select number, hold_expires_at from orders order by created_at desc limit 1;`. Then Stripe (test mode) →
   **Payments** → the *Uncaptured* hold → its charge: the date shown as "capture before" / "uncaptured payment expires"
   must be the same moment. In Supabase → **Edge Functions → stripe-webhook → Logs**, there must be **no**
   `hold_expiry_fallback` line: that line means Stripe sent no `capture_before` and the page fell back to 7 days.
   Tell your developer if you see one.
10. **Rate limits can't be dodged with a made-up address.** From a terminal, send the same request with a different
    forged address each time, e.g. 35 times:
    `curl -s -o /dev/null -w '%{http_code}\n' -H 'x-forwarded-for: 10.0.0.<n>' -H 'cf-connecting-ip: 10.0.0.<n>' -H 'content-type: application/json' -d '{"sessionId":"cs_test_x"}' https://<ref>.supabase.co/functions/v1/order-link`
    (change `<n>` each time). After about 30 the answer must turn to `429`. If it never does, the functions trust a
    header the caller can set: tell your developer (final review M-7).
11. **The owner alert.** Make a test order whose hold cannot be placed, or simply run in the SQL Editor
    `update orders set payment_state = 'fee_paid', created_at = now() - interval '2 hours' where number = <a test order>;`
    then `select public.invoke_daily();` (it writes the stuck event) and `select public.invoke_hourly();` (it raises the
    alert). Within a minute "Order stuck · #<number>" reaches your phone through Pushover, or `OWNER_EMAIL` if
    Pushover is not set up yet. Put the order back afterwards (or clear all test orders in step 11.4).

Write down anything odd and send it as a Dev tools note from `/dev/`.

## 11. Going live

1. **Stripe:** complete **Activate account** (business details, bank account, and the public business name and statement
   descriptor from step 4.4). Switch from the sandbox to the **live** account and repeat step 4 there: new live keys (`pk_live_…`, `sk_live_…`), and a new live webhook endpoint with the
   **same URL, the same four events and the same API version `2025-03-31.basil`**, which gives a new `whsec_…`.
2. Replace the two Stripe function secrets:

       npx supabase@3.5.0 secrets set --project-ref <ref> STRIPE_SECRET_KEY='sk_live_…' STRIPE_WEBHOOK_SECRET='whsec_…'

3. GitHub → Variables: set `VITE_STRIPE_PUBLISHABLE_KEY` to `pk_live_…`, then **Actions → Deploy client → Run
   workflow**.
4. **Clear the test orders**, so they do not count towards the 20 founding-price orders. In the SQL Editor:

       begin;
       delete from order_events;
       delete from orders;
       delete from stripe_events;
       delete from drafts;
       delete from visits;
       update settings set paid_orders_count = 0 where id = 1;
       alter sequence orders_number_seq restart with 1001;
       commit;

   Then Storage → **uploads** and **briefs**: delete the test folders.
5. Optional: place one real order yourself, decline it (the hold is released), and refund the $15 fee in Stripe →
   Payments → Refund.
6. From now on **`/dev/` takes real money too**: an order paid on the preview is a real charge and uses up one of the
   20 founding-price slots. Use `/dev/` for notes, not for test payments.

The site is live.

---

## 12. Business app: phone alerts and uptime

Five small jobs (the last one optional), about an hour in all. Do 12.1 first, because 12.2 uses it. Step 8c-2 (the hourly job's Vault
entry) belongs here too: do it before 12.2 so the alerts have somewhere to come from.

### 12.1 Pushover: alerts on your phone

Pushover is a small app that turns the server's messages into loud phone alerts. It costs a **one-off $4.99 per
platform** (one for iPhone/iPad, or one for Android) with a 30-day free trial and no subscription. Source:
pushover.net/pricing. Check the price on that page when you buy, as it can change.

1. Install **Pushover** on your phone and make an account at pushover.net. Your **User Key** is shown on the front page
   after you log in (a 30-character code). Copy it into your private note.
2. On pushover.net scroll to **Your Applications** → **Create an Application/API Token**. Name: `NinthWindow`. Leave the
   rest, tick the box, **Create Application**. Copy the **API Token** into your note.
3. Set the two function secrets (the same way as step 8b, in a terminal):

       npx supabase@3.5.0 secrets set --project-ref <ref> PUSHOVER_APP_TOKEN='<the API Token>' PUSHOVER_USER_KEY='<your User Key>'

4. Check it: run `select public.invoke_hourly();` or place a test order (step 10). If no alert arrives within a minute,
   the email to `OWNER_EMAIL` is your fallback; tell your developer.

Never paste these two values into GitHub, a chat or an email.

### 12.2 Uptime checker: UptimeRobot, free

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
   Paste your Pushover **User Key** from 12.1. When you add Pushover, make sure you can choose Emergency priority for
   "down" alerts. If you can't, stop and tell Claude: we'll switch to the fallback checker.
   Under priority, choose **Emergency** (the loud alert that repeats until you
   tap it) for "down". If the list also asks about "up" (back online), choose **Normal**: a quiet "all clear". If you
   are asked for a retry time and an expiry, use 60 seconds and 1 hour. Save, then press **Send test notification**: your
   phone must ring.
3. **+ New monitor** (button at top left), for each row of the table above:
   - Monitor type: **HTTP(s)**
   - HTTP method: **GET** (or **HEAD**: the health address answers both)
   - Friendly name: the name in the table
   - URL: the address in the table
   - Monitoring interval: **5 minutes** (the free plan's setting)
   - Alert contacts: tick **Pushover** (untick email if you do not want both)
   - **Create monitor**
4. Check each monitor shows a green **Up** after a few minutes. The health address should show `{"ok":true}` if you open
   it in a browser.
5. Try it once: edit the *server* monitor's URL to `.../functions/v1/health-x`, wait up to 10 minutes
   for the emergency alert, then change it back and wait for the all-clear.

**If UptimeRobot has no Emergency choice** for Pushover on the free plan (the screens change), tell your developer
before moving on. The fallback is UptimeObserver (uptimeobserver.com), which offers Pushover Emergency alerts with a
5-minute free plan; the same three addresses apply.

The health address also keeps the free database from going to sleep.

### 12.3 Gmail: a label for client mail

Replies from clients arrive at `team@ninthwindow.app`. This puts a label on them so you can find them in one click.

1. In Gmail click the gear → **See all settings** → **Filters and Blocked Addresses** → **Create a new filter**.
2. In **To**, type `team@ninthwindow.app`. Click **Create filter**.
3. Tick **Apply the label** → **New label…** → name it `NinthWindow · client mail` (with the dot between the words) →
   **Create**. Also tick **Never send it to Spam**. Click **Create filter**.
4. Check it: send yourself a test email from another address to `team@ninthwindow.app`. It appears in the new label
   in the left-hand list.

If the label does not show in the list, hover over **More** in the left-hand list, find the label and click **Show**.

### 12.4 The owner account: sign-in to the business app

Only your account may use the owner app. Supabase Auth holds the account; nobody can sign up for it.

1. In Supabase → **Authentication** → **Users** → **Add user** → **Send invitation**. Use the same address as `OWNER_EMAIL`.
   Open the invitation email and follow it to set up the account.
2. Back in **Users**, click your row and copy **User UID** (a long id with dashes).
3. Save it as a function secret. In a terminal on your computer:
   `supabase secrets set OWNER_USER_ID='<the User UID>'`
   Until this is set, every owner function answers with an error and nobody gets in.
4. **Authentication** → **URL Configuration** → **Redirect URLs** → **Add URL** → `https://ninthwindow.app/floor/` → **Save**.
   The recovery email link lands there.
5. **Authentication** → **Sign In / Providers** (or **Settings**) → turn on **Passkeys** (beta). If the switch is not there,
   tell your developer; the email link still works meanwhile.
   Passkeys are a beta, so the exact screen and field names may differ from what is written here. Check them on screen.
   Beside the switch, set the passkey site settings to:
   - **Relying party ID** (also shown as the **site** or **domain**): `ninthwindow.app`
   - **Origin** (the allowed origin): `https://ninthwindow.app`

   A passkey only works on the address it was made for, so the ID has no `https://` and no path, and the origin has no
   trailing slash. If a field is missing or named differently, tell your developer rather than guessing.
6. Also in **Authentication**, make sure **Allow new users to sign up** is off, so the invitation is the only way in.
7. Check it after the owner app is deployed: open `https://ninthwindow.app/floor/`, ask for the sign-in link, and open it from
   your email. If you lose your passkey, the same email link signs you in again.

### 12.5 Twilio: optional text updates to clients (leave off until approved)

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

### 12.6 After the first deploy of the business app

Three small checks, once.

1. **Add the Dev tools GitHub token as a key date.** The Floor reminds you of keys from 5 days before they expire. The
   Supabase token and the Anthropic key are already listed; the Dev tools GitHub token (step 9, 90 days) is not, because
   only you know the day you made it. Open the business app → gear (**Settings**) → **Key dates** → **Add a key date**:
   - **Name:** `Dev tools GitHub token`
   - **Expires on:** the expiry date GitHub showed when you made the token (GitHub → your picture → **Settings →
     Developer settings → Fine-grained tokens** lists it)
   - **Doc link:** `setup.md §9`

   When it is due, make a new token the same way (step 9), paste it into the Dev tools panel on `/dev/` (and the business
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
