import { endpoint, json, readJson, clientIp } from '../_shared/http.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { requireStudio, previewUrlOk } from '../_shared/studio.ts';
import { rateLimit } from '../_shared/guard.ts';
import { raiseAlert } from '../_shared/alerts.ts';

const COMMIT = /^[0-9a-f]{40}$/;
const MAX_SUMMARY = 200;

/**
 * POST (the studio robot, `Authorization: Bearer <STUDIO_KEY>`), one of:
 *   { buildId, event: 'started', runId }   records the GitHub run id (positive integer). 200 { ok: true }; 409 not_running.
 *   { buildId, event: 'finished', ok, previewUrl?, commit?, summary? }
 *       previewUrl is required when ok, and must be the order's own https address on <slug>.pages.dev (400 bad_preview);
 *       commit is 40 hex characters; summary is up to 200 characters. Success moves the order to testing and raises
 *       build_ready; failure reverts it and raises build_failed (dedupe key <kind>:<buildId>). A build that is no longer
 *       open (stopped, already reported) answers 200 { already: true } and raises nothing.
 * 401 unauthorized, 429 rate_limited, 400 bad_request, 404 not_found. Logs reason codes only.
 */
export function makeHandler(deps: Deps) {
  return endpoint('studio-report', async (req, origin) => {
    const ok = await requireStudio(deps, req, origin);
    if (ok !== true) return ok;
    if (!(await rateLimit(deps.db, `studio:${clientIp(req)}`, 60, 60, deps.now))) return json({ error: 'rate_limited' }, 429, origin);

    const bad = () => json({ error: 'bad_request' }, 400, origin);
    const b = await readJson(req);
    if (!b || !Number.isSafeInteger(b.buildId) || (b.buildId as number) <= 0) return bad();
    const buildId = b.buildId as number;

    if (b.event === 'started') {
      if (!Number.isSafeInteger(b.runId) || (b.runId as number) <= 0) return bad();
      if (!(await deps.db.buildRunStarted(buildId, b.runId as number))) return json({ error: 'not_running' }, 409, origin);
      return json({ ok: true }, 200, origin);
    }

    if (b.event !== 'finished' || typeof b.ok !== 'boolean') return bad();
    if (b.commit !== undefined && (typeof b.commit !== 'string' || !COMMIT.test(b.commit))) return bad();
    if (b.summary !== undefined && (typeof b.summary !== 'string' || b.summary.length > MAX_SUMMARY)) return bad();
    if (b.previewUrl !== undefined && typeof b.previewUrl !== 'string') return bad();

    const build = await deps.db.getBuild(buildId);
    if (!build) return json({ error: 'not_found' }, 404, origin);
    const o = await deps.db.getOrder(build.order_id);
    if (!o) return json({ error: 'not_found' }, 404, origin);

    if (build.status !== 'starting' && build.status !== 'running') return json({ already: true }, 200, origin); // before the preview check: a late report is not a bad one
    let previewUrl: string | null = null;
    if (b.ok) {
      if (typeof b.previewUrl !== 'string' || !o.app_slug || !previewUrlOk(b.previewUrl, o.app_slug)) return json({ error: 'bad_preview' }, 400, origin);
      previewUrl = b.previewUrl;
    }
    const result = await deps.db.finishBuild(buildId, {
      ok: b.ok, previewUrl, commit: (b.commit as string | undefined) ?? null, summary: (b.summary as string | undefined) ?? null,
    });
    if (result === 'already') return json({ already: true }, 200, origin);

    const kind = result === 'testing' ? 'build_ready' : 'build_failed';
    await raiseAlert(deps, {
      orderId: o.id, kind, dedupeKey: `${kind}:${buildId}`, order: { number: o.number, plan: o.plan },
      title: `${result === 'testing' ? 'Preview ready' : 'Build failed'}: #${o.number} ${o.plan ?? ''}`.trimEnd(),
    }).catch(() => console.warn('alert_failed', kind));
    return json({ ok: true }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
