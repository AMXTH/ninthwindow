import { endpoint, json, readJson } from '../_shared/http.ts';
import { dbFromEnv, type Deps, type OrderRow } from '../_shared/db.ts';
import { requireOwner } from '../_shared/owner.ts';
import { timelineText } from '../_shared/timeline.ts';
import { photoPaths, refLinks } from '../_shared/orderRefs.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STAGES = ['submitted', 'brief', 'approved', 'building', 'testing', 'delivered', 'complete', 'declined'];
const MAX_LIST = 200;
const HOUR = 3_600_000;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function cards(summary: unknown) {
  const list = (summary as { cards?: unknown } | null)?.cards;
  if (!Array.isArray(list)) return [];
  return list.filter(isObj).map((c) => ({
    key: String(c.key ?? ''), title: String(c.title ?? ''), text: String(c.text ?? ''), flagged: c.flagged === true,
    note: typeof c.note === 'string' ? c.note : '',
  }));
}

const dueAt = (o: OrderRow, briefHours: number) =>
  o.created_at ? new Date(new Date(o.created_at).getTime() + briefHours * HOUR).toISOString() : null;

/**
 * POST (owner only), one of:
 *   { list: true, stage? }     the order list, newest first, at most 200: id, number, firstName, plan, stage,
 *                              paymentState and the next deadline (a brief due while submitted, a hold ending while it
 *                              is held at stage brief; else null). -> { orders }
 *   { orderId, reveal? }       one order in full: the order, summary cards, the client's links, 5-minute signed photo URLs
 *                              (paths under orders/<id>/ only), every brief version with a signed PDF URL, and the
 *                              timeline in plain words (unknown event kinds are hidden).
 *                              The client's email and phone appear under `contact` only when reveal is true, which also
 *                              writes a contact_revealed event; otherwise the key is absent.
 *                              Also the latest build (or null), buildPlan, previewUrl (the last good preview), appSlug, buildDueAt, approvedAt and autoBuildHours.
 *                              The order path (Plan 3a-2): rounds, oldest first, each with its notes (flag reason, the
 *                              owner's ruling, a 5-minute signed photo URL) and the client's raw words; roundsLeft
 *                              (SQL rounds_left); planEndsAt, pausedAt, closingAt; keysActive (paired devices); test;
 *                              handover (null until Handover ready): readyAt, autoSendAt (ready + handover_auto_hours,
 *                              null once sent), sentAt, zipPath and finalUrl (the checked handover build's address).
 * 400 bad_request, 404 not_found. Logs nothing about the order.
 */
