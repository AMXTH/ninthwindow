import { endpoint, json, readJson, clientIp } from '../_shared/http.ts';
import { dbFromEnv, handoverZipPath, isHeadStart, type BriefDeck, type BriefDraftRow, type BuildRow, type Deps, type NoteRow, type OrderRow } from '../_shared/db.ts';
import { fullBuildPlan, fullScope } from '../_shared/headStart.ts';
import { requireStudio } from '../_shared/studio.ts';
import { rateLimit } from '../_shared/guard.ts';
import { photoPaths, refLinks } from '../_shared/orderRefs.ts';
import { parseMarkdown } from '../_shared/markdown.ts';
import { HOUSE_STYLE } from '../_shared/houseStyle.ts';
import { mockupPaths } from '../_shared/mockup.ts';

const isId = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
const baseName = (path: string) => path.split('/').at(-1) ?? '';
const MAX_TITLE = 120;

/** A note the robot may build from: never a struck one; a flagged one only once the owner let it through. */
export const noteGoes = (n: NoteRow) => n.ruling !== 'struck' && (!n.flagged || n.ruling === 'let_through');

/** The app's name for HANDOVER.md: the latest brief's first heading, as plain text, or "Your app". */
export function appTitle(markdown: string | null | undefined): string {
  const h = markdown ? parseMarkdown(markdown).find((b) => b.t === 'h') : undefined;
  const text = h && h.t === 'h' ? h.inl.map((i) => i.text).join('').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE) : '';
  return text || 'Your app';
}

/**
 * The versions a build can point at, from the order's builds before `beforeId` (oldest first). Every ok build of kind
 * build or round shipped a tag `<slug>-b<id>` (3a-1).
 *   first:          the last ok first build (Send backs before the first delivery make more than one).
 *   round(id):      the last ok round build that covered that round (a round's Send back builds it again).
 *   delivered(...): the first build's and each delivered round's version, oldest first, each once.
 */
function versions(builds: BuildRow[], beforeId: number) {
  const ok = builds.filter((b) => b.status === 'ok' && b.id < beforeId).sort((a, b) => a.id - b.id);
  const first = ok.filter((b) => b.kind === 'build').at(-1)?.id ?? null;
  const round = (roundId: number) => ok.filter((b) => b.kind === 'round' && b.round_ids.map(Number).includes(roundId)).at(-1)?.id ?? null;
  const delivered = (roundIds: number[]) => [...new Set([first, ...roundIds.map(round)].filter((x): x is number => x !== null))]
    .sort((a, b) => a - b);
  return { first, round, delivered };
}

