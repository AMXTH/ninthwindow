import { endpoint, json, readJson } from '../_shared/http.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { requireOwner } from '../_shared/owner.ts';
import { RESOLVED_BY } from '../_shared/alerts.ts';
import { cancelRun, startAndDispatch } from '../_shared/studio.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_NOTE = 2000;
const MAX_PLAN = 20_000;

/**
 * POST { orderId, action } (owner only):
 *   'start' (+ optional note, up to 2 000 characters: the Send back note)
 *       start_build claims the order (stage 'building'); not_found 404, wrong_stage / no_plan / busy 409 { error }.
 *       Then the order's build_ready and build_failed alerts are dismissed (RESOLVED_BY.build_started), then the studio
 *       workflow is dispatched. If GitHub refuses, the build finishes as failed (dispatch_failed), a build_failed alert
 *       rings (unless a Stop already ended the build), and the answer is 502. Success: 200 { stage: 'building', buildId }.
 *   'stop'  stop_build, then the GitHub run is cancelled when there is one. 200 { stage, cancelled }; 409 not_building.
 *   'plan'  (+ text, 1 to 20 000 characters, trimmed) saves the build plan. 200 { saved: true }; 409 wrong_stage.
 * Anything else is 400 bad_request. Logs reason codes only.
 */
export function makeHandler(deps: Deps) {
  return endpoint('owner-build', async (req, origin) => {
    const owner = await requireOwner(deps, req, origin);
    if (owner instanceof Response) return owner;

    const bad = () => json({ error: 'bad_request' }, 400, origin);
    const b = await readJson(req);
    if (!b || typeof b.orderId !== 'string' || !UUID.test(b.orderId)) return bad();
    const orderId = b.orderId;

    if (b.action === 'start') {
      if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > MAX_NOTE)) return bad();
      const note = typeof b.note === 'string' && b.note.trim() !== '' ? b.note.trim() : null;
      const { outcome, buildId } = await startAndDispatch(deps, orderId, 'build', 'owner', note, () =>
        deps.db.dismissAlerts(orderId, RESOLVED_BY.build_started).then(() => {}, () => console.warn('alert_dismiss_failed', 'build_started')));
      if (outcome === 'not_found') return json({ error: 'not_found' }, 404, origin);
      if (outcome === 'dispatch_failed') return json({ error: 'dispatch_failed' }, 502, origin);
      if (outcome !== 'dispatched') return json({ error: outcome }, 409, origin);
      return json({ stage: 'building', buildId }, 200, origin);
    }

    if (b.action === 'stop') {
      const { outcome, runId } = await deps.db.stopBuild(orderId);
      if (outcome === 'none') return json({ error: 'not_building' }, 409, origin);
      const cancelled = runId === null ? false : await cancelRun(deps, runId);
      const o = await deps.db.getOrder(orderId);
      return json({ stage: o?.stage ?? null, cancelled }, 200, origin);
    }

    if (b.action === 'plan') {
      const text = typeof b.text === 'string' ? b.text.trim() : '';
      if (text.length < 1 || text.length > MAX_PLAN) return bad();
      if (!(await deps.db.setBuildPlan(orderId, text))) return json({ error: 'wrong_stage' }, 409, origin);
      return json({ saved: true }, 200, origin);
    }

    return bad();
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
