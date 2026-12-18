import { endpoint, json, readJson } from '../_shared/http.ts';
import { dbFromEnv, type AlertKind, type Deps, type KeyDate, type OwnerSettings } from '../_shared/db.ts';
import { requireOwner } from '../_shared/owner.ts';
import { ALERT_STYLE, PUSHOVER_SOUNDS } from '../_shared/alerts.ts';

const MAX_KEY_DATES = 10;
const MAX_KEY = 40;
const MAX_LABEL = 60;
const MAX_DOC = 120;
// Must match the check constraint in migration 0022 and IDLE_CHOICES in apps/floor/src/idle.ts.
const IDLE_CHOICES = [1, 5, 10, 15, 30];
const MAX_EXTRA = 2000; // settings.handover_extra's check (0023), in code points as SQL length() counts
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const validDate = (s: string) => ISO_DATE.test(s) && new Date(s + 'T00:00:00Z').toISOString().startsWith(s);

function keyDates(v: unknown): KeyDate[] | null {
  if (!Array.isArray(v) || v.length > MAX_KEY_DATES) return null;
  const out: KeyDate[] = [];
  for (const k of v) {
    if (!isObj(k) || typeof k.key !== 'string' || typeof k.label !== 'string' || typeof k.expires !== 'string' || typeof k.doc !== 'string') return null;
    if (k.key === '' || k.key.length > MAX_KEY || k.label === '' || k.label.length > MAX_LABEL || k.doc.length > MAX_DOC || !validDate(k.expires)) return null;
    out.push({ key: k.key, label: k.label, expires: k.expires, doc: k.doc });
  }
  return out;
}

const int = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
const PATH2_KEYS = ['rateCents', 'marginPct', 'baseCents', 'baseHours', 'recBaseCents', 'recBaseHours', 'slots', 'weeklyHours', 'paused'];

/** The whole Path 2 object, in the ranges of the settings checks (0030, 0037); null when any part is missing, extra or out of range. */
function path2(v: unknown): OwnerSettings['path2'] | null {
  if (!isObj(v) || Object.keys(v).length !== PATH2_KEYS.length || !PATH2_KEYS.every((k) => Object.hasOwn(v, k))) return null;
  const { rateCents, marginPct, baseCents, baseHours, recBaseCents, recBaseHours, slots, weeklyHours, paused } = v;
  if (!int(rateCents, 1000, 50000) || !int(marginPct, 0, 100) || !int(slots, 1, 5) || !int(weeklyHours, 1, 60) || typeof paused !== 'boolean') return null;
  if (!int(baseCents, 0, 100000) || !int(baseHours, 0, 20) || !int(recBaseCents, 0, 100000) || !int(recBaseHours, 0, 20)) return null;
  return { rateCents, marginPct, baseCents, baseHours, recBaseCents, recBaseHours, slots, weeklyHours, paused };
}

function alertSounds(v: unknown): OwnerSettings['alertSounds'] | null {
  if (!isObj(v)) return null;
  const out: Partial<Record<AlertKind, string>> = {};
  for (const [kind, sound] of Object.entries(v)) {
    if (!Object.hasOwn(ALERT_STYLE, kind) || typeof sound !== 'string' || !(PUSHOVER_SOUNDS as readonly string[]).includes(sound)) return null;
    out[kind as AlertKind] = sound;
  }
  return out;
}

/** The settings and this month's AI spend estimate; a spend that cannot be read is null, never a failed answer. */
async function withSpend(deps: Deps) {
  const [settings, spent] = await Promise.all([
    deps.db.getOwnerSettings(),
    deps.db.aiSpendMonth().catch(() => {
      console.warn('ai_spend_read_failed');
      return null;
    }),
  ]);
  return { ...settings, aiSpendMonthUsd: spent };
}

