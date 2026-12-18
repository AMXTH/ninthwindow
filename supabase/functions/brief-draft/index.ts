import { json, readJson } from '../_shared/http.ts';
import { dbFromEnv, type DraftResult, type Deps, type OrderRow } from '../_shared/db.ts';
import { secretMatches } from '../_shared/cron.ts';
import { raiseAlert } from '../_shared/alerts.ts';
import { callClaudeJson } from '../_shared/claude.ts';
import { aiMeter } from '../_shared/aiSpend.ts';
import { startAndDispatch } from '../_shared/studio.ts';
import { photoPaths } from '../_shared/orderRefs.ts';
import {
  BRIEF_MODEL, BRIEF_RETRY_MODEL, buildDraftRequest, cleanDraft, DRAFT_SCHEMA, draftFailedAlert, MAX_EXAMPLES, MAX_REFS,
} from '../_shared/briefDraft.ts';

/**
 * POST { draftId }, with the header `x-cron-secret` (DAILY_CRON_SECRET, 32+ chars, else 401). Started by the Stripe
 * webhook without waiting, by a Redraft, and by the hourly job's re-kick of a draft left queued or running. Not a
 * browser endpoint.
 *
 * Claims the draft (queued -> running; a draft that is not queued answers `skipped`), makes ONE Claude call
 * (BRIEF_MODEL on the first attempt, BRIEF_RETRY_MODEL after: the re-kick of a crashed one), checks and cleans the
 * answer (cleanDraft: the first name, emails and phones out) and finishes it: ready, or failed with a content-free
 * code (claude_* from the call, draft_invalid when the answer fails the checks). When finish_brief_draft answers
 * `alert` (the order still waits for a brief), ready rings draft_ready "Draft brief ready: #<n> · Fits|Trimmed" and
 * failed rings draft_failed "Draft failed: write it in the Claude app: #<n>" (keys draft_ready:<id>, draft_failed:<id>).
 * A draft that finished ready with a deck then starts its mockup run (startAndDispatch kind 'mockup', by 'auto'); a busy,
 * limit, wrong_stage or wrong_plan (not a $39 order) refusal is quiet (the 10-minute job's mockupKick tries again). It
 * never changes this answer. A draft whose deck was missing or invalid is still ready, with deck null (cleanDraft logs
 * deck_invalid): it starts no mockup and its brief goes as the plain PDF.
 * A failed draft is final: the hourly job retries only crashes (drafts left queued or running).
 *
 * The call is metered (aiMeter): a billed answer is recorded in ai_spend (source 'draft', ref the draft id), and a refusal
 * for credit, the monthly limit or 429 rings ai_limit (once a UTC day).
 * The call's timeout is 140 s, under the free plan's 150 s wall clock (docs/decisions.md). Answers 200 { outcome }:
 * ready | failed | already (finished elsewhere meanwhile) | skipped | not_found. Logs carry reason codes only.
 */
const EFFORT = 'medium' as const;
const MAX_TOKENS = 16_000;
const TIMEOUT_MS = 140_000;
/** Signed URLs for the reference photos, for Claude to fetch (R3). */
const REF_URL_SECONDS = 600;

const code = (e: unknown) => (e instanceof Error && /^[a-z0-9_]{1,64}$/.test(e.message) ? e.message : 'error');

export function makeHandler(deps: Deps) {
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (!(await secretMatches(req.headers.get('x-cron-secret'), deps.env('DAILY_CRON_SECRET')))) {
      return json({ error: 'unauthorized' }, 401);
    }
    const b = await readJson(req);
    const id = b?.draftId;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return json({ error: 'bad_request' }, 400);
    try {
      const d = await deps.db.getBriefDraft(id);
      if (!d) return json({ outcome: 'not_found' });
      if (!(await deps.db.claimBriefDraft(id))) return json({ outcome: 'skipped' });
      const model = d.attempts + 1 <= 1 ? BRIEF_MODEL : BRIEF_RETRY_MODEL;

      let o: OrderRow | null = null;
      let result: DraftResult | { error: string; model: string };
      try {
        o = await deps.db.getOrder(d.order_id);
        if (!o) throw new Error('no_order');
        const [refs, examples, earlier] = await Promise.all([
          Promise.all(photoPaths(o).slice(0, MAX_REFS).map((p) =>
            deps.db.createUploadUrl(p, REF_URL_SECONDS).then((url) => ({ url }), () => null))),
          deps.db.exampleBriefs(MAX_EXAMPLES),
          d.owner_note === null ? Promise.resolve([]) : deps.db.latestBriefDrafts(d.order_id, 5),
        ]);
        // a Redraft builds on the newest ready draft before this one
        const previous = earlier.find((x) => x.n < d.n && x.status === 'ready') ?? null;
        const ask = buildDraftRequest(o, refs.filter((r) => r !== null), examples,
          previous && d.owner_note !== null ? { previous, note: d.owner_note } : null);
        const raw = await callClaudeJson({
          model, system: ask.system, content: ask.content, schema: DRAFT_SCHEMA, maxTokens: MAX_TOKENS, effort: EFFORT, timeoutMs: TIMEOUT_MS,
        }, deps.fetch, deps.env('ANTHROPIC_API_KEY') ?? '', aiMeter(deps, 'draft', String(id)));
        const clean = cleanDraft(raw, o.first_name ?? '');
        result = clean ? { ...clean, model } : { error: 'draft_invalid', model };
      } catch (e) {
        result = { error: code(e), model };
      }
      if ('error' in result) console.warn('draft_failed', result.error);

      const fin = await deps.db.finishBriefDraft(id, result);
      if (fin === 'alert' && o) {
        const ready = !('error' in result);
        const kind = ready ? 'draft_ready' : 'draft_failed';
        try {
          await raiseAlert(deps, ready
            ? {
              orderId: o.id, kind, dedupeKey: `${kind}:${id}`, order: { number: o.number, plan: o.plan },
              title: `Draft brief ready: #${o.number} · ${(result as DraftResult).fit === 'trimmed' ? 'Trimmed' : 'Fits'}`,
            }
            : draftFailedAlert(o, id));
        } catch {
          console.warn('alert_failed', kind);
        }
      }
      // a ready draft with a deck gets its mockup started; busy, limit and wrong_stage are quiet, a refused dispatch is
      // already alerted by startAndDispatch, and nothing here can change the answer below
      if (fin !== 'already' && !('error' in result) && result.deck) {
        try {
          await startAndDispatch(deps, d.order_id, 'mockup', 'auto', null, undefined, id);
        } catch (e) {
          console.warn('mockup_start_failed', code(e));
        }
      }
      return json({ outcome: fin === 'already' ? 'already' : 'error' in result ? 'failed' : 'ready' });
    } catch (e) {
      console.error('brief_draft_failed', code(e));
      return json({ error: 'server_error' }, 500);
    }
  };
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
