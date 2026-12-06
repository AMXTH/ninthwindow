# NinthWindow V1 · Plan 1: Foundation + Client Site — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A stranger opens `ninthwindow.app`, answers the questions, uploads references, reviews and fixes a Claude-written summary, picks a plan, pays the brief fee with the rest held on their card, and lands on a private order page where they can read, approve or decline the brief.

**Architecture:** A monorepo with a shared TypeScript domain package, a Supabase back end (Postgres, private Storage, Deno edge functions, pg_cron), and a React installable web app on GitHub Pages. Clients never touch the database directly. Every client call goes through an edge function that checks a bot token, a rate limit and, for orders, a hashed private token. Stripe's hosted Checkout takes the card, the $15/$19 fee is charged at once, and the rest is an off-session authorization hold on the saved card.

**Tech Stack:** TypeScript, React 18, Vite, Zustand, vite-plugin-pwa, Vitest, Playwright · Supabase (Postgres 15, RLS, Storage, Edge Functions/Deno, pg_cron, CLI for local) · Stripe (Checkout, PaymentIntents, webhooks) · Claude API (`claude-haiku-5-5`) · Resend (email) · Cloudflare Turnstile (bot check) · GitHub Actions + Pages.

**Spec:** NinthWindow: design brief — https://claude.ai/artifact/Vt2qDtHP4eDC8B2zVHogdn (client-side flow, security, data formats) and NinthWindow: business plan — https://claude.ai/artifact/LjrsMSqjHEteSjLMFs1sJk (prices). Copy both into `docs/spec/` in Task 1 so they travel with the repo.

**Later plans:** 2 Business app · 3 `/studio` mod + usage meter · 4 Money, Insights, Shelf, Plan, Upgrade Advisor.

## Global Constraints

- Repo `AMXTH/ninthwindow` (public: Pages needs it, and **no secret ever lives in the repo**). Layout: `packages/shared`, `apps/client`, `supabase/`, `docs/`.
- Client site served at `https://ninthwindow.app` (GitHub Pages, custom domain, HTTPS enforced). Hash routing.
- Prices in **cents**, from `settings`: founding fee 1500, plans `starter` 4900, `two_weeks` 9900, `thirty_days` 14900. Standard fee 1900, plans 7900 / 14900 / 19900. Founding applies while `paid_orders_count < 20`. The 20th paid order is the last at founding prices.
- The brief fee is **credited**: hold amount = plan price − fee paid.
- Brief promise: **72 hours**. Drafts: reminder email on **day 5**, deleted on **day 7**. Summary rewrite rounds: **max 3**.
- Uploads: max **10 files**, **10 MB** each before processing. Images are resized client-side to **1600 px** long edge, re-encoded to JPEG at quality 0.85 (this strips EXIF/GPS). Links are allowed as text references. Other file types are refused.
- Order tokens: 32 random bytes, base64url, **only the SHA-256 hash is stored**. Draft resume tokens are the same. Tokens never appear in logs.
- No table is readable or writable by `anon`. Client-facing access is only through edge functions using the service role after validation. (Owner RLS policies arrive in Plan 2.)
- Secret keys (Stripe, Anthropic, Resend, Turnstile secret) live only in Supabase function secrets. The client bundle gets only the Supabase URL, the publishable anon key, the Turnstile site key and the Stripe publishable key.
- Every Stripe webhook is verified by signature, and processing is idempotent on `event.id`.
- Look: NinthWindow tokens — background `#eef0f2`, card `#ffffff`, ink `#141518`, accent `#3ccf9a`, flag `#ffcf4a`. Urbanist (headings) + Inter (text). Tactile-gadget-ui pads float with soft shadows and no device shells. Match the approved mockups in the brief.
- Phone first: 360×640 and 640×360 with no sideways scroll, 44 px targets, and ghost clicks swallowed after pointerdown actions.
- The Dev tools panel (app-dev-harness) ships **only when `VITE_DEVTOOLS=1`**, never in the public production build.
- When implementing any Claude call, read the `claude-api` skill first.
- Keep `docs/decisions.md` updated with every call made on the owner's behalf.

