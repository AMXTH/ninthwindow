import type { Deps, StartOutcome } from './db.ts';
import { raiseAlert } from './alerts.ts';
import { json } from './http.ts';
import { secretMatches } from './cron.ts';

export const STUDIO_WORKFLOW = 'build.yml';
export const SLUG = /^nw-[a-z]{10}$/;

/** A preview address the robot may report: https, the order's own slug on pages.dev, optionally one subdomain (a deploy hash or branch). */
export function previewUrlOk(url: string, slug: string): boolean {
  if (!SLUG.test(slug)) return false;
  return new RegExp(`^https://([a-z0-9-]+\\.)?${slug}\\.pages\\.dev/?$`).test(url);
}

async function github(deps: Deps, path: string, body: unknown, fail: string, okStatuses: number[]): Promise<boolean> {
  const repo = deps.env('STUDIO_REPO');
  const token = deps.env('STUDIO_GITHUB_TOKEN');
  if (!repo || !token) {
    console.warn(fail, 'not_configured');
    return false;
  }
  try {
    const res = await deps.fetch(`https://api.github.com/repos/${repo}/actions/${path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10_000),
    });
    if (okStatuses.includes(res.status)) return true;
    await res.body?.cancel();
    console.warn(fail, `http_${res.status}`);
    return false;
  } catch {
    console.warn(fail, 'network');
    return false;
  }
}

/** Starts the studio workflow for a build. True only on GitHub's 204. Logs a reason code, never the token or body. */
export function dispatchBuild(deps: Deps, buildId: number): Promise<boolean> {
  return github(deps, `workflows/${STUDIO_WORKFLOW}/dispatches`, { ref: 'main', inputs: { build_id: String(buildId) } },
    'studio_dispatch_failed', [204]);
}

/** Cancels a workflow run. 202 (asked) and 409 (already finished) both count. */
export function cancelRun(deps: Deps, runId: number): Promise<boolean> {
  return github(deps, `runs/${runId}/cancel`, undefined, 'studio_cancel_failed', [202, 409]);
}

/** The robot's own check: `Authorization: Bearer <STUDIO_KEY>`. Anything else (or a key under 32 characters) is 401. */
export async function requireStudio(deps: Deps, req: Request, origin: string | null): Promise<true | Response> {
  const given = /^Bearer ([^\s]+)$/.exec(req.headers.get('authorization') ?? '')?.[1] ?? null;
  if (await secretMatches(given, deps.env('STUDIO_KEY'))) return true;
  return json({ error: 'unauthorized' }, 401, origin);
}

/**
 * The owner's Start and the hourly auto-start share this: start_build claims the order, `onStarted` runs (the owner
 * dismisses the old build alerts), then the workflow is dispatched. If GitHub refuses, the build finishes as failed
 * (dispatch_failed, which puts the stage back) and a build_failed alert rings, unless finishBuild says 'already' (a Stop
 * landed in between: it has put things back, so nothing more to report). `alertKey` is the alert's dedupe key.
 */
export async function startAndDispatch(
  deps: Deps, orderId: string, by: 'owner' | 'auto', note: string | null, onStarted?: () => Promise<void>,
): Promise<{ outcome: StartOutcome | 'dispatch_failed' | 'dispatched'; buildId: number | null; alertKey: string | null }> {
  const { outcome, buildId } = await deps.db.startBuild(orderId, 'build', by, note);
  if (outcome !== 'started' || buildId === null) return { outcome, buildId: null, alertKey: null };
  if (onStarted) await onStarted();
  if (await dispatchBuild(deps, buildId)) return { outcome: 'dispatched', buildId, alertKey: null };
  const result = await deps.db.finishBuild(buildId, { ok: false, previewUrl: null, commit: null, summary: 'dispatch_failed' });
  if (result === 'already') return { outcome: 'dispatch_failed', buildId, alertKey: null };
  const alertKey = `build_failed:${buildId}`;
  const o = await deps.db.getOrder(orderId);
  await raiseAlert(deps, {
    orderId, kind: 'build_failed', dedupeKey: alertKey, order: o ? { number: o.number, plan: o.plan } : null,
  }).catch(() => console.warn('alert_failed', 'build_failed'));
  return { outcome: 'dispatch_failed', buildId, alertKey };
}