/**
 * POST (the studio robot, `Authorization: Bearer <STUDIO_KEY>`), exactly one of `{ buildId }` or `{ cleanupId }`.
 * What the robot needs for one build (while it is starting or running), by its kind:
 *   build    { buildId, kind, slug, plan, firstBuild, brief: { markdown, pdfUrl }, buildPlan, sendBackNote, refs, links,
 *            houseStyle, fromSketch[, sketchNotes] }: houseStyle is docs/house-style.md (R1, for .studio/inputs/house-style.md);
 *            firstBuild is true until a build, round, deliver or handover was ok (a sketch is not a build); fromSketch is
 *            true on a first build after an ok sketch (the robot starts from the sketch's code, not the template).
 *            The robot's head start on the full version (0043: a build started at stage full_build) answers as a build,
 *            with headStart: true and a buildPlan of the brief's build plan plus a "## Full version: also build" section
 *            listing what the full version adds (headStart.ts fullExtras: the job's quote items; on a full version
 *            also the deck's full.adds and the brief's "Later, if you want it" items); no section when there are none.
 *   sketch   (the Clickable preview, plan 3a-3 §5) as build without fromSketch, kind 'sketch'; firstBuild is true until
 *            an earlier sketch was ok (Make again changes it); sendBackNote is the Make again note.
 *   round    as build without fromSketch, plus { roundNumbers, notes: [{ round, text, kind }], notePhotos: [{ name, url }] }: the rounds the
 *            build covers; every note that is not struck, a flagged one only once let through; `applied` is true when an earlier ok round build already shipped that note's round (a Send back); never raw words, tags,
 *            flag reasons or rulings. Note photos (of those notes only, under '<order id>/') are 5-minute signed URLs.
 *   deliver  { buildId, kind, slug, tag, panel }: tag `<slug>-b<id>` of the version to redeploy (first: the last ok
 *            first build; rounds: the rounds' last ok round build; final: the last delivered version); panel is true
 *            except for the final version (the handover's app has no notes panel).
 *   handover { buildId, kind, slug, tags, appTitle, uploadUrl }: the first build's and each delivered round's last ok tag,
 *            oldest first; the latest brief's first heading or "Your app"; a fresh signed upload URL (upsert) for
 *            `<slug>/handover-b<id>.zip` in `handovers`, each time asked (the publish job asks again).
 *   mockup   (still screens for the designed brief, plan 2026-12-16-brief-mockups) as sketch, kind 'mockup', but from the
 *            build's own draft (builds.draft_id), not the order: brief.markdown is the draft's brief_md, buildPlan its
 *            build_plan, plus { deck, draftId }; firstBuild is true until an earlier mockup of the order was ok.
 * `{ buildId, uploads: true }` (a mockup while it is starting or running, and still its draft's latest run) answers
 *   { buildId, uploads: { pdf, shots: [...] }, paths: { pdf, shots: [...] } }: fresh signed upload URLs (upsert) in the
 *   private `brief-mockups` bucket for `<orderId>/d<draftId>-b<buildId>/brief.pdf` and `shot-1.png`.. one per
 *   deck.screens entry, in screen order; paths are the same objects' storage paths (what studio-report expects back).
 * `{ cleanupId }` (while the clean-up is running) answers { cleanupId, kind: 'cleanup', slug }.
 * 401 unauthorized, 429 rate_limited, 400 bad_request, 404 not_found, 409 not_running (the build or clean-up is not
 * open), no_version (no ok version to deliver or hand over), wrong_kind (an unknown kind, or uploads for a build that is not a
 * mockup) or no_draft (a mockup whose draft is gone, has no deck of 2-3 screens, or has moved on to a newer run). The answer holds no
 * client details: no name, email, phone or order number. Reference photos are 5-minute signed URLs and show only their file's base name.
 */
export function makeHandler(deps: Deps) {
  return endpoint('studio-order', async (req, origin) => {
    const ok = await requireStudio(deps, req, origin);
    if (ok !== true) return ok;
    if (!(await rateLimit(deps.db, `studio:${clientIp(req)}`, 60, 60, deps.now))) return json({ error: 'rate_limited' }, 429, origin);

    const b = await readJson(req);
    const bad = () => json({ error: 'bad_request' }, 400, origin);
    if (!b || (b.buildId === undefined) === (b.cleanupId === undefined)) return bad();
    if (b.uploads !== undefined && (b.uploads !== true || b.buildId === undefined)) return bad();

    if (b.cleanupId !== undefined) {
      if (!isId(b.cleanupId)) return bad();
      const c = await deps.db.getCleanup(b.cleanupId);
      if (!c) return json({ error: 'not_found' }, 404, origin);
      if (c.status !== 'running') return json({ error: 'not_running' }, 409, origin);
      return json({ cleanupId: c.id, kind: 'cleanup', slug: c.slug }, 200, origin);
    }

    if (!isId(b.buildId)) return bad();
    const buildId = b.buildId;
    const build = await deps.db.getBuild(buildId);
    if (!build) return json({ error: 'not_found' }, 404, origin);
    if (build.status !== 'starting' && build.status !== 'running') return json({ error: 'not_running' }, 409, origin);
    const o = await deps.db.getOrder(build.order_id);
    if (!o || !o.app_slug) return json({ error: 'not_found' }, 404, origin);
    const slug = o.app_slug;
    const tag = (id: number) => `${slug}-b${id}`;

    if (b.uploads === true) {
      if (build.kind !== 'mockup') return json({ error: 'wrong_kind' }, 409, origin);
      const d = await mockupDraft(deps, o, build);
      if (!d) return json({ error: 'no_draft' }, 409, origin);
      const all = mockupPaths(o.id, d.id, build.id, d.deck!.screens.length);
      // the bigger version's 2 shots only when the robot was asked for them (robotDeck); studio-report takes them as optional
      const full = (await robotDeck(deps, o, d)).full ? all.full : [];
      const paths = { pdf: all.pdf, shots: all.shots, full };
      const [pdf, ...rest] = await Promise.all([all.pdf, ...all.shots, ...full].map((p) => deps.db.createMockupUploadUrl(p)));
      return json({ buildId, uploads: { pdf, shots: rest.slice(0, all.shots.length), full: rest.slice(all.shots.length) }, paths }, 200, origin);
    }
    if (build.kind === 'mockup') {
      const d = await mockupDraft(deps, o, build);
      if (!d) return json({ error: 'no_draft' }, 409, origin);
      return json(await buildAnswer(deps, o, build, d), 200, origin);
    }
    if (build.kind === 'build' || build.kind === 'sketch') return json(await buildAnswer(deps, o, build), 200, origin);
    if (build.kind === 'round') return json({ ...await buildAnswer(deps, o, build), ...await roundAnswer(deps, o, build) }, 200, origin);
    if (build.kind !== 'deliver' && build.kind !== 'handover') return json({ error: 'wrong_kind' }, 409, origin);

    const [builds, rounds] = await Promise.all([deps.db.listBuilds(o.id), deps.db.listRounds(o.id)]);
    const v = versions(builds, buildId);
    const delivered = v.delivered(rounds.filter((r) => r.status === 'delivered').sort((a, c) => a.number - c.number).map((r) => r.id));

    if (build.kind === 'deliver') {
      const id = build.purpose === 'first' ? v.first
        : build.purpose === 'rounds' ? build.round_ids.map((r) => v.round(Number(r))).reduce<number | null>((a, x) => (x !== null && (a === null || x > a) ? x : a), null)
        : delivered.at(-1) ?? null; // final: the last delivered version, as the handover published it
      if (id === null) return json({ error: 'no_version' }, 409, origin);
      return json({ buildId, kind: 'deliver', slug, tag: tag(id), panel: build.purpose === 'first' || build.purpose === 'rounds' }, 200, origin);
    }

    if (delivered.length === 0) return json({ error: 'no_version' }, 409, origin);
    const briefs = await deps.db.listBriefs(o.id);
    const latest = briefs.reduce<(typeof briefs)[number] | null>((a, r) => (a === null || r.version > a.version ? r : a), null);
    const uploadUrl = await deps.db.createHandoverUploadUrl(handoverZipPath(slug, buildId));
    return json({ buildId, kind: 'handover', slug, tags: delivered.map(tag), appTitle: appTitle(latest?.markdown), uploadUrl }, 200, origin);
  });
}