## Review Focus

1. **The hold fails after the fee is charged** (card declined, 3-D Secure needed, insufficient funds): the order still exists, is marked `hold_failed`, and the client gets an email plus a "Confirm your card" button on the order page. Nothing proceeds silently. → test in Task 7.
2. **Stripe webhooks arrive twice or out of order:** exactly one order and one hold are created. → test in Task 7.
3. **The client loses the tab or signal mid-questionnaire:** answers survive locally and on reload the client resumes at the same question. → test in Task 11.
4. **The Claude summary call fails, times out or returns malformed JSON:** the client gets cards built from their raw answers, can still continue, and no rewrite round is used up. → test in Task 6.
5. **Odd uploads** (HEIC, a 40 MB photo, a PDF, an image with GPS data): HEIC or oversized images are converted or refused with a clear message, and stored images never carry EXIF. → test in Task 5.

---

### Task 1: Monorepo scaffold, CI and decisions file

**Files:**
- Create: `package.json` (npm workspaces: `packages/*`, `apps/*`), `tsconfig.base.json`, `.github/workflows/ci.yml`, `.gitignore`, `.env.example`, `docs/decisions.md`, `docs/spec/design-brief.html`, `docs/spec/business-plan.html`, `docs/superpowers/plans/` (move this plan here)
- Create: `packages/shared/package.json`, `packages/shared/src/index.ts`, `packages/shared/vitest.config.ts`

- [ ] **Step 1:** Create the repo `AMXTH/ninthwindow` (public, owner action: one click in GitHub). Clone it and add the files above. Export the two spec pages with `read_artifact` and save them under `docs/spec/`.
- [ ] **Step 2:** In CI, `npm ci`, then `npm run typecheck`, then `npm test -w packages/shared`, then `npm test -w apps/client` (the client is added in Task 10; gate that line with `--if-present`).
- [ ] **Step 3:** In `docs/decisions.md`, seed the calls already made: public repo with no secrets; two PaymentIntents for fee and hold; tokens stored hashed; Dev tools only in dev builds; 3 rewrite rounds; draft day 5/7.
- [ ] **Step 4:** Run `npm ci && npm run typecheck`. Expected: exit 0.
- [ ] **Step 5:** Commit `chore: scaffold NinthWindow monorepo`.

### Task 2: Shared domain — pricing, questions, summary types, tokens

**Files:**
- Create: `packages/shared/src/pricing.ts`, `questions.ts`, `summary.ts`, `tokens.ts`, `types.ts`
- Test: `packages/shared/src/*.test.ts`

**Interfaces (Produces):**
- `type PlanId = 'starter' | 'two_weeks' | 'thirty_days'`
- `type PriceTable = { fee: number; plans: Record<PlanId, number> }` (cents)
- `quote(plan: PlanId, paidOrdersCount: number, s: { founding: PriceTable; standard: PriceTable; foundingLimit: number }): { tier: 'founding'|'standard'; fee: number; total: number; hold: number }`
- `type Question = { id: string; kind: 'text'|'longtext'|'choice'|'multi'; prompt: string; help?: string; options?: string[]; showIf?: (a: Answers) => boolean }`, `type Answers = Record<string, string | string[]>`
- `QUESTIONS: Question[]` and `visibleQuestions(a: Answers): Question[]`
- `type SummaryCard = { key: string; title: string; text: string; flagged: boolean; note: string }`
- `cardsFromAnswers(a: Answers): SummaryCard[]` (the fallback used when Claude fails)
- `newToken(): string` (base64url, 32 bytes, via `crypto.getRandomValues`) and `hashToken(t: string): Promise<string>` (hex SHA-256)

- [ ] **Step 1: Write the failing tests**