export function makeHandler(deps: Deps) {
  return endpoint('owner-order', async (req, origin) => {
    const owner = await requireOwner(deps, req, origin);
    if (owner instanceof Response) return owner;

    const bad = () => json({ error: 'bad_request' }, 400, origin);
    const b = await readJson(req);
    if (!b) return bad();
    const settings = await deps.db.getOwnerSettings();

    if (b.list !== undefined) {
      if (b.list !== true || b.orderId !== undefined || b.reveal !== undefined) return bad();
      if (b.stage !== undefined && (typeof b.stage !== 'string' || !STAGES.includes(b.stage))) return bad();
      const rows = await deps.db.listOrders({ stage: b.stage as string | undefined, limit: MAX_LIST });
      return json({
        orders: rows.map((o) => ({
          id: o.id, number: o.number, firstName: o.first_name ?? '', plan: o.plan, stage: o.stage, paymentState: o.payment_state,
          nextDeadline: o.stage === 'submitted' && o.payment_state ? { kind: 'brief_due', at: dueAt(o, settings.briefHours) }
            : o.stage === 'brief' && o.payment_state === 'held' && o.hold_expires_at ? { kind: 'hold_ends', at: o.hold_expires_at }
            : null,
        })),
      }, 200, origin);
    }

    if (typeof b.orderId !== 'string' || !UUID.test(b.orderId)) return bad();
    if (b.reveal !== undefined && typeof b.reveal !== 'boolean') return bad();
    const o = await deps.db.getOrder(b.orderId);
    if (!o) return json({ error: 'not_found' }, 404, origin);
    if (b.reveal === true) await deps.db.addOrderEvent(o.id, 'contact_revealed', {});

    const [photos, briefRows, events, build, autoBuildHours, roundRows, roundsLeft, keysActive, builds] = await Promise.all([
      Promise.all(photoPaths(o).map((p) => deps.db.createUploadUrl(p).then((url) => ({ url }), () => null))),
      deps.db.listBriefs(o.id),
      deps.db.listOrderEvents(o.id),
      deps.db.latestBuild(o.id),
      deps.db.getAutoBuildHours(),
      deps.db.listRounds(o.id),
      deps.db.roundsLeft(o.id),
      deps.db.activeNotesKeys(o.id),
      o.handover_ready_at ? deps.db.listBuilds(o.id) : Promise.resolve([]),
    ]);
    const rounds = await Promise.all(roundRows.map(async (r) => ({
      id: r.id, number: r.number, status: r.status, sentAt: r.sent_at, dueAt: r.due_at, deliveredAt: r.delivered_at, rawWords: r.raw_words,
      notes: await Promise.all((await deps.db.listNotes(r.id)).map(async (n) => ({
        id: n.id, text: n.text, kind: n.kind, tag: n.tag, flagged: n.flagged, reason: n.flag_reason, ruling: n.ruling, rulingReason: n.ruling_reason,
        // only the order's own folder (as client-notes stores them); a signing failure hides the photo, not the note
        photoUrl: n.photo_path && n.photo_path.startsWith(`${o.id}/`) ? await deps.db.createNotePhotoUrl(n.photo_path).catch(() => null) : null,
      }))),
    })));
    const handoverBuild = builds.filter((x) => x.kind === 'handover' && x.status === 'ok').at(-1);
    const handover = o.handover_ready_at
      ? {
        readyAt: o.handover_ready_at,
        autoSendAt: o.handover_sent_at ? null : new Date(new Date(o.handover_ready_at).getTime() + settings.handoverAutoHours * HOUR).toISOString(),
        sentAt: o.handover_sent_at ?? null,
        zipPath: o.handover_zip_path ?? null,
        finalUrl: handoverBuild?.preview_url ?? null,
      }
      : null;
    const briefs = await Promise.all(briefRows.map(async (r) => ({
      version: r.version, markdown: r.markdown, pdfUrl: await deps.db.createBriefUrl(r.pdf_path).catch(() => null),
      counted: r.counted, createdAt: r.created_at,
    })));
    const timeline = events.flatMap((e) => {
      const text = timelineText(e.kind, e.detail);
      return text === null ? [] : [{ kind: e.kind, at: e.at, text }];
    });

    const body: Record<string, unknown> = {
      order: {
        id: o.id, number: o.number, firstName: o.first_name ?? '', plan: o.plan, stage: o.stage, paymentState: o.payment_state,
        feeCents: o.fee_cents, holdCents: o.hold_cents, holdExpiresAt: o.hold_expires_at, createdAt: o.created_at ?? null,
        dueAt: dueAt(o, settings.briefHours), briefVersion: o.brief_version ?? 0, briefChanges: o.brief_changes ?? 0,
        secondChanceUntil: o.second_chance_until ?? null, // spec §13: the end of the window to confirm the card again
      },
      summary: cards(o.summary),
      refLinks: refLinks(o.answers),
      photos: photos.filter((p) => p !== null),
      briefs,
      timeline,
      // The build robot (spec: build): the latest build, the plan it follows, the app's studio name and the 48 h promise.
      build: build && {
        id: build.id, status: build.status, kind: build.kind, startedBy: build.started_by, previewUrl: build.preview_url,
        startedAt: build.started_at, finishedAt: build.finished_at, summary: build.summary,
      },
      buildPlan: o.build_plan ?? null,
      previewUrl: o.preview_url ?? null, // the last good preview (kept when a later build fails or is stopped)
      appSlug: o.app_slug ?? null,
      buildDueAt: o.build_due_at ?? null,
      approvedAt: o.approved_at ?? null,
      autoBuildHours,
      // the order path (Plan 3a-2)
      rounds,
      roundsLeft,
      planEndsAt: o.plan_ends_at ?? null,
      pausedAt: o.paused_at ?? null,
      closingAt: o.closing_at ?? null,
      keysActive,
      test: o.test === true,
      handover,
    };
    if (b.reveal === true) body.contact = { email: o.client_email, phone: o.phone ?? null };
    return json(body, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
