import { type BuildKind, type BuildRow, type Deps, isHeadStart, type StartOutcome } from './db.ts';
import { raiseAlert } from './alerts.ts';
import { json } from './http.ts';
import { secretMatches } from './cron.ts';

/**
 * The studio workflow for each kind of build: Claude's runs in build.yml (a sketch too: the Clickable preview, plan 3a-3),
 * the redeploys and the handover in ops.yml (R2, R4).
 */
export type StudioKind = 'build' | 'round' | 'deliver' | 'handover' | 'sketch' | 'mockup';
export const WORKFLOW_FOR: Record<StudioKind, 'build.yml' | 'ops.yml'> = {
  build: 'build.yml', round: 'build.yml', deliver: 'ops.yml', handover: 'ops.yml', sketch: 'build.yml', mockup: 'build.yml',
};
/** What failed, by build kind: the head of the owner's build_failed alert title (dispatch failures and the robot's reports). */
export const FAILED_TITLE: Record<StudioKind, string> = {
  build: 'Build failed', round: 'Round build failed', deliver: 'Deliver failed', handover: 'Handover failed', sketch: 'Preview failed',
  mockup: 'Mockup failed',
};

/** An owner alert title for a build of `kind`: `<head>: #<n> <plan>`; a sketch's or a mockup's names the order only
 * (`Preview ready: #1006`, `Mockup failed: #1006`). */
export function alertTitle(kind: BuildKind, head: string, o: { number: number; plan: string | null }): string {
  return (kind === 'sketch' || kind === 'mockup' ? `${head}: #${o.number}` : `${head}: #${o.number} ${o.plan ?? ''}`).trimEnd();
}
export const SLUG = /^nw-[a-z]{10}$/;

/** The owner's alerts for the robot's head start on the full version (0043): ready (build_ready) and failed (build_failed). */
export const headStartReadyTitle = (n: number) => `Full build head start ready: #${n} — review it, then send the halfway check`;
export const headStartFailedTitle = (n: number) => `Full build head start failed: #${n}`;

/** The build_failed alert title for a build: a head start says so; every other build as alertTitle with FAILED_TITLE. */
export function failedTitle(b: Pick<BuildRow, 'kind' | 'from_stage'>, o: { number: number; plan: string | null }): string {
  return isHeadStart(b) ? headStartFailedTitle(o.number) : alertTitle(b.kind, FAILED_TITLE[b.kind], o);
}

/**
 * A preview address the robot may report: https, the order's own slug on pages.dev, optionally one subdomain (a deploy
 * hash or branch): `https://<slug>.pages.dev` (deliver), `https://handover.<slug>.pages.dev` (handover), `https://b<id>.<slug>.pages.dev`.
 */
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

/** Starts the studio workflow for a build of `kind` (WORKFLOW_FOR). True only on GitHub's 204. Logs a reason code, never the token or body. */
export function dispatchBuild(deps: Deps, buildId: number, kind: StudioKind): Promise<boolean> {
  return github(deps, `workflows/${WORKFLOW_FOR[kind]}/dispatches`, { ref: 'main', inputs: { build_id: String(buildId) } },
    'studio_dispatch_failed', [204]);
}

/** Starts ops.yml for one clean-up (`cleanup_id`). The caller claims the clean-up first (claim_cleanup). True only on 204. */
export function dispatchCleanup(deps: Deps, cleanupId: number): Promise<boolean> {
  return github(deps, 'workflows/ops.yml/dispatches', { ref: 'main', inputs: { cleanup_id: String(cleanupId) } },
    'studio_cleanup_dispatch_failed', [204]);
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
 * The owner's actions and the hourly jobs share this: start_build of `kind` claims the order, `onStarted` runs (the owner
 * dismisses the old build alerts), then the kind's workflow is dispatched. If GitHub refuses, the build finishes as failed
 * (dispatch_failed: a first build puts the stage back, a round build re-queues its rounds, a deliver, handover or sketch
 * changes only the build row) and a build_failed alert rings, unless finishBuild says 'already' (a Stop
 * landed in between: it has put things back, so nothing more to report). `alertKey` is the alert's dedupe key.
 */
export async function startAndDispatch(
  deps: Deps, orderId: string, kind: StudioKind, by: 'owner' | 'auto', note: string | null, onStarted?: () => Promise<void>, draftId?: number,
): Promise<{ outcome: StartOutcome | 'dispatch_failed' | 'dispatched'; buildId: number | null; alertKey: string | null }> {
  const { outcome, buildId } = await deps.db.startBuild(orderId, kind, by, note, draftId);
  if (outcome !== 'started' || buildId === null) return { outcome, buildId: null, alertKey: null };
  if (onStarted) await onStarted();
  if (await dispatchBuild(deps, buildId, kind)) return { outcome: 'dispatched', buildId, alertKey: null };
  const result = await deps.db.finishBuild(buildId, { ok: false, previewUrl: null, commit: null, summary: 'dispatch_failed' });
  if (result === 'already') return { outcome: 'dispatch_failed', buildId, alertKey: null };
  const alertKey = `build_failed:${buildId}`;
  const o = await deps.db.getOrder(orderId);
  const row = await deps.db.getBuild(buildId).catch(() => null);
  await raiseAlert(deps, {
    orderId, kind: 'build_failed', dedupeKey: alertKey, order: o ? { number: o.number, plan: o.plan } : null,
    ...(o ? { title: failedTitle(row ?? { kind, from_stage: '' }, o) } : {}),
  }).catch(() => console.warn('alert_failed', 'build_failed'));
  return { outcome: 'dispatch_failed', buildId, alertKey };
}
