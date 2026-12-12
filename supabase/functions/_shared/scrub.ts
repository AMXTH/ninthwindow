/** Shared by summarize and brief-draft: the same best-effort scrubbing of client text before and after Claude. */

const EMAIL_RE = /[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/g;
const PHONE_RE = /\+?\d[\d\s().\-]{5,}\d/g;
const DATE_RE = /^\d{1,4}[-.]\d{1,2}[-.]\d{1,4}$/;

/**
 * Best-effort removal of email addresses and phone-like numbers, plus angle brackets (our delimiters)
 * and control characters. Dates (2026-12-06) and plain numbers under 10 digits (a 1500000 budget) are kept.
 * This is a heuristic, not a guarantee; the real protection is that only answers are ever sent.
 */
export function scrub(s: string, max = 1500): string {
  return s
    .replace(EMAIL_RE, '[removed]')
    .replace(PHONE_RE, (m) => {
      const digits = m.replace(/\D/g, '').length;
      if (digits < 7 || DATE_RE.test(m)) return m;
      if (/^\d+$/.test(m) && digits < 10) return m;
      return '[removed]';
    })
    .replace(/[<>]/g, '')
    // deno-lint-ignore no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .slice(0, max);
}
