import { endpoint, json, readJson, clientIp } from '../_shared/http.ts';
import { dbFromEnv, type AlertKind, type BuildRow, type Deps, type FinishOutcome, type FullReport, type MockupResult, type OrderRow } from '../_shared/db.ts';
import { requireStudio, previewUrlOk, alertTitle, failedTitle, headStartReadyTitle } from '../_shared/studio.ts';
import { rateLimit } from '../_shared/guard.ts';
import { raiseAlert } from '../_shared/alerts.ts';
import { sendEmail } from '../_shared/email.ts';
import { sendText, textBody } from '../_shared/sms.ts';
import { hasTokenSecret, orderToken } from '../_shared/orderToken.ts';
import { dayLine, deadline, orderHowLink, orderLink } from '../_shared/orders.ts';
import { checkTheme, mockupPaths } from '../_shared/mockup.ts';
import { readQuality } from '../_shared/phoneCheck.ts';
import { raiseAiLimit, recordAiSpend } from '../_shared/aiSpend.ts';

const COMMIT = /^[0-9a-f]{40}$/;
const MAX_SUMMARY = 200;
/** The robot's Claude models, as a comma list (AI spend warnings): lower-case letters, digits, dots, commas and dashes. */
const MODELS = /^[a-z0-9.,-]{0,80}$/;
const MAX_COST_USD = 100;
const isId = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

/** The owner's alert for a finish_build result: [kind, title], or null (the client hears instead, or nothing). */
function ownerAlert(result: FinishOutcome, build: BuildRow, o: OrderRow): [AlertKind, string] | null {
  const titled = (head: string) => alertTitle(build.kind, head, o);
  switch (result) {
    case 'testing': return ['build_ready', titled('Preview ready')];
    case 'sketch_ready': return ['build_ready', titled('Preview ready')]; // the Clickable preview: "Preview ready: #<n>"
    case 'round_testing': return ['build_ready', titled('Round preview ready')];
    case 'handover_ready': return ['handover_ready', titled('Handover ready')];
    // the robot's head start on the full version (0043): the owner reviews it; nothing goes to the client by itself
    case 'full_ready': return ['build_ready', headStartReadyTitle(o.number)];
    case 'reverted': return ['build_failed', failedTitle(build, o)];
    default: return null;
  }
}

/**
 * A mockup's ok report, checked (plan 2026-12-16-brief-mockups): `mockup.pdf` is exactly `<orderId>/d<draftId>-b<buildId>/brief.pdf`
 * for this build's order and draft, `mockup.shots` exactly `shot-1.png`.. under the same prefix, one per screen of the
 * draft's deck (2-3), every object exists in `brief-mockups`, and the theme passes checkTheme. `mockup.full` is optional:
 * when given, exactly `full-1.png` and `full-2.png` under the same prefix (the quoted bigger version's preview shots),
 * which must exist too; they are stored after the screens' shots. Null when anything is off
 * (finish_build itself accepts an ok mockup with no paths, so this is the only check). A storage error throws (500: the
 * robot reports again).
 */
