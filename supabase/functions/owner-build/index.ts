import { endpoint, json, readJson } from '../_shared/http.ts';
import { type AlertKind, dbFromEnv, type Deps, isHeadStart, type NoteRuling } from '../_shared/db.ts';
import { requireOwner } from '../_shared/owner.ts';
import { RESOLVED_BY } from '../_shared/alerts.ts';
import { buildToCheck, phoneChecked } from '../_shared/phoneCheck.ts';
import { cancelRun, startAndDispatch, type StudioKind } from '../_shared/studio.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_NOTE = 2000;
const MAX_PLAN = 20_000;
const MAX_REASON = 500;
const RULINGS: readonly NoteRuling[] = ['struck', 'let_through'];
const isId = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

/** True while a round the next round build would take (queued or testing) has a flagged note the owner hasn't ruled on. */
async function unruled(deps: Deps, orderId: string): Promise<boolean> {
  // The studio inputs drop flagged notes without a ruling, so a round sent between this check and the build's lock
  // cannot leak an unruled one to the robot.
  const rounds = (await deps.db.listRounds(orderId)).filter((r) => r.status === 'queued' || r.status === 'testing');
  for (const r of rounds) {
    if ((await deps.db.listNotes(r.id)).some((n) => n.flagged && n.ruling === null)) return true;
  }
  return false;
}

const dismiss = (deps: Deps, orderId: string, kinds: AlertKind[], code: string) => () =>
  deps.db.dismissAlerts(orderId, kinds).then(() => {}, () => console.warn('alert_dismiss_failed', code));