/**
 * GET (owner only) -> OwnerSettings { smsEnabled, keyDates, alertSounds, briefHours, briefAutoHours, idleMinutes, handoverAutoHours,
 * handoverExtra, path2, aiMonthlyLimitUsd } plus aiSpendMonthUsd (read only: our estimate of this UTC month's Claude spend,
 * ai_spend_month; null when it could not be read).
 * POST a partial of those (owner only) changes the fields given and answers with all of them:
 *   keyDates     at most 10 of { key, label (1-60), expires (a real YYYY-MM-DD date), doc (at most 120) }
 *   alertSounds  { <alert kind>: <Pushover built-in sound> }, replacing the whole map
 *   briefHours   a whole number, 24 to 168
 *   briefAutoHours  a whole number, 1 to 23: hours after a draft is ready before its brief goes out by itself
 *   idleMinutes  1, 5, 10, 15 or 30: minutes before the Floor signs the owner out when idle
 *   handoverAutoHours  a whole number, 1 to 47: hours after Handover ready before the handover sends by itself
 *   handoverExtra      the handover email's optional block, trimmed, at most 2,000 characters ('' removes it)
 *   smsEnabled   boolean; switching it on needs the TWILIO_* secrets (else 409 sms_not_configured)
 *   aiMonthlyLimitUsd  the Console's monthly spend limit, whole dollars 1 to 10000, or null (the 75% and 90% warnings off)
 *   path2        the whole Path 2 object: rateCents 1000 to 50000 (cents an hour past the base), marginPct 0 to 100,
 *                baseCents and recBaseCents 0 to 100000 (the full and recommended versions' base price), baseHours and
 *                recBaseHours 0 to 20 (the hours each base covers), slots (jobs in
 *                progress at once) 1 to 5, weeklyHours 1 to 60, paused (no quote with new briefs); all whole numbers
 * 400 bad_request (an unknown field counts) writes nothing.
 */
export function makeHandler(deps: Deps) {
  return endpoint('owner-settings', async (req, origin) => {
    const owner = await requireOwner(deps, req, origin);
    if (owner instanceof Response) return owner;
    if (req.method === 'GET') return json(await withSpend(deps), 200, origin);

    const bad = () => json({ error: 'bad_request' }, 400, origin);
    const b = await readJson(req);
    if (!b || Object.keys(b).some((k) => !['smsEnabled', 'keyDates', 'alertSounds', 'briefHours', 'briefAutoHours', 'idleMinutes', 'handoverAutoHours', 'handoverExtra', 'path2', 'aiMonthlyLimitUsd'].includes(k))) return bad();
    const patch: Partial<OwnerSettings> = {};
    if (b.smsEnabled !== undefined) {
      if (typeof b.smsEnabled !== 'boolean') return bad();
      patch.smsEnabled = b.smsEnabled;
    }
    if (b.keyDates !== undefined) {
      const k = keyDates(b.keyDates);
      if (!k) return bad();
      patch.keyDates = k;
    }
    if (b.alertSounds !== undefined) {
      const s = alertSounds(b.alertSounds);
      if (!s) return bad();
      patch.alertSounds = s;
    }
    if (b.briefHours !== undefined) {
      if (typeof b.briefHours !== 'number' || !Number.isInteger(b.briefHours) || b.briefHours < 24 || b.briefHours > 168) return bad();
      patch.briefHours = b.briefHours;
    }
    if (b.briefAutoHours !== undefined) {
      const h = b.briefAutoHours;
      if (typeof h !== 'number' || !Number.isInteger(h) || h < 1 || h > 23) return bad();
      patch.briefAutoHours = h;
    }
    if (b.idleMinutes !== undefined) {
      if (typeof b.idleMinutes !== 'number' || !IDLE_CHOICES.includes(b.idleMinutes)) return bad();
      patch.idleMinutes = b.idleMinutes;
    }
    if (b.handoverAutoHours !== undefined) {
      const h = b.handoverAutoHours;
      if (typeof h !== 'number' || !Number.isInteger(h) || h < 1 || h > 47) return bad();
      patch.handoverAutoHours = h;
    }
    if (b.handoverExtra !== undefined) {
      if (typeof b.handoverExtra !== 'string') return bad();
      const extra = b.handoverExtra.trim();
      if ([...extra].length > MAX_EXTRA) return bad();
      patch.handoverExtra = extra;
    }
    if (b.aiMonthlyLimitUsd !== undefined) {
      const v = b.aiMonthlyLimitUsd;
      if (v !== null && !int(v, 1, 10000)) return bad();
      patch.aiMonthlyLimitUsd = v;
    }
    if (b.path2 !== undefined) {
      const p = path2(b.path2);
      if (!p) return bad();
      patch.path2 = p;
    }
    if (patch.smsEnabled === true && !['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM'].every((k) => deps.env(k))) {
      return json({ error: 'sms_not_configured' }, 409, origin);
    }
    await deps.db.updateOwnerSettings(patch);
    return json(await withSpend(deps), 200, origin);
  }, { get: true });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