async function checkMockup(deps: Deps, o: OrderRow, build: BuildRow, v: unknown): Promise<MockupResult | null> {
  if (build.draft_id === null || typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const m = v as Record<string, unknown>;
  const theme = checkTheme(m.theme);
  const shots: unknown[] | null = Array.isArray(m.shots) ? m.shots : null;
  if (!theme || typeof m.pdf !== 'string' || !shots) return null;
  const d = await deps.db.getBriefDraft(build.draft_id);
  const n = Array.isArray(d?.deck?.screens) ? d.deck.screens.length : 0;
  if (!d || d.order_id !== o.id || n < 2 || n > 3) return null;
  const want = mockupPaths(o.id, d.id, build.id, n);
  if (m.pdf !== want.pdf || shots.length !== n || !want.shots.every((p, i) => shots[i] === p)) return null;
  const full: unknown[] = m.full === undefined ? [] : Array.isArray(m.full) ? m.full : [null];
  if (full.length && (full.length !== 2 || !want.full.every((p, i) => full[i] === p))) return null;
  const kept = full.length ? want.full : [];
  for (const p of [want.pdf, ...want.shots, ...kept]) if (!(await deps.db.mockupObjectExists(p))) return null;
  return { pdf: want.pdf, shots: [...want.shots, ...kept], theme };
}

/** '1', '1 and 2', '1, 2 and 3'. */
const listed = (ns: number[]) => (ns.length < 2 ? ns.join('') : `${ns.slice(0, -1).join(', ')} and ${ns.at(-1)}`);

/**
 * Tells the client by email and text (each when it can: an email address; a link, a number, consent and texts on), at
 * most once per `claim` (an email_* claim, as the webhook's order emails: a report that comes back with the same effect
 * sends nothing more). Never throws and never changes the report's answer; logs reason codes only.
 */
async function tellClient(
  deps: Deps, o: OrderRow, kind: 'app_delivered' | 'round_delivered' | 'app_handover', vars: Record<string, string>, claim: string,
) {
  // A failing claim (the database) still sends: a lost "your app is ready" is worse than a rare second one.
  if (!(await deps.db.claimOrderEmail(o.id, claim).catch(() => true))) return;
  const secret = deps.env('ORDER_TOKEN_SECRET');
  const token = hasTokenSecret(secret) && o.stripe_session_id ? await orderToken(secret, o.stripe_session_id) : '';
  const link = token ? orderLink(token) : '';
  if (o.client_email) {
    // 10 s, as the alert emails: a hung Resend must not hold the robot's report.
    const timed = ((u: string, i: RequestInit = {}) => deps.fetch(u, { ...i, signal: AbortSignal.timeout(10_000) })) as typeof fetch;
    await sendEmail(o.client_email, kind, { link, how: token ? orderHowLink(token) : '', number: String(o.number), ...vars },
      { apiKey: deps.env('RESEND_API_KEY') ?? '', from: deps.env('EMAIL_FROM') ?? '' }, timed)
      .catch((e) => console.warn('client_email_failed', kind, e instanceof Error && /^email_failed_\d+$/.test(e.message) ? e.message : 'error'));
  }
  if (link) {
    await sendText(deps, { orderId: o.id, phone: o.phone ?? null, consentAt: o.sms_consent_at ?? null, optedOutAt: o.sms_opted_out_at ?? null },
      textBody(kind, link));
  }
  // Kept even when a send failed: nothing retries these, and the claim is what stops a second send.
  await deps.db.markOrderEmailSent(o.id, claim).catch(() => console.warn('email_mark_failed', kind));
}

/** The client's side of a finish_build result: delivered, round_delivered and complete each send an email and a text. */
async function clientEffect(deps: Deps, result: FinishOutcome, orderId: string, build: BuildRow) {
  if (result !== 'delivered' && result !== 'round_delivered' && result !== 'complete') return;
  try {
    const o = await deps.db.getOrder(orderId); // after finish_build: app_url, plan_ends_at, hosted_until
    if (!o) return;
    if (result === 'delivered') {
      await tellClient(deps, o, 'app_delivered', { until: deadline(o.plan_ends_at), plan: o.plan ?? '' }, 'email_app_delivered');
    } else if (result === 'round_delivered') {
      const ids = new Set(build.round_ids.map(Number));
      const numbers = (await deps.db.listRounds(o.id)).filter((r) => ids.has(r.id)).map((r) => r.number).sort((a, b) => a - b);
      await tellClient(deps, o, 'round_delivered', { rounds: listed(numbers) }, `email_round_delivered_b${build.id}`);
    } else {
      const extra = (await deps.db.getHandoverExtra().catch(() => '')).trim();
      await tellClient(deps, o, 'app_handover', { until: dayLine(o.hosted_until), appUrl: o.app_url ?? '', extra }, 'email_app_handover');
    }
  } catch {
    console.warn('client_message_failed', result);
  }
}

/**
 * POST (the studio robot, `Authorization: Bearer <STUDIO_KEY>`), one of:
 *   { buildId, event: 'started', runId }   records the GitHub run id (positive integer). 200 { ok: true }; 409 not_running.
 *   { buildId, event: 'finished', ok, previewUrl?, commit?, summary? }
 *       previewUrl is required when ok, and must be the order's own https address on <slug>.pages.dev (400 bad_preview):
 *       `https://<slug>.pages.dev` (deliver), `https://handover.<slug>.pages.dev` (handover), `https://sketch.<slug>.pages.dev`
 *       (sketch) or one deploy subdomain;
 *       commit is 40 hex characters; summary is up to 200 characters. finish_build's result decides the effect:
 *         testing, round_testing  build_ready alert          delivered        app_delivered email and text
 *         sketch_ready            build_ready alert "Preview ready: #<n>" (orders.sketch_url set; the stage stays)
 *         full_ready              the robot's head start on the full version (0043): build_ready alert "Full build head
 *                                 start ready: #<n> — review it, then send the halfway check"; nothing to the client, no
 *                                 auto-send (the owner reviews it and sends the halfway check); a failed one rings
 *                                 build_failed "Full build head start failed: #<n>"
 *         handover_ready          handover_ready alert       round_delivered  round_delivered email and text
 *         reverted (any kind)     build_failed alert         complete         app_handover email and text (+ handover_extra)
 *       A failed sketch's alert is "Preview failed: #<n>" (the stage stays, the last good sketch is kept).
 *       A mockup (plan 2026-12-16-brief-mockups) reports no previewUrl; its ok report carries
 *       `mockup: { pdf, shots, theme }` (storage paths, see checkMockup). A good one -> mockup_ready: the draft is ready, no
 *       alert (the Floor shows it). A bad one finishes the build failed with summary 'bad_mockup' and answers 200
 *       { ok: false, error: 'bad_mockup' }; that and any failed mockup ring build_failed "Mockup failed: #<n>".
 *       Alert dedupe keys are <kind>:<buildId>. A build that is no longer open (stopped, already reported, or dropped by
 *       the stage guard) answers 200 { already: true } and raises and sends nothing.
 *       AI spend (2026-12-18), all optional: costUsd (a finite number, 0 to 100: the run's Claude cost in US dollars) is
 *       recorded in ai_spend (source 'robot', ref the build id, model `models`) once per build, also when the build is no
 *       longer open (a stopped build still spent it); models is a comma list of at most 80 characters [a-z0-9.,-] ('' is
 *       none); aiLimit: true (Anthropic refused the run for credit or the usage limit) rings ai_limit (once a UTC day).
 *       A bad value is 400 bad_request like the other fields.
 *       quality (0049), optional: what the studio's tester and glitch checks found (_shared/phoneCheck.ts readQuality); kept
 *       on an ok build or round, for the owner's phone check. A bad one is dropped (logged), never fails the build.
 *   { cleanupId, event: 'cleanup', ok }   finishes a running clean-up (done or failed). 200 { ok: true }, or 200
 *       { already: true } when it is not running (so a late report never fails the studio job).
 * Exactly one of buildId and cleanupId. 401 unauthorized, 429 rate_limited, 400 bad_request, 404 not_found. Logs reason
 * codes only. An email, text or alert that fails never changes the answer.
 */
/**
 * The robot's full-version report (studio scripts/full-report.mjs): { built, left: string[] (each 1 to 200 characters,
 * at most 20), note: string (at most 400) or null }, or null when it is not that.
 */
export function readFullReport(x: unknown): FullReport | null {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const r = x as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) && v.length <= 20
    && v.every((s) => typeof s === 'string' && s.trim() !== '' && [...s].length <= 200) ? (v as string[]).map((s) => s.trim()) : null);
  const built = list(r.built);
  const left = list(r.left);
  if (!built || !left) return null;
  if (r.note !== null && r.note !== undefined && (typeof r.note !== 'string' || [...r.note].length > 400)) return null;
  const note = typeof r.note === 'string' && r.note.trim() ? r.note.trim() : null;
  return { built, left, note };
}