```ts
test('founding prices up to and including the 20th paid order', () => {
  const s = DEFAULT_PRICES; // founding {1500; 4900/9900/14900}, standard {1900; 7900/14900/19900}, limit 20
  expect(quote('starter', 0, s)).toEqual({ tier: 'founding', fee: 1500, total: 4900, hold: 3400 });
  expect(quote('thirty_days', 19, s)).toEqual({ tier: 'founding', fee: 1500, total: 14900, hold: 13400 });
  expect(quote('two_weeks', 20, s)).toEqual({ tier: 'standard', fee: 1900, total: 14900, hold: 13000 });
});
test('branching hides follow-ups until their trigger', () => {
  expect(visibleQuestions({}).map(q => q.id)).not.toContain('data_sync_detail');
  expect(visibleQuestions({ remembers: 'yes' }).map(q => q.id)).toContain('remembers_what');
});
test('fallback cards cover every answered question and none flagged', () => {
  const cards = cardsFromAnswers({ purpose: 'Water my plants', look: 'Calm greens' });
  expect(cards.map(c => c.key)).toEqual(['purpose', 'look']);
  expect(cards.every(c => !c.flagged && c.note === '')).toBe(true);
});
test('tokens are 43 chars base64url and hash deterministically', async () => {
  const t = newToken();
  expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(await hashToken(t)).toBe(await hashToken(t));
  expect(await hashToken(t)).toMatch(/^[0-9a-f]{64}$/);
});
```

- [ ] **Step 2:** Run `npm test -w packages/shared`. Expected: FAIL, modules missing.
- [ ] **Step 3:** Implement. `DEFAULT_PRICES` holds the Global Constraints values. Draft `QUESTIONS` as about 12 entries, written in plain, warm language, covering: purpose, who uses it, how often, main screen, what it remembers (+ `remembers_what`), reminders or notifications, look and feel, must-haves, nice-to-haves, anything else. Add a `// OWNER REVIEW` comment at the top: the owner approves the wording before launch.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(shared): pricing, questions, summary cards, tokens`.

### Task 3: Database schema and lockdown

**Files:**
- Create: `supabase/config.toml` (`supabase init`), `supabase/migrations/0001_core.sql`, `supabase/tests/0001_core.test.sql` (pgTAP)

**Interfaces (Produces):** tables
- `settings(id int pk default 1, prices jsonb, founding_limit int default 20, brief_hours int default 72, draft_days int default 7, paid_orders_count int default 0)`
- `drafts(id uuid pk, resume_hash text unique, email text null, answers jsonb, uploads jsonb default '[]', summary jsonb null, rewrite_rounds int default 0, plan text null, source text null, created_at, updated_at, reminded_at null, expires_at)`
- `orders(id uuid pk, number serial unique, token_hash text unique, client_email text, first_name text, plan text, tier text, fee_cents int, total_cents int, hold_cents int, stage text check in ('submitted','brief','approved','building','testing','delivered','complete','declined'), payment_state text check in ('fee_paid','hold_pending','held','hold_failed','captured','released','hold_expired'), stripe_customer text, fee_intent text, hold_intent text, hold_expires_at timestamptz, summary jsonb, uploads jsonb, brief_path text null, source text, created_at, approved_at null)`
- `order_events(id bigserial, order_id uuid, kind text, detail jsonb, at timestamptz default now())` (the audit log)
- `stripe_events(id text pk, type text, received_at timestamptz default now())`
- `rate_hits(key text, window_start timestamptz, count int, pk(key, window_start))`
- `visits(id bigserial, kind text check in ('open','start','save','summary','checkout','paid'), source text, at timestamptz default now())`: anonymous funnel counts for the Visits screen and Insights (Plan 4). No IP, email or token is stored.
- SQL function `next_tier()` returns `'founding'|'standard'` from `paid_orders_count < founding_limit`. `claim_paid_order()` increments `paid_orders_count` atomically and returns the new value.
- Storage bucket `uploads` (private) and bucket `briefs` (private).

- [ ] **Step 1: Write the failing pgTAP tests**

```sql
select plan(6);
select ok((select relrowsecurity from pg_class where relname='orders'), 'RLS on orders');
select ok((select relrowsecurity from pg_class where relname='drafts'), 'RLS on drafts');
set role anon;
select throws_ok('select * from orders', '42501', null, 'anon cannot read orders');
select throws_ok($$insert into drafts(answers) values ('{}')$$, '42501', null, 'anon cannot write drafts');
reset role;
select is((select public from storage.buckets where id='uploads'), false, 'uploads bucket private');
select is((select claim_paid_order()), 1, 'first paid order claims 1');
select * from finish();
```

- [ ] **Step 2:** Run `supabase start && supabase test db`. Expected: FAIL.
- [ ] **Step 3:** Write the migration: enable RLS on every table with no policies (deny all), `revoke all on all tables in schema public from anon, authenticated`, create the buckets with `public=false`, and seed the `settings` row with the Global Constraints prices.
- [ ] **Step 4:** Run `supabase db reset && supabase test db`. Expected: PASS 6/6.
- [ ] **Step 5:** Commit `feat(db): core schema, RLS lockdown, buckets`.

### Task 4: Edge function toolkit and draft save/resume

**Files:**
- Create: `supabase/functions/_shared/http.ts`, `guard.ts`, `db.ts`, `email.ts`
- Create: `supabase/functions/draft-save/index.ts`, `supabase/functions/draft-resume/index.ts`
- Test: `supabase/functions/_shared/guard.test.ts`, `supabase/functions/draft-save/index.test.ts`

**Interfaces (Produces):**
- `json(body: unknown, status?: number): Response` with CORS for `https://ninthwindow.app` and `http://localhost:5173` only
- `verifyTurnstile(token: string, ip: string, fetchFn?: typeof fetch): Promise<boolean>`
- `rateLimit(key: string, max: number, windowSec: number): Promise<boolean>` (counts in `rate_hits`)
- `sendEmail(to: string, template: 'draft_saved'|'draft_reminder'|'order_received'|'order_moved'|'hold_confirm', vars: Record<string,string>, fetchFn?): Promise<void>` via the Resend API. Templates are plain text plus simple HTML in NinthWindow style.
- POST `draft-save` `{ turnstile, resumeToken?, email?, answers, uploads, summary?, plan?, source? }` → `{ resumeToken, expiresAt }`. It creates or updates, sets `expires_at = now() + 7 days` on create, and emails a resume link `https://ninthwindow.app/#resume-<token>` the first time an email is given.
- POST `draft-resume` `{ resumeToken }` → `{ answers, uploads, summary, plan, expiresAt }` or 404.
- POST `track` `{ kind, source? }` → 204. It inserts one `visits` row, is rate-limited to 60 a minute per IP, and needs no Turnstile. The client calls it on Home open, Begin, Save, Summary and Checkout. The webhook records `paid`.

