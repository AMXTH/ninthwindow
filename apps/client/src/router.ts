import { useSyncExternalStore } from 'react';
import { QUESTIONS } from '@ninthwindow/shared';

/**
 * Hash routes. Links the backend emails are `https://ninthwindow.app/#order-<token>` and `#resume-<token>`
 * (supabase/functions/_shared/orders.ts), so these spellings are a contract: change them together.
 */
export type Route =
  | { name: 'home' }
  | { name: 'q'; id: string }
  | { name: 'refs' }
  | { name: 'summary' }
  | { name: 'plan' }
  /** Stripe's return (`#paid-<Checkout Session id>`, checkout success_url); plain `#paid` still works. */
  | { name: 'paid'; sessionId?: string }
  | { name: 'order'; token: string }
  | { name: 'resume'; token: string }
  /** A widget app's link (`#start-eight-windows`): skips Home, records the source, opens the first question. */
  | { name: 'start'; app: string };

const SIMPLE = new Set(['home', 'refs', 'summary', 'plan', 'paid']);
/** Order and resume tokens are base64url (43 chars today); anything else is not a token. */
const TOKEN = /^[A-Za-z0-9_-]{1,128}$/;
/** A Stripe Checkout Session id: `cs_` then base62 or underscores, 255 characters at most. */
const SESSION_ID = /^cs_[A-Za-z0-9_]{1,252}$/;
const APP = /^[a-z0-9][a-z0-9-]{0,63}$/;
const QUESTION_IDS = new Set(QUESTIONS.map((q) => q.id));

const HOME: Route = { name: 'home' };

export function parseRoute(hash: string): Route {
  const h = hash.replace(/^#/, '');
  if (SIMPLE.has(h)) return { name: h } as Route;
  const dash = h.indexOf('-');
  if (dash < 0) return HOME;
  const head = h.slice(0, dash);
  const rest = h.slice(dash + 1);
  switch (head) {
    case 'q':
      return QUESTION_IDS.has(rest) ? { name: 'q', id: rest } : HOME;
    case 'order':
    case 'resume':
      return TOKEN.test(rest) ? { name: head, token: rest } : HOME;
    case 'start':
      return APP.test(rest) ? { name: 'start', app: rest } : HOME;
    case 'paid':
      return SESSION_ID.test(rest) ? { name: 'paid', sessionId: rest } : HOME;
    default:
      return HOME;
  }
}

export function hrefOf(r: Route): string {
  switch (r.name) {
    case 'q': return `#q-${r.id}`;
    case 'order': return `#order-${r.token}`;
    case 'resume': return `#resume-${r.token}`;
    case 'start': return `#start-${r.app}`;
    case 'paid': return r.sessionId ? `#paid-${r.sessionId}` : '#paid';
    default: return `#${r.name}`;
  }
}

/** The hash to `location.replace` with when the current one is not canonical (unknown or invalid → `#home`), else null. */
export function canonicalHash(hash: string): string | null {
  const r = parseRoute(hash);
  if (r.name === 'start') return null; // the app records the source, then opens the first question
  const href = hrefOf(r);
  return href === hash ? null : href;
}

/** The route with any token (or Checkout Session id) blanked out: safe for dev notes, logs and analytics. Tokens never
 * leave the URL bar. */
export function redactedHref(r: Route): string {
  if (r.name === 'order' || r.name === 'resume') return `#${r.name}-…`;
  if (r.name === 'paid' && r.sessionId) return '#paid-…';
  return hrefOf(r);
}

export function go(r: Route, opts: { replace?: boolean } = {}): void {
  const href = hrefOf(r);
  if (opts.replace) location.replace(href);
  else location.hash = href;
}

const subscribe = (fn: () => void) => {
  addEventListener('hashchange', fn);
  return () => removeEventListener('hashchange', fn);
};
const snapshot = () => location.hash;

/** The current route; re-renders on every hash change. */
export function useRoute(): Route {
  return parseRoute(useSyncExternalStore(subscribe, snapshot));
}
