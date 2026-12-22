import { useSyncExternalStore } from 'react';
import type { Stage } from './api.ts';
import { STAGES } from './screens/stages.ts';

/** The Floor's hash routes. Unknown or invalid hashes are the Floor. */
export type Route =
  | { name: 'floor' }
  /** The order list, optionally on one stage (`#orders-brief`). */
  | { name: 'orders'; stage?: Stage }
  /** One order, by its id (a uuid, as owner-order and owner-floor send it). */
  | { name: 'order'; id: string }
  /** Find, correct or delete a client's data (owner-client). */
  | { name: 'clients' }
  /** The business plan (plan/Plan.tsx): '' its windows, 'w-<id>' one window, 'next', 'notes' or 'dates'. */
  | { name: 'plan'; view: string }
  | { name: 'settings' };

const SIMPLE = new Set(['floor', 'orders', 'clients', 'settings']);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VIEW = /^(next|notes|dates|w-[a-z0-9-]{1,40})$/;
const FLOOR: Route = { name: 'floor' };

export function parseRoute(hash: string): Route {
  const h = hash.replace(/^#/, '');
  if (SIMPLE.has(h)) return { name: h } as Route;
  if (h === 'plan') return { name: 'plan', view: '' };
  if (h.startsWith('plan-')) return { name: 'plan', view: VIEW.test(h.slice(5)) ? h.slice(5) : '' };
  if (h.startsWith('orders-')) {
    const stage = STAGES.find((x) => x === h.slice(7));
    return stage ? { name: 'orders', stage } : { name: 'orders' };
  }
  if (h.startsWith('order-') && ID.test(h.slice(6))) return { name: 'order', id: h.slice(6) };
  return FLOOR;
}

export function hrefOf(r: Route): string {
  if (r.name === 'order') return `#order-${r.id}`;
  if (r.name === 'orders' && r.stage) return `#orders-${r.stage}`;
  if (r.name === 'plan' && r.view) return `#plan-${r.view}`;
  return `#${r.name}`;
}

/**
 * An email-link sign-in arrives with its tokens, or its error, in the hash; Supabase Auth reads them (auth.ts) and the
 * address is tidied after.
 */
export const isAuthHash = (hash: string) => /(^#?|&)(access_token|error|error_code|error_description)=/.test(hash);

/** The hash to `location.replace` with when the current one is not canonical, else null (and never a sign-in link). */
export function canonicalHash(hash: string): string | null {
  if (isAuthHash(hash)) return null;
  const href = hrefOf(parseRoute(hash));
  return href === hash ? null : href;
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
