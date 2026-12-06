import { hashToken, newToken } from '../../../packages/shared/src/tokens.ts';
import { clientIp, endpoint, json, readJson } from '../_shared/http.ts';
import { rateLimit, verifyTurnstile } from '../_shared/guard.ts';
import { dbFromEnv, type Db } from '../_shared/db.ts';
import { sendEmail } from '../_shared/email.ts';

export interface Deps {
  db: Db;
  fetch: typeof fetch;
  now: () => Date;
  env: (k: string) => string | undefined;
}

const DAY = 86_400_000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function makeHandler(deps: Deps) {
  return endpoint(async (req, origin) => {
    const ip = clientIp(req);
    if (!(await rateLimit(deps.db, `save:${ip}`, 20, 60, deps.now))) return json({ error: 'rate_limited' }, 429, origin);

    const b = await readJson(req);
    if (!b) return json({ error: 'bad_request' }, 400, origin);
    if (!(await verifyTurnstile(String(b.turnstile ?? ''), ip, deps.env('TURNSTILE_SECRET') ?? '', deps.fetch))) {
      return json({ error: 'turnstile_failed' }, 403, origin);
    }
    if (!isObj(b.answers) || !Array.isArray(b.uploads)) return json({ error: 'bad_request' }, 400, origin);
    const email = typeof b.email === 'string' && b.email ? b.email.trim() : null;
    if (email && !EMAIL_RE.test(email)) return json({ error: 'bad_email' }, 400, origin);
    const plan = typeof b.plan === 'string' ? b.plan : null;
    const source = typeof b.source === 'string' ? b.source.slice(0, 64) : null;
    const summary = isObj(b.summary) ? b.summary : null;

    let token = typeof b.resumeToken === 'string' ? b.resumeToken : '';
    let expiresAt: string;
    let emailIsNew = false;

    if (token) {
      const hash = await hashToken(token);
      const d = await deps.db.findDraftByHash(hash);
      if (!d) return json({ error: 'not_found' }, 404, origin);
      if (new Date(d.expires_at) <= deps.now()) return json({ error: 'expired' }, 410, origin);
      emailIsNew = !!email && d.email !== email;
      await deps.db.updateDraft(hash, {
        answers: b.answers, uploads: b.uploads, summary, plan, source: source ?? d.source,
        ...(email ? { email } : {}),
      });
      expiresAt = d.expires_at;
    } else {
      token = newToken();
      expiresAt = new Date(deps.now().getTime() + 7 * DAY).toISOString();
      emailIsNew = !!email;
      await deps.db.insertDraft({
        resume_hash: await hashToken(token), email, answers: b.answers, uploads: b.uploads,
        summary, plan, source, expires_at: expiresAt,
      });
    }

    if (email && emailIsNew) {
      try {
        await sendEmail(email, 'draft_saved', { link: `https://ninthwindow.app/#resume-${token}` },
          { apiKey: deps.env('RESEND_API_KEY') ?? '', from: deps.env('EMAIL_FROM') ?? '' }, deps.fetch);
      } catch { /* the draft is saved; a failed email must not lose it */ }
    }
    return json({ resumeToken: token, expiresAt }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
