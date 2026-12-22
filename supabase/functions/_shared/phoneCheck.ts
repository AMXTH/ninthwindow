import type { BuildRow, Quality } from './db.ts';

/** One thing to check with the app on a real phone. `serious`: a fault the quality checks found and could not get fixed. */
export interface PhoneItem { id: string; text: string; serious: boolean }

const MAX = { tried: 20, faults: 24, phone: 8, line: 220, where: 60 };
const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() !== '' && [...v].length <= max ? v.trim() : null);
const strings = (v: unknown, n: number): string[] | null => {
  if (!Array.isArray(v) || v.length > n) return null;
  const out = v.map((x) => str(x, MAX.line));
  return out.every((x) => x !== null) ? out as string[] : null;
};

/** The studio's quality report (scripts/quality.mjs), checked; null when it is not that. */
export function readQuality(x: unknown): Quality | null {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const q = x as Record<string, unknown>;
  const tried = strings(q.tried, MAX.tried);
  const phone = strings(q.phone, MAX.phone);
  if (typeof q.tested !== 'boolean' || !tried || !phone || !Array.isArray(q.faults) || q.faults.length > MAX.faults) return null;
  if (!Number.isSafeInteger(q.rounds) || (q.rounds as number) < 0 || (q.rounds as number) > 5) return null;
  const faults: Quality['faults'] = [];
  for (const f of q.faults as Record<string, unknown>[]) {
    const where = str(f?.where, MAX.where);
    const what = str(f?.what, MAX.line);
    if (!where || !what || (f.severity !== 'serious' && f.severity !== 'minor')) return null;
    faults.push({ severity: f.severity, where, what });
  }
  return { tested: q.tested, rounds: q.rounds as number, tried, faults, phone };
}

/**
 * The owner's checklist for a build: the same few for every app, then what only a real phone can answer for this one (the
 * tester's list), then each serious fault still there. The ids are the item's place, so they hold for a build for good
 * (its report never changes).
 */
export function phoneItems(b: Pick<BuildRow, 'quality'>): PhoneItem[] {
  const q = b.quality ?? null;
  const items: PhoneItem[] = [
    { id: 'open', text: 'Open the preview on your phone. The first screen looks finished and everything on it works.', serious: false },
    { id: 'main', text: 'Do the main thing the app is for, start to finish, the way the client would.', serious: false },
    { id: 'again', text: 'Close the app and open it again. What you made is still there.', serious: false },
  ];
  if (q?.phone.length) q.phone.forEach((text, i) => items.push({ id: `p${i}`, text, serious: false }));
  else items.push({ id: 'senses', text: 'If it uses sound, the microphone or the camera, try each one and check what comes out.', serious: false });
  if (!q?.tested) items.push({ id: 'untested', text: 'The tester did not check this build. Try every feature the client was promised yourself.', serious: true });
  q?.faults.forEach((f, i) => {
    if (f.severity === 'serious') items.push({ id: `f${i}`, text: `Found and not fixed. ${f.where}: ${f.what}. Tick only if it is fine after all.`.replace('..', '.'), serious: true });
  });
  return items;
}

/** The ticks that count: known ids, each once. */
export const ticksOf = (b: Pick<BuildRow, 'quality' | 'phone_check'>): string[] => {
  const ids = new Set(phoneItems(b).map((i) => i.id));
  return [...new Set(Array.isArray(b.phone_check) ? b.phone_check : [])].filter((t) => ids.has(t));
};
export const phoneChecked = (b: Pick<BuildRow, 'quality' | 'phone_check'>): boolean => ticksOf(b).length === phoneItems(b).length;

/**
 * The build whose phone check stands before a send: the one behind `url` when it is one of them, else the newest that
 * finished ok. `builds` are the order's, oldest first; `pick` says which kinds count. Null when none ran (built by hand).
 */
export function buildToCheck(builds: BuildRow[], pick: (b: BuildRow) => boolean, url?: string): BuildRow | null {
  const ok = builds.filter((b) => pick(b) && b.status === 'ok');
  const same = (u: string | null) => !!u && !!url && u.replace(/\/+$/, '') === url.replace(/\/+$/, '');
  return ok.findLast((b) => same(b.preview_url)) ?? ok.at(-1) ?? null;
}

/** What the Floor shows for it. */
export const phoneCheckView = (b: BuildRow | null) => b && {
  buildId: b.id, items: phoneItems(b), ticks: ticksOf(b),
  quality: b.quality ? { tested: b.quality.tested, rounds: b.quality.rounds, tried: b.quality.tried, faults: b.quality.faults } : null,
};
