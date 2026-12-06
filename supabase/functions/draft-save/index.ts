import { hashToken, newToken } from '../_shared/tokens.ts';
import { clientIp, endpoint, json, readJson } from '../_shared/http.ts';
import { rateLimit, verifyTurnstile } from '../_shared/guard.ts';
import { dbFromEnv, type Deps } from '../_shared/db.ts';
import { sendEmail } from '../_shared/email.ts';

const DAY = 86_400_000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PLANS = ['starter', 'two_weeks', 'thirty_days'];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function makeHandler(deps: Deps) {
  return endpoint('draft-save', async (req, origin) => {
    const ip = clientIp(req);
    if (!(await rateLimit(deps.db, `save:${ip}`, 20, 60, deps.now))) return json({ error: 'rate_limited' }, 429, origin);

    const b = await readJson(req);
    if (!b) return json({ error: 'bad_request' }, 400, origin);
    if (!(await verifyTurnstile(String(b.turnstile ?? ''), ip, deps.env('TURNSTILE_SECRET') ?? '', deps.fetch))) {
      return json({ error: 'turnstile_failed' }, 403, origin);
    }
    if (!isObj(b.answers)) return json({ error: 'bad_request' }, 400, origin);
    const email = typeof b.email === 'string' && b.email ? b.email.trim() : null;
    if (email && !EMAIL_RE.test(email)) return json({ error: 'bad_email' }, 400, origin);
    if (b.plan != null && !PLANS.includes(b.plan as string)) return json({ error: 'bad_plan' }, 400, origin);
    const plan = typeof b.plan === 'string' ? b.plan : null;
    const source = typeof b.source === 'string' ? b.source.slice(0, 64) : null;
    const clientSummary = isObj(b.summary) ? b.summary : null;
    // answersHash is server-owned (set by summarize): ignore the client's value, keep the stored one
    const withHash = (prev: unknown): Record<string, unknown> | null => {
      if (!clientSummary) return null;
      const { answersHash: _drop, ...rest } = clientSummary;
      const h = isObj(prev) ? prev.answersHash : undefined;
      return typeof h === 'string' ? { ...rest, answersHash: h } : rest;
    };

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
        answers: b.answers,
        ...('summary' in b ? { summary: withHash(d.summary) } : {}),
        ...('plan' in b ? { plan } : {}),
        ...(source ? { source } : {}),
        ...(email ? { email } : {}),
      });
      expiresAt = d.expires_at;
    } else {
      token = newToken();
      expiresAt = new Date(deps.now().getTime() + 7 * DAY).toISOString();
      emailIsNew = !!email;
      await deps.db.insertDraft({
        resume_hash: await hashToken(token), email, answers: b.answers, uploads: [], // uploads are server-owned (upload-url)
        summary: withHash(null), plan, source, expires_at: expiresAt,
      });
    }

    if (email && emailIsNew) {
      const emailKey = 'email:' + await hashToken(email.toLowerCase());
      if (!(await rateLimit(deps.db, emailKey, 3, 3600, deps.now))) {
        console.warn('draft_email_skipped_rate_limit');
      } else try {
        await sendEmail(email, 'draft_saved', { link: `https://ninthwindow.app/#resume-${token}` },
          { apiKey: deps.env('RESEND_API_KEY') ?? '', from: deps.env('EMAIL_FROM') ?? '' }, deps.fetch);
      } catch { console.warn('draft_email_failed'); } // draft is saved; never log the address
    }
    return json({ resumeToken: token, expiresAt }, 200, origin);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