export function makeHandler(deps: Deps) {
  return endpoint('studio-report', async (req, origin) => {
    const ok = await requireStudio(deps, req, origin);
    if (ok !== true) return ok;
    if (!(await rateLimit(deps.db, `studio:${clientIp(req)}`, 60, 60, deps.now))) return json({ error: 'rate_limited' }, 429, origin);

    const bad = () => json({ error: 'bad_request' }, 400, origin);
    const b = await readJson(req);
    if (!b || (b.buildId === undefined) === (b.cleanupId === undefined)) return bad();

    if (b.cleanupId !== undefined) {
      if (!isId(b.cleanupId) || b.event !== 'cleanup' || typeof b.ok !== 'boolean') return bad();
      const done = await deps.db.finishCleanup(b.cleanupId, b.ok);
      return json(done ? { ok: true } : { already: true }, 200, origin);
    }

    if (!isId(b.buildId)) return bad();
    const buildId = b.buildId;

    if (b.event === 'started') {
      if (!isId(b.runId)) return bad();
      if (!(await deps.db.buildRunStarted(buildId, b.runId))) return json({ error: 'not_running' }, 409, origin);
      return json({ ok: true }, 200, origin);
    }

    if (b.event !== 'finished' || typeof b.ok !== 'boolean') return bad();
    if (b.commit !== undefined && (typeof b.commit !== 'string' || !COMMIT.test(b.commit))) return bad();
    if (b.summary !== undefined && (typeof b.summary !== 'string' || b.summary.length > MAX_SUMMARY)) return bad();
    if (b.previewUrl !== undefined && typeof b.previewUrl !== 'string') return bad();
    if (b.costUsd !== undefined
      && (typeof b.costUsd !== 'number' || !Number.isFinite(b.costUsd) || b.costUsd < 0 || b.costUsd > MAX_COST_USD)) return bad();
    if (b.models !== undefined && (typeof b.models !== 'string' || !MODELS.test(b.models))) return bad();
    if (b.aiLimit !== undefined && typeof b.aiLimit !== 'boolean') return bad();
    // the robot's full-version report (0044): optional; a bad one is dropped (logged), never fails the build
    const fullReport = b.fullReport === undefined ? null : readFullReport(b.fullReport);
    if (b.fullReport !== undefined && !fullReport) console.warn('bad_full_report');
    // what the quality checks found (0049): the same, never fails the build
    const quality = b.quality === undefined ? null : readQuality(b.quality);
    if (b.quality !== undefined && !quality) console.warn('bad_quality');
    if (b.aiLimit === true) await raiseAiLimit(deps); // never throws

    const build = await deps.db.getBuild(buildId);
    if (!build) return json({ error: 'not_found' }, 404, origin);
    const o = await deps.db.getOrder(build.order_id);
    if (!o) return json({ error: 'not_found' }, 404, origin);
    if (typeof b.costUsd === 'number') {
      await recordAiSpend(deps, { source: 'robot', ref: String(buildId), model: (b.models as string | undefined) || null, costUsd: b.costUsd });
    }

    if (build.status !== 'starting' && build.status !== 'running') return json({ already: true }, 200, origin); // before the preview check: a late report is not a bad one
    let previewUrl: string | null = null;
    let mockup: MockupResult | null = null;
    if (b.ok && build.kind === 'mockup') {
      mockup = await checkMockup(deps, o, build, b.mockup); // never deployed: no preview address
    } else if (b.ok) {
      if (typeof b.previewUrl !== 'string' || !o.app_slug || !previewUrlOk(b.previewUrl, o.app_slug)) return json({ error: 'bad_preview' }, 400, origin);
      previewUrl = b.previewUrl;
    }
    const badMockup = b.ok && build.kind === 'mockup' && mockup === null;
    const commit = (b.commit as string | undefined) ?? null;
    const result = await deps.db.finishBuild(buildId, badMockup
      ? { ok: false, previewUrl: null, commit, summary: 'bad_mockup' }
      : { ok: b.ok, previewUrl, commit, summary: (b.summary as string | undefined) ?? null, ...(mockup ? { mockup } : {}) });
    if (result === 'already') return json({ already: true }, 200, origin);
    if (fullReport && b.ok && build.kind === 'build') {
      await deps.db.setFullReport(buildId, fullReport).catch(() => console.warn('full_report_failed'));
    }
    if (quality && b.ok && (build.kind === 'build' || build.kind === 'round')) {
      await deps.db.setQuality(buildId, quality).catch(() => console.warn('quality_failed'));
    }

    const alert = ownerAlert(result, build, o);
    if (alert) {
      const [kind, title] = alert;
      await raiseAlert(deps, {
        orderId: o.id, kind, dedupeKey: `${kind}:${buildId}`, order: { number: o.number, plan: o.plan }, title,
      }).catch(() => console.warn('alert_failed', kind));
    }
    await clientEffect(deps, result, o.id, build);
    return json(badMockup ? { ok: false, error: 'bad_mockup' } : { ok: true }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
