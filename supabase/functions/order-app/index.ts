import { endpoint, json, readJson } from '../_shared/http.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { orderFromRequest } from '../_shared/orderAccess.ts';
import { rateLimit } from '../_shared/guard.ts';
import { hashPairCode, newPairCode } from '../_shared/pairCode.ts';
import { startAndDispatch } from '../_shared/studio.ts';
import { raiseAlert } from '../_shared/alerts.ts';

const CODE_MINUTES = 10; // mint_pair_code's validity (0024)
const CODES_PER_HOUR = 20; // per order: Connect my app and Install each mint one
const MINT_TRIES = 5; // a fresh code again when its hash collides with a live one

/**
 * POST { orderToken, action } from the client's order page (the order token is the credential; orderFromRequest's
 * budget and 404 apply):
 *   'connect'  a fresh pairing code for the notes panel (spec §8): 6 characters, valid 10 minutes, single use. Only its
 *       hash is stored (mint_pair_code); the code itself is in this answer once and nowhere else. 200 { code, expiresAt };
 *       409 wrong_stage unless the order is delivered and not closing; 429 rate_limited past 20 an hour per order.
 *   'finish'   I'm happy: finish my app. close_job (by 'client'), then the handover build starts when no round is open
 *       (the hourly job starts it later otherwise; a refused dispatch rings the owner's build_failed alert). Asking again
 *       starts nothing (the owner restarts a failed or stopped handover from the Floor). 200 { closing: true }; 409 wrong_stage unless delivered; 409 rounds_open while a round is queued,
 *       building or testing (checked before close_job). A first close rings the owner's client_happy alert (once per order).
 * 400 bad_request otherwise. Logs reason codes only: never the token or a code.
 */
export function makeHandler(deps: Deps) {
  return endpoint('order-app', async (req, origin) => {
    const body = await readJson(req.clone());
    const o = await orderFromRequest(deps, req, origin);
    if (o instanceof Response) return o;

    if (body?.action === 'connect') {
      if (o.stage !== 'delivered' || o.closing_at || o.handover_ready_at) return json({ error: 'wrong_stage' }, 409, origin);
      if (!(await rateLimit(deps.db, `order-app-connect:${o.id}`, CODES_PER_HOUR, 3600, deps.now))) {
        return json({ error: 'rate_limited' }, 429, origin);
      }
      for (let i = 0; i < MINT_TRIES; i++) {
        const code = newPairCode();
        let minted: 'ok' | 'wrong_stage';
        try {
          minted = await deps.db.mintPairCode(o.id, await hashPairCode(code));
        } catch {
          console.warn('pair_code_retry');
          continue;
        }
        if (minted === 'wrong_stage') return json({ error: 'wrong_stage' }, 409, origin);
        return json({ code, expiresAt: new Date(deps.now().getTime() + CODE_MINUTES * 60_000).toISOString() }, 200, origin);
      }
      console.error('pair_code_failed');
      return json({ error: 'try_again' }, 503, origin);
    }

    if (body?.action === 'finish') {
      // A round still queued, building or in the owner's preview holds changes the client has not seen: no finishing yet.
      if (o.stage === 'delivered' && !o.closing_at) {
        const open = (await deps.db.listRounds(o.id)).some((r) => r.status === 'queued' || r.status === 'building' || r.status === 'testing');
        if (open) return json({ error: 'rounds_open' }, 409, origin);
      }
      const closed = await deps.db.closeJob(o.id, 'client');
      if (closed === 'wrong_stage') return json({ error: 'wrong_stage' }, 409, origin);
      // Already closing: nothing starts here. The owner restarts a failed or stopped handover from the Floor.
      if (closed === 'already') return json({ closing: true }, 200, origin);
      await raiseAlert(deps, { orderId: o.id, kind: 'client_happy', dedupeKey: `client_happy:${o.id}`, order: { number: o.number, plan: o.plan } })
        .catch(() => console.warn('alert_failed', 'client_happy'));
      const { outcome } = await startAndDispatch(deps, o.id, 'handover', 'auto', null);
      if (outcome !== 'dispatched') console.warn('finish_handover', outcome);
      return json({ closing: true }, 200, origin);
    }

    return json({ error: 'bad_request' }, 400, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