- [ ] **Step 1: Write the failing tests** with Deno.test and injected fetch and DB fakes:
  - `rateLimit` allows 20 saves a minute per IP and refuses the 21st.
  - `draft-save` with an invalid Turnstile token returns 403 and writes nothing.
  - a second save with the same resume token updates the row rather than creating a new one.
  - `draft-resume` with an unknown token returns 404, and with an expired token returns 410.
- [ ] **Step 2:** Run `deno test supabase/functions`. Expected: FAIL.
- [ ] **Step 3:** Implement. Store only `hashToken(resumeToken)`. Never log the request body.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(fn): guard toolkit, draft save/resume`.

### Task 5: Reference uploads

**Files:**
- Create: `apps/client/src/lib/images.ts` (the client half; the app skeleton comes in Task 10, so this file can land first with its own test), `supabase/functions/upload-url/index.ts`
- Test: `apps/client/src/lib/images.test.ts`, `supabase/functions/upload-url/index.test.ts`

**Interfaces (Produces):**
- `prepareImage(file: File): Promise<{ blob: Blob; width: number; height: number } | { error: 'type'|'size'|'decode' }>`. It accepts `image/jpeg|png|webp|heic|heif`. Files over 10 MB return `size`. It decodes with `createImageBitmap` (HEIC: use the browser's decode where supported, otherwise return `decode` with the message "Please share it as a JPEG or screenshot"), draws to a canvas with a 1600 px long edge, and exports as `image/jpeg` at 0.85.
- POST `upload-url` `{ turnstile, resumeToken, count }` → `{ urls: { path, signedUrl }[] }`, at most 10 per draft. Paths look like `drafts/<draftId>/<n>.jpg`, and signed upload URLs expire after 10 minutes.

- [ ] **Step 1: Write the failing tests:** a 3000×2000 PNG comes back 1600×1067 as JPEG. A `.pdf` gives `{error:'type'}`. A 40 MB file gives `{error:'size'}`. The output has no EXIF: its first bytes contain no `Exif` APP1 marker. `upload-url` refuses an 11th file with 409.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat: safe reference uploads`.

