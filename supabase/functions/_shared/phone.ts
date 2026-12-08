// In-tree copy of packages/shared/src/phone.ts (edge functions bundle only this folder). phone.test.ts checks for drift.
/** The consent line shown beside the phone field, and the version stored with the client's consent. */
export const SMS_CONSENT_V1 = 'Order updates only, never marketing. Msg & data rates may apply. Reply STOP to opt out.';
export const SMS_CONSENT_VERSION = 'v1';

/**
 * A US mobile number as E.164 (`+1XXXXXXXXXX`), or null. Accepts 10 digits, or 11 starting with 1 (optionally with a
 * leading +), with any spaces, dots, dashes or brackets between them. Anything else is refused.
 */
export function normaliseUsPhone(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw.trim().replace(/[\s.\-()]/g, '');
  const m = /^\+?(\d+)$/.exec(t);
  if (!m) return null;
  const d = m[1]!;
  if (t.startsWith('+') && !(d.length === 11 && d[0] === '1')) return null;
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d[0] === '1') return `+${d}`;
  return null;
}
