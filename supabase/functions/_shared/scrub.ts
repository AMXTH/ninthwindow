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

/** A run of digits that may be a phone number: an optional +, digits joined by single spaces, dots, dashes or parens. */
const OUT_PHONE_RE = /\+?\(?\d(?:[ .\-]?\(?\)?[ .\-]?\d)+\)?/g;
/** A unit straight after a number list ("9 18 27 px", "120 240 ms") marks it as a measure, not a phone number. */
const UNIT_AFTER_RE = /^\s?(?:px|ms|s|dp|pt|em|rem|vh|vw|%|fps|kb|mb|x)\b/i;

/**
 * Claude's own text (a draft) going to the owner, the client and the build robot: emails out, and numbers that look like
 * phone numbers (a leading + with 7 to 15 digits, or 10 to 15 digits in at most 5 groups, at most one of them under 3
 * digits, and no unit after it). Angle brackets, arrows and quote marks stay (code like <HeroDial />, "->", Markdown
 * "> quotes"), and so do dates and number lists ("Spacing 9 18 27 36 54 px"). Control characters (not tab or newline)
 * go. Best-effort, like scrub(); scrub() stays the cleaner for text going to Claude.
 */
export function scrubOutput(s: string): string {
  return s
    // the punctuation after an address ("a@b.co, call") stays
    .replace(EMAIL_RE, (m) => `[removed]${m.match(/[.,;:!?'"]+$/)?.[0] ?? ''}`)
    .replace(OUT_PHONE_RE, (m, offset: number, whole: string) => {
      const groups = m.split(/\D+/).filter(Boolean);
      const digits = groups.join('').length;
      if (DATE_RE.test(m) || digits > 15) return m;
      if (m.startsWith('+')) return digits >= 7 ? '[removed]' : m;
      if (digits < 10 || groups.length > 5 || groups.filter((g) => g.length < 3).length > 1) return m;
      if (UNIT_AFTER_RE.test(whole.slice(offset + m.length))) return m;
      return '[removed]';
    })
    // deno-lint-ignore no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}