/** A mockup build's draft: of this order, with a deck of 2-3 screens, and this build still its latest run; else null. */
async function mockupDraft(deps: Deps, o: OrderRow, build: BuildRow): Promise<BriefDraftRow | null> {
  if (build.draft_id === null) return null;
  const d = await deps.db.getBriefDraft(build.draft_id);
  if (!d || d.order_id !== o.id || d.mockup_build_id !== build.id) return null;
  const n = Array.isArray(d.deck?.screens) ? d.deck.screens.length : 0;
  return n >= 2 && n <= 3 ? d : null;
}

/**
 * What Claude builds from: the latest brief, the build plan, the Send back note, reference photos and links, and the
 * house style. firstBuild and fromSketch as the module doc says. A mockup builds from its own `draft` instead (its
 * brief_md and build_plan, plus the deck and the draft id).
 */
async function buildAnswer(deps: Deps, o: OrderRow, build: BuildRow, draft?: BriefDraftRow) {
  const okBefore = () => deps.db.listBuilds(o.id)
    .then((all) => all.some((b) => b.kind === build.kind && b.status === 'ok' && b.id < build.id));
  const [briefs, firstBuild, refs] = await Promise.all([
    draft ? [] : deps.db.listBriefs(o.id),
    build.kind === 'sketch' || build.kind === 'mockup' ? okBefore().then((had) => !had) : deps.db.hadOkBuild(o.id, build.id).then((had) => !had),
    Promise.all(photoPaths(o).map(async (path) => {
      const url = await deps.db.createUploadUrl(path).catch(() => null);
      return url === null ? null : { name: baseName(path), url };
    })),
  ]);
  const latest = briefs.reduce<(typeof briefs)[number] | null>((a, r) => (a === null || r.version > a.version ? r : a), null);
  const pdfUrl = latest && latest.markdown === null ? await deps.db.createBriefUrl(latest.pdf_path).catch(() => null) : null;
  return {
    buildId: build.id, kind: build.kind, slug: o.app_slug, plan: o.plan, firstBuild,
    brief: draft ? { markdown: draft.brief_md ?? null, pdfUrl: null } : { markdown: latest?.markdown ?? null, pdfUrl },
    buildPlan: await planFor(deps, o, build, (draft ? draft.build_plan : o.build_plan) ?? ''), sendBackNote: build.note,
    refs: refs.filter((r) => r !== null),
    links: refLinks(o.answers),
    houseStyle: HOUSE_STYLE,
    ...(build.kind === 'build' ? await sketchPart(deps, o, build, firstBuild) : {}),
    ...(isHeadStart(build) ? { headStart: true } : {}),
    ...(draft ? { deck: await robotDeck(deps, o, draft), draftId: draft.id } : {}),
  };
}