### Task 6: Claude summary and rewrite

**Files:**
- Create: `supabase/functions/summarize/index.ts`, `supabase/functions/_shared/claude.ts`
- Test: `supabase/functions/summarize/index.test.ts`

**Interfaces (Produces):**
- `callClaude(system: string, user: string, schema: object, fetchFn?): Promise<unknown>`. It uses model `claude-haiku-5-5`, forces structured output through a single tool whose input schema is the card list, and times out after 20 s.
- POST `summarize` `{ turnstile, resumeToken, mode: 'initial'|'rewrite' }` → `{ cards: SummaryCard[], roundsLeft: number, fallback: boolean }`.
  - `initial` turns all answers into cards.
  - `rewrite` sends only the flagged cards with their notes and returns replacements for those keys only. Unflagged cards come back byte-identical.
  - The rules in the system prompt: use only the client's words, invent no features, and write in plain friendly language.

- [ ] **Step 1: Write the failing tests:**
  - A valid tool response gives cards, `fallback:false`, and `roundsLeft:3` after the initial call.
  - A rewrite with 1 flagged card changes only that card, and `rewrite_rounds` goes from 0 to 1.
  - A 4th rewrite returns 429 `{error:'no_rounds'}`.
  - A Claude 500, a timeout or malformed JSON gives `cardsFromAnswers(answers)`, `fallback:true`, and `rewrite_rounds` stays unchanged.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Save the cards to `drafts.summary`.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(fn): Claude summary with flagged rewrites and fallback`.

### Task 7: Checkout, webhook, order creation

**Files:**
- Create: `supabase/functions/checkout/index.ts`, `supabase/functions/stripe-webhook/index.ts`, `supabase/functions/_shared/stripe.ts`
- Test: `supabase/functions/stripe-webhook/index.test.ts`, `supabase/functions/checkout/index.test.ts`

**Interfaces (Produces):**
- POST `checkout` `{ turnstile, resumeToken, plan, email, firstName }` → `{ url }` (Stripe-hosted). It reads `quote(plan, paid_orders_count)` and creates a Checkout Session with `mode:'payment'`, one line item of the fee ("NinthWindow brief fee — credited to your plan"), `customer_creation:'always'`, `payment_intent_data.setup_future_usage:'off_session'`, `metadata:{ draftId, plan, tier, total, hold }`. Success URL: `https://ninthwindow.app/#paid`. Cancel URL: `#plan`.
- POST `stripe-webhook` (no Turnstile; Stripe signature only). It records `stripe_events.id` first and returns 200 at once if that id was already seen. It handles:
  - `checkout.session.completed`: a transaction that creates the order from the draft (copies summary, uploads, plan and source), calls `claim_paid_order()`, creates the order token, deletes the draft, and moves its uploads to `orders/<orderId>/`. It then creates a PaymentIntent for `hold` with `capture_method:'manual'`, `off_session:true`, `confirm:true` and the saved payment method. Success means `payment_state='held'`, `hold_expires_at = now()+7d`, and an `order_received` email carrying the order link `https://ninthwindow.app/#order-<token>`. If it requires action or is declined, the result is `hold_failed`, plus the `order_received` email and the `hold_confirm` email.
  - `payment_intent.canceled` for a hold: `hold_expired` if it wasn't released by us.
  - Every state change writes an `order_events` row.
- POST `hold-confirm` `{ orderToken }` → `{ clientSecret }`, so the order page can finish 3-D Secure with Stripe.js.

