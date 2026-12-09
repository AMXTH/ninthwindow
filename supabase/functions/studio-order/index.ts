import { endpoint, json, readJson, clientIp } from '../_shared/http.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { requireStudio } from '../_shared/studio.ts';
import { rateLimit } from '../_shared/guard.ts';
import { photoPaths, refLinks } from '../_shared/orderRefs.ts';

/**
 * POST { buildId } (the studio robot, `Authorization: Bearer <STUDIO_KEY>`): what the robot needs to build one order.
 * 401 unauthorized, 429 rate_limited, 400 bad_request, 404 not_found, 409 not_running (the build is not starting or running).
 * The answer holds no client details: no name, email, phone or order number. Reference photos are 5-minute signed URLs
 * and show only their file's base name.
 */
export function makeHandler(deps: Deps) {
  return endpoint('studio-order', async (req, origin) => {
    const ok = await requireStudio(deps, req, origin);
    if (ok !== true) return ok;
    if (!(await rateLimit(deps.db, `studio:${clientIp(req)}`, 60, 60, deps.now))) return json({ error: 'rate_limited' }, 429, origin);

    const b = await readJson(req);
    if (!b || !Number.isSafeInteger(b.buildId) || (b.buildId as number) <= 0) return json({ error: 'bad_request' }, 400, origin);
    const buildId = b.buildId as number;
    const build = await deps.db.getBuild(buildId);
    if (!build) return json({ error: 'not_found' }, 404, origin);
    if (build.status !== 'starting' && build.status !== 'running') return json({ error: 'not_running' }, 409, origin);
    const o = await deps.db.getOrder(build.order_id);
    if (!o || !o.app_slug) return json({ error: 'not_found' }, 404, origin);

    const [briefs, firstBuild, refs] = await Promise.all([
      deps.db.listBriefs(o.id),
      deps.db.hadOkBuild(o.id, buildId).then((had) => !had),
      Promise.all(photoPaths(o).map(async (path) => {
        const url = await deps.db.createUploadUrl(path).catch(() => null);
        return url === null ? null : { name: path.split('/').at(-1) ?? '', url };
      })),
    ]);
    const latest = briefs.reduce<(typeof briefs)[number] | null>((a, r) => (a === null || r.version > a.version ? r : a), null);
    const pdfUrl = latest && latest.markdown === null ? await deps.db.createBriefUrl(latest.pdf_path).catch(() => null) : null;

    return json({
      buildId, kind: 'build', slug: o.app_slug, plan: o.plan, firstBuild,
      brief: { markdown: latest?.markdown ?? null, pdfUrl },
      buildPlan: o.build_plan ?? '', sendBackNote: build.note,
      refs: refs.filter((r) => r !== null),
      links: refLinks(o.answers),
    }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