/**
 * POST { orderId, action } (owner only). Each start below goes through startAndDispatch: start_build claims the order,
 * then the studio workflow is dispatched; if GitHub refuses, the build finishes as failed (dispatch_failed), a
 * build_failed alert rings (unless a Stop already ended the build) and the answer is 502 dispatch_failed. start_build's
 * refusals are 404 not_found or 409 { error: <outcome> } (wrong_stage, no_plan, busy, no_rounds, rounds_open,
 * nothing_to_deliver, no_preview, limit).
 *   'start' (+ optional note, up to 2 000 characters: the Send back note)
 *       The kind follows the stage: approved or testing -> a build (stage 'building'); delivered -> a round build of
 *       the queued and testing rounds (409 unruled while any of them has a flagged note without a ruling). Before the
 *       dispatch the order's build_ready, build_failed and round_received alerts are dismissed (RESOLVED_BY.build_started).
 *       200 { stage, buildId }.
 *   'head_start' (+ optional note, up to 2 000 characters) Robot head start (0043): a robot build of the full version on
 *       a Path 2 order (stage full_build) whose job is in progress, for a job the webhook could not start (or one already
 *       in progress before the head start existed, or to build it again with a note), and from the halfway check on, to fix
 *       or finish the app (0048). 409 wrong_stage unless the order is
 *       at full_build (and from start_build while the job is not in progress), no_plan, busy, limit (three in all up to
 *       the halfway check, six from then on; failed ones not counted, 0050). The stage never moves; the robot's report rings "Full build head start ready" and nothing goes to the client.
 *       Dismisses as start. 200 { buildId }.
 *   'deliver'  the tested preview goes live (first delivery, or the rounds in testing). Dismisses as start. 200 { stage, buildId };
 *       409 use_send_handover while the handover is ready and unsent (Send to client settles its alerts); 409 phone_check
 *       until the owner's phone check of the build is done (0049).
 *   'close'    close_job (Close job), then the handover build starts when no round is open. close_job's 'already' also
 *       tries the handover again (a failed or stopped handover is restarted from here). 409 wrong_stage unless delivered.
 *       200 { closing: true, handover: 'started' | 'rounds_open' | 'busy' | 'wrong_stage', buildId? } ('rounds_open':
 *       the hourly job starts it when the rounds are delivered; 'wrong_stage': the handover is ready already).
 *   'send_handover'  Send to client: the final deliver of a checked handover (handover ready, not sent); stage moves to
 *       complete when the robot reports. Dismisses handover_ready, handover_soon and build_failed. 409 wrong_stage
 *       otherwise. 200 { stage, buildId }.
 *   'rule'  { noteId, ruling: 'struck' | 'let_through', reason? (up to 500) } the owner's call on one of this order's
 *       notes. 404 not_found for a note of another order; 409 round_closed unless its round is queued or testing. Striking
 *       every note of a queued round returns it and settles round_received. 200 { ruling }.
 *   'revoke_keys'  disconnects every paired device of the order. 200 { revoked: <count> }.
 *   'stop'  stop_build, then the GitHub run is cancelled when there is one. 200 { stage, cancelled }; 409 not_building.
 *   'plan'  (+ text, up to 20 000 characters, trimmed; blank clears it) saves the build plan. 200 { saved: true }; 409 wrong_stage.
 *   'sketch'  Make preview (plan 3a-3 §5, R5) { plan, note? }: at stage submitted or brief (else 409 wrong_stage, nothing
 *       saved), saves `plan` as the build plan (as 'plan': trimmed, up to 20 000, blank clears it), then starts a sketch
 *       build (start_build 'sketch'; the note, up to 2 000, is its Make again note) and dispatches build.yml. The stage
 *       never moves. Dismisses as start. 200 { buildId }; 409 no_preview | no_plan | limit (3 sketches) | busy.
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

    /** start_build + dispatch of `kind`, answered as the module doc says; `ok` builds the 200 body. */
    const run = async (kind: StudioKind, note: string | null, onStarted: () => Promise<void>, ok: (buildId: number) => Promise<Response>) => {
      const { outcome, buildId } = await startAndDispatch(deps, orderId, kind, 'owner', note, onStarted);
      if (outcome === 'not_found') return json({ error: 'not_found' }, 404, origin);
      if (outcome === 'dispatch_failed') return json({ error: 'dispatch_failed' }, 502, origin);
      if (outcome !== 'dispatched' || buildId === null) return json({ error: outcome }, 409, origin);
      return ok(buildId);
    };
    const withStage = async (buildId: number) => json({ stage: (await deps.db.getOrder(orderId))?.stage ?? null, buildId }, 200, origin);

    if (b.action === 'start') {
      if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > MAX_NOTE)) return bad();
      const note = typeof b.note === 'string' && b.note.trim() !== '' ? b.note.trim() : null;
      const o = await deps.db.getOrder(orderId);
      if (!o) return json({ error: 'not_found' }, 404, origin);
      const kind: StudioKind = o.stage === 'delivered' ? 'round' : 'build';
      if (kind === 'round' && (await unruled(deps, orderId))) return json({ error: 'unruled' }, 409, origin);
      return run(kind, note, dismiss(deps, orderId, RESOLVED_BY.build_started, 'build_started'), withStage);
    }

    if (b.action === 'head_start') {
      if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > MAX_NOTE)) return bad();
      const note = typeof b.note === 'string' && b.note.trim() !== '' ? b.note.trim() : null;
      const o = await deps.db.getOrder(orderId);
      if (!o) return json({ error: 'not_found' }, 404, origin);
      if (o.stage !== 'full_build') return json({ error: 'wrong_stage' }, 409, origin);
      return run('build', note, dismiss(deps, orderId, RESOLVED_BY.build_started, 'build_started'),
        async (buildId) => json({ buildId }, 200, origin));
    }

    if (b.action === 'deliver') {
      // a ready, unsent handover goes out through send_handover, which also settles the handover alerts
      const o = await deps.db.getOrder(orderId);
      if (o && o.stage === 'delivered' && o.handover_ready_at && !o.handover_sent_at) return json({ error: 'use_send_handover' }, 409, origin);
      // the owner has the app on their phone first (0049)
      const check = o && (o.stage === 'testing' || o.stage === 'delivered')
        ? buildToCheck(await deps.db.listBuilds(orderId), (x) => (x.kind === 'build' || x.kind === 'round') && !isHeadStart(x)) : null;
      if (check && !phoneChecked(check)) return json({ error: 'phone_check' }, 409, origin);
      return run('deliver', null, dismiss(deps, orderId, RESOLVED_BY.build_started, 'build_started'), withStage);
    }

    if (b.action === 'send_handover') {
      const o = await deps.db.getOrder(orderId);
      if (!o) return json({ error: 'not_found' }, 404, origin);
      if (o.stage !== 'delivered' || !o.handover_ready_at || o.handover_sent_at) return json({ error: 'wrong_stage' }, 409, origin);
      return run('deliver', null, dismiss(deps, orderId, RESOLVED_BY.handover_sent, 'handover_sent'), withStage);
    }

    if (b.action === 'close') {
      const closed = await deps.db.closeJob(orderId, 'owner');
      if (closed === 'wrong_stage') {
        return (await deps.db.getOrder(orderId)) ? json({ error: 'wrong_stage' }, 409, origin) : json({ error: 'not_found' }, 404, origin);
      }
      const { outcome, buildId } = await startAndDispatch(deps, orderId, 'handover', 'owner', null);
      if (outcome === 'dispatch_failed') return json({ error: 'dispatch_failed' }, 502, origin);
      if (outcome === 'dispatched') return json({ closing: true, handover: 'started', buildId }, 200, origin);
      return json({ closing: true, handover: outcome }, 200, origin);
    }

    if (b.action === 'rule') {
      if (!isId(b.noteId) || !RULINGS.includes(b.ruling as NoteRuling)) return bad();
      if (b.reason !== undefined && b.reason !== null && (typeof b.reason !== 'string' || b.reason.length > MAX_REASON)) return bad();
      const reason = typeof b.reason === 'string' && b.reason.trim() !== '' ? b.reason.trim() : null;
      const noteId = b.noteId;
      const note = await deps.db.getNote(noteId);
      if (!note || note.order_id !== orderId) return json({ error: 'not_found' }, 404, origin);
      // only rounds the next build would take (queued or testing) can still be ruled on
      const round = (await deps.db.listRounds(orderId)).find((r) => r.id === note.round_id);
      if (!round || (round.status !== 'queued' && round.status !== 'testing')) return json({ error: 'round_closed' }, 409, origin);
      const wasQueued = round.status === 'queued'; // the stores may hand back live rows
      if ((await deps.db.ruleNote(noteId, b.ruling as NoteRuling, reason)) === 'not_found') return json({ error: 'not_found' }, 404, origin);
      // striking every note returns a queued round: its "round received" alert has nothing left to say
      const after = await deps.db.listRounds(orderId);
      if (wasQueued && after.find((r) => r.id === round.id)?.status === 'returned'
        && !after.some((r) => r.status === 'queued')) {
        await dismiss(deps, orderId, ['round_received'], 'round_returned')();
      }
      return json({ ruling: b.ruling }, 200, origin);
    }

    if (b.action === 'revoke_keys') {
      if (!(await deps.db.getOrder(orderId))) return json({ error: 'not_found' }, 404, origin);
      return json({ revoked: await deps.db.revokeNotesKeys(orderId) }, 200, origin);
    }

    if (b.action === 'stop') {
      const { outcome, runId } = await deps.db.stopBuild(orderId);
      if (outcome === 'none') return json({ error: 'not_building' }, 409, origin);
      const cancelled = runId === null ? false : await cancelRun(deps, runId);
      const o = await deps.db.getOrder(orderId);
      return json({ stage: o?.stage ?? null, cancelled }, 200, origin);
    }

    if (b.action === 'sketch') {
      // Make preview (plan 3a-3 §5, R5): the build-plan box is saved first, then the sketch starts. Stage submitted or
      // brief only; checked before the save so a refused tap changes no plan.
      if (typeof b.plan !== 'string') return bad();
      const plan = b.plan.trim();
      if (plan.length > MAX_PLAN) return bad();
      if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > MAX_NOTE)) return bad();
      const note = typeof b.note === 'string' && b.note.trim() !== '' ? b.note.trim() : null;
      const o = await deps.db.getOrder(orderId);
      if (!o) return json({ error: 'not_found' }, 404, origin);
      if (o.stage !== 'submitted' && o.stage !== 'brief') return json({ error: 'wrong_stage' }, 409, origin);
      if (!(await deps.db.setBuildPlan(orderId, plan === '' ? null : plan))) return json({ error: 'wrong_stage' }, 409, origin);
      return run('sketch', note, dismiss(deps, orderId, RESOLVED_BY.build_started, 'build_started'),
        async (buildId) => json({ buildId }, 200, origin));
    }

    if (b.action === 'plan') {
      if (typeof b.text !== 'string') return bad();
      const text = b.text.trim();
      if (text.length > MAX_PLAN) return bad();
      if (!(await deps.db.setBuildPlan(orderId, text === '' ? null : text))) return json({ error: 'wrong_stage' }, 409, origin);
      return json({ saved: true }, 200, origin);
    }

    return bad();
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