- [ ] **Step 1: Write the failing tests** using signed fixture events (Stripe's test signing helper) and a fake Stripe client:
  - A bad signature gives 400 and nothing is written.
  - The same `checkout.session.completed` delivered twice creates 1 order, 1 hold and 1 email.
  - A hold that comes back `requires_action` leaves the order present with `payment_state='hold_failed'` and sends a `hold_confirm` email.
  - The 21st paid order is created with `tier='standard'` even if the client's quote said founding. Use the tier from the metadata, and do the fee/hold sums from `quote` at checkout time. Record any mismatch in `order_events`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(fn): checkout, idempotent webhook, fee + hold`.

### Task 8: Order page functions — view, brief, approve, decline

**Files:**
- Create: `supabase/functions/order-view/index.ts`, `order-approve/index.ts`, `order-decline/index.ts`
- Test: one `index.test.ts` beside each

**Interfaces (Produces):**
- POST `order-view` `{ orderToken }` → `{ number, firstName, stage, paymentState, plan, feeCents, holdCents, holdExpiresAt, summary, briefUrl? }`. `briefUrl` is a 10-minute signed URL when `brief_path` is set. Unknown token gives 404. It returns no email, Stripe ids or other orders.
- POST `order-approve` `{ orderToken }`: only allowed when `stage='brief' && payment_state='held'`. It captures the hold, then sets `stage='approved'`, `payment_state='captured'` and `approved_at`. A capture failure gives 402 and no stage change.
- POST `order-decline` `{ orderToken }`: only allowed from `stage='brief'`. It cancels the hold, then sets `stage='declined'` and `payment_state='released'`.
- Rate limit: 30 calls a minute per token. The brief upload itself comes in Plan 2. For testing, seed `brief_path` directly.

- [ ] **Step 1: Write the failing tests:**
  - The view response's keys are exactly the list above.
  - Approve when the stage is `submitted` gives 409.
  - Approve twice: the second call gives 409 and Stripe capture is called once.
  - Decline then approve: the approve gives 409.
  - A capture error gives 402 and the stage stays `brief`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(fn): order view/approve/decline`.

### Task 9: Scheduled jobs — draft reminders and expiry, hold watch

**Files:**
- Create: `supabase/functions/daily/index.ts`, `supabase/migrations/0002_cron.sql`
- Test: `supabase/functions/daily/index.test.ts`

**Interfaces (Produces):** `daily` runs at 09:17 UTC through pg_cron calling the function with a shared secret header. It:
1. emails a `draft_reminder` once to drafts with an email, older than 5 days and `reminded_at is null`;
2. deletes drafts past `expires_at` and their `drafts/<id>/` uploads;
3. writes an `order_events` row `hold_expiring` for held orders within 24 h of `hold_expires_at` still in `stage in ('submitted','brief')` (Plan 2 surfaces it on the Floor);
4. calls a cheap `select 1` so the free project never sleeps.

- [ ] **Step 1: Write the failing tests:**
  - A 5.5-day-old draft with an email gets one reminder, and a second run sends none.
  - An 8-day-old draft and its 2 files are deleted.
  - A draft with no email is never emailed.
  - A held order expiring in 20 h gets one `hold_expiring` event per day.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(fn): daily reminders, expiry, hold watch`.

### Task 10: Client app shell — PWA, theme, primitives, Dev tools

**Files:**
- Create: `apps/client/` (Vite React TS), `src/main.tsx`, `src/router.ts`, `src/api.ts`, `src/state.ts`, `src/theme.css`, `src/ui/{Key,Pill,Card,Belt,HoldButton,Progress}.tsx`, `src/devtools/*` (ported from app-dev-harness `assets/devtools/`), `src/screens/Placeholder.tsx`, `public/icons/*` (line-cube icon on a dark tile, Pearl cube as the hero)
- Test: `src/router.test.ts`, `src/ui/HoldButton.test.tsx`

**Interfaces (Produces):**
- Routes (hash): `#home`, `#q-<questionId>`, `#refs`, `#summary`, `#plan`, `#paid`, `#order-<token>`, `#resume-<token>`. Unknown routes go to `#home`. Widget-app links `#start-<app>` (e.g. `#start-eight-windows`) skip Home, go to the first question and set `source`.
- `api` methods that wrap each Task 4–8 function: `saveDraft`, `resumeDraft`, `uploadUrls`, `summarize`, `checkout`, `viewOrder`, `approveOrder`, `declineOrder`, `holdConfirm`. Each adds a Turnstile token where required.
- `useFlow` (Zustand, persisted to `localStorage` key `nw-flow`): `{ resumeToken, answers, uploads, summary, roundsLeft, plan, email, firstName, set*() }`.
- `HoldButton({ label, ms = 900, onHold })`: a ring fills while pressed, and `onHold` fires once.
- `Belt({ stage })`: the line-art belt with 5 stage lights, as in the approved order-page mockup.
- The Dev tools panel is mounted only `if (import.meta.env.VITE_DEVTOOLS === '1')`. `REPO = 'AMXTH/ninthwindow'`.

- [ ] **Step 1: Write the failing tests:** `parseRoute('#order-abc')` gives `{name:'order', token:'abc'}`. `parseRoute('#nonsense')` gives home. Releasing `HoldButton` early never fires `onHold`, and holding it 900 ms fires it exactly once.
- [ ] **Step 2:** Run `npm test -w apps/client`. Expected: FAIL.
- [ ] **Step 3:** Implement. vite-plugin-pwa uses manifest name "NinthWindow", theme `#eef0f2`, and the icons above.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(client): PWA shell, theme, primitives, dev tools`.

### Task 11: Home, questions, references, save for later

**Files:**
- Create: `src/screens/Home.tsx`, `Question.tsx`, `References.tsx`, `SaveSheet.tsx`, `src/art/Factory.tsx` (line-art factory cartoon)
- Test: `src/screens/Question.test.tsx`, `apps/client/e2e/flow.spec.ts`

**Behaviour:**
- **Home:** the factory cartoon, one line ("Your own app, made for you."), and a **Begin** pill.
- **Question:** one per screen, with a progress belt along the top and Back/Next keys. Answers save to `useFlow` on every keystroke (debounced 400 ms) and to the server on Next. **SaveSheet** asks for an email and shows "We'll keep this for 7 days."
- **References:** add photos (through `prepareImage`, then a signed upload), or a link with a note. It shows thumbnails, with remove on a hold.

- [ ] **Step 1: Write the failing tests:**
  - Unit: answering `remembers: yes` makes the next question `remembers_what`.
  - e2e (Playwright with mocked functions): answer 3 questions, reload, land on question 4 with answers 1–3 intact.
  - e2e: `#resume-<token>` restores the answers from the mocked `resumeDraft`.
  - e2e: offline on Next (`route.abort`) keeps the answer locally, shows "Saved on this phone — we'll sync when you're back", and lets the client continue.
- [ ] **Step 2:** Run `npx playwright test e2e/flow.spec.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(client): questions, references, save for later`.

### Task 12: Summary review, plan, pay

**Files:**
- Create: `src/screens/Summary.tsx`, `Plan.tsx`, `Paid.tsx`, `src/ui/PlanDial.tsx`
- Test: `apps/client/e2e/summary-pay.spec.ts`, `src/ui/PlanDial.test.tsx`

**Behaviour:**
- **Summary:** matches the approved mockup. Each card has a ✓ key and a ✎ key, and ✎ opens a note box. **Rewrite flagged · n** is disabled when n=0 or `roundsLeft=0`. Returned cards glow mint for 1.2 s. The line under it reads "n rewrites left · Save for later". When `fallback`, it shows "We couldn't tidy this automatically — your answers are below; edit any card." and lets the client edit card text directly.
- **Plan:** a tactile **PlanDial** with 3 detents: Starter, 2 weeks, 30 days. It shows `quote()` live with the tier badge ("Founding price"). The breakdown reads "Today: $15 brief fee (credited) · Held, not charged: $34 · Brief within 72 hours". It asks for first name and email, then **Continue to secure payment →**, which goes to `checkout().url`.
- **Paid:** "Thank you, {firstName}. Your order link is in your inbox." It shows a spinner until the link arrives, then **Open my order page**. The order token comes in the email only, so this screen tells them to check their inbox and offers "resend".

- [ ] **Step 1: Write the failing tests:**
  - The dial moves by ArrowRight and pointer drag, and `aria-valuenow` steps 0→1→2.
  - e2e: flag 1 card and add a note, rewrite, and the line reads "2 rewrites left" with only that card changed.
  - e2e: when summarize returns `fallback:true`, Continue still works and cards are editable.
  - e2e: Continue sends `checkout` with `{plan:'two_weeks', email, firstName}` and navigates to the mocked Stripe URL.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(client): summary review, plan dial, checkout`.

### Task 13: Order page

**Files:**
- Create: `src/screens/Order.tsx`
- Test: `apps/client/e2e/order.spec.ts`

**Behaviour:** matches the approved mockup. Order number and first name, then the **Belt**, then a stage card:
- `submitted`: "Your brief is being written — by {created + 72h}".
- `brief`: **Read the brief** (opens `briefUrl`), Paid today / Held on card / Hold ends, then **Decline** and **Hold to approve**.
- `approved` and later: "We're building your app."
- `declined`: "You keep your brief. Thanks for trying NinthWindow."

When `paymentState='hold_failed'`, a **Confirm your card** pill finishes `holdConfirm` with Stripe.js `confirmCardPayment`. The page polls `order-view` every 60 s while visible. It never shows the email or token.

- [ ] **Step 1: Write the failing tests:** for each of the 4 stages, the right card renders. Hold-to-approve calls `approveOrder` once and the belt advances to Building. A 402 shows "Your card couldn't be charged — confirm your card" and the stage stays. `hold_failed` shows Confirm your card. A 404 token shows "This link isn't valid."
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(client): order page`.

### Task 14: Smoke tests, deploy, and owner setup guide

**Files:**
- Create: `apps/client/e2e/smoke.spec.ts`, `.github/workflows/deploy-client.yml`, `.github/workflows/deploy-supabase.yml`, `docs/setup.md`, `apps/client/public/CNAME` (`ninthwindow.app`)
- Modify: `docs/decisions.md`

- [ ] **Step 1: Write the smoke test:** at 360×640 and 640×360, visit every route with mocked functions, press each screen's main control, and assert no page errors and `scrollWidth <= innerWidth`.
- [ ] **Step 2:** Run `npx playwright test e2e/smoke.spec.ts --trace off`. Expected: PASS for 2 viewports × 9 routes.
- [ ] **Step 3:** Write the deploy workflows: client to Pages on push to `main` (production build without devtools); a preview build with `VITE_DEVTOOLS=1` to `/dev/`; Supabase `db push` + `functions deploy` using the `SUPABASE_ACCESS_TOKEN` repo secret.
- [ ] **Step 4:** Write `docs/setup.md` in plain words: creating the Supabase project, Stripe account (test mode first), Resend (verify domain `ninthwindow.app`), Turnstile site, Anthropic API key, where each secret goes (`supabase secrets set …`), the Stripe webhook endpoint and events (`checkout.session.completed`, `payment_intent.canceled`), the GoDaddy DNS records for Pages (4 A records + `www` CNAME) and for Resend (SPF, DKIM, DMARC `p=quarantine`), and the two Pages clicks.
- [ ] **Step 5:** End-to-end in **Stripe test mode**. Check the result in the Stripe dashboard and in the DB: the full flow with card `4242…` gives `fee_paid` then `held`, approve gives `captured`; card `4000 0027 6000 3184` (3-D Secure) gives `hold_failed` and Confirm your card gives `held`.
- [ ] **Step 6:** Run the `security-review` skill over the whole branch. Fix anything rated medium or above, and record the rest in `docs/decisions.md`.
- [ ] **Step 7:** Commit `chore: smoke tests, deploy, setup guide` and push. Tell the owner what to try on their phone.