/** The build plan the robot gets: as stored, and on a head start with the full version's extras after it. */
async function planFor(deps: Deps, o: OrderRow, build: BuildRow, plan: string): Promise<string> {
  if (!isHeadStart(build)) return plan;
  const job = await deps.db.path2Job(o.id);
  if (!job) return plan;
  return fullBuildPlan(plan, (await fullScope(deps, o, job)).extras);
}

/**
 * The deck the robot gets for a mockup: the draft's, without `full` (the quoted bigger version's 2 preview screens) when
 * no quote would go with the brief: an order that is not $39 (plan basic) or full-version offers paused. Then the robot
 * draws only the brief's own screens.
 */
async function robotDeck(deps: Deps, o: OrderRow, draft: BriefDraftRow): Promise<BriefDeck> {
  const deck = draft.deck!;
  if (!deck.full) return deck;
  const offers = o.plan === 'basic' && !(await deps.db.getOwnerSettings()).path2.paused;
  if (offers) return deck;
  const { full: _drop, ...own } = deck;
  return own;
}

/**
 * A build's fromSketch, and with it sketchNotes: the Make again notes of the order's ok sketches before this build
 * (oldest first, blank ones left out). The sketch's code already holds those changes; the notes tell Claude to keep
 * them when it turns the sketch into the real app, as they are not in the build plan.
 */
async function sketchPart(deps: Deps, o: OrderRow, build: BuildRow, firstBuild: boolean) {
  if (!firstBuild) return { fromSketch: false };
  // An ok mockup counts like an ok sketch (its code is the start), but its note is a retry hint, never a sketch note.
  const earlier = (await deps.db.listBuilds(o.id))
    .filter((b) => (b.kind === 'sketch' || b.kind === 'mockup') && b.status === 'ok' && b.id < build.id)
    .sort((a, b) => a.id - b.id);
  if (earlier.length === 0) return { fromSketch: false };
  const sketchNotes = earlier.filter((b) => b.kind === 'sketch').map((b) => (b.note ?? '').trim()).filter((n) => n !== '');
  return { fromSketch: true, sketchNotes };
}

/** The rounds a round build covers: their numbers, the accepted lines only, and those lines' photos. */
async function roundAnswer(deps: Deps, o: OrderRow, build: BuildRow) {
  const ids = new Set(build.round_ids.map(Number));
  const rounds = (await deps.db.listRounds(o.id)).filter((r) => ids.has(r.id)).sort((a, b) => a.number - b.number);
  // A round already in `testing` that is built again (a Send back) has its changes in the app already: an earlier ok round build included it.
  const earlier = (await deps.db.listBuilds(o.id)).filter((b) => b.kind === 'round' && b.status === 'ok' && b.id < build.id);
  const applied = (roundId: number) => earlier.some((b) => b.round_ids.map(Number).includes(roundId));
  const perRound = await Promise.all(rounds.map(async (r) => ({ r, notes: (await deps.db.listNotes(r.id)).filter(noteGoes) })));
  const notes = perRound.flatMap(({ r, notes }) => notes.sort((a, b) => a.position - b.position)
    .map((n) => ({ round: r.number, text: n.text, kind: n.kind === 'question' ? 'question' : 'change', applied: applied(r.id) })));
  const paths = perRound.flatMap(({ notes }) => notes.map((n) => n.photo_path))
    .filter((p): p is string => typeof p === 'string' && p.startsWith(`${o.id}/`) && !p.includes('..'));
  const notePhotos = (await Promise.all(paths.map(async (path) => {
    const url = await deps.db.createNotePhotoUrl(path).catch(() => null);
    return url === null ? null : { name: baseName(path), url };
  }))).filter((p) => p !== null);
  return { roundNumbers: rounds.map((r) => r.number), notes, notePhotos };
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
