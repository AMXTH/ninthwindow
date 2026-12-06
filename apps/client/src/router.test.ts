import { describe, expect, it } from 'vitest';
import { canonicalHash, hrefOf, parseRoute, redactedHref } from './router.ts';

describe('parseRoute', () => {
  it('reads an order link', () => {
    expect(parseRoute('#order-abc')).toEqual({ name: 'order', token: 'abc' });
  });

  it('sends unknown routes home', () => {
    expect(parseRoute('#nonsense')).toEqual({ name: 'home' });
    expect(parseRoute('')).toEqual({ name: 'home' });
    expect(parseRoute('#')).toEqual({ name: 'home' });
  });

  it('reads the simple screens', () => {
    for (const name of ['home', 'refs', 'summary', 'plan', 'paid'] as const) {
      expect(parseRoute(`#${name}`)).toEqual({ name });
    }
  });

  it('reads a question by id, and sends an unknown question home', () => {
    expect(parseRoute('#q-purpose')).toEqual({ name: 'q', id: 'purpose' });
    expect(parseRoute('#q-not_a_question')).toEqual({ name: 'home' });
  });

  it('reads the resume link exactly as the backend emails it', () => {
    // supabase/functions/_shared/orders.ts: resumeLink = `${SITE}/#resume-${token}`; tokens are base64url
    const token = 'Ab-_09xYz-Ab-_09xYz-Ab-_09xYz-Ab-_09xYz-Ab';
    expect(parseRoute(`#resume-${token}`)).toEqual({ name: 'resume', token });
    expect(parseRoute(new URL(`https://ninthwindow.app/#resume-${token}`).hash)).toEqual({ name: 'resume', token });
  });

  it('refuses empty, overlong or non-base64url tokens', () => {
    expect(parseRoute('#order-')).toEqual({ name: 'home' });
    expect(parseRoute('#order-a b')).toEqual({ name: 'home' });
    expect(parseRoute(`#order-${'a'.repeat(129)}`)).toEqual({ name: 'home' });
    expect(parseRoute('#resume-<x>')).toEqual({ name: 'home' });
  });

  it('reads the Paid link Stripe returns to (#paid-<Checkout Session id>), and plain #paid', () => {
    // supabase/functions/checkout: success_url `${SITE}/#paid-{CHECKOUT_SESSION_ID}`
    const id = 'cs_test_a1B2c3D4e5F6g7H8i9J0_kLmN';
    expect(parseRoute(`#paid-${id}`)).toEqual({ name: 'paid', sessionId: id });
    expect(parseRoute('#paid')).toEqual({ name: 'paid' });
    expect(parseRoute(`#paid-cs_${'a'.repeat(252)}`)).toEqual({ name: 'paid', sessionId: `cs_${'a'.repeat(252)}` });
    for (const bad of ['#paid-', '#paid-cs_', '#paid-pi_123', '#paid-cs_a-b', `#paid-cs_${'a'.repeat(253)}`, '#paid-{CHECKOUT_SESSION_ID}']) {
      expect(parseRoute(bad), bad).toEqual({ name: 'home' });
    }
    expect(redactedHref(parseRoute(`#paid-${id}`))).toBe('#paid-…');
    expect(hrefOf(parseRoute(`#paid-${id}`))).toBe(`#paid-${id}`);
  });

  it('reads a widget-app start link', () => {
    expect(parseRoute('#start-eight-windows')).toEqual({ name: 'start', app: 'eight-windows' });
    expect(parseRoute('#start-')).toEqual({ name: 'home' });
    expect(parseRoute(`#start-${'x'.repeat(65)}`)).toEqual({ name: 'home' });
  });

  it('round-trips through hrefOf', () => {
    for (const h of ['#home', '#q-purpose', '#refs', '#summary', '#plan', '#paid', '#order-abc', '#resume-xyz', '#start-eight-windows']) {
      expect(hrefOf(parseRoute(h))).toBe(h);
    }
  });

  it('redacts tokens for anything that leaves the URL bar (dev notes go to a public repo)', () => {
    expect(redactedHref(parseRoute('#order-secretToken'))).toBe('#order-…');
    expect(redactedHref(parseRoute('#resume-secretToken'))).toBe('#resume-…');
    expect(redactedHref(parseRoute('#q-purpose'))).toBe('#q-purpose');
  });

  it('says which hashes to rewrite to their canonical form (unknown and invalid ones become #home)', () => {
    expect(canonicalHash('#nonsense')).toBe('#home');
    expect(canonicalHash('')).toBe('#home');
    expect(canonicalHash('#order-a b')).toBe('#home');
    expect(canonicalHash('#home')).toBeNull();
    expect(canonicalHash('#order-abc')).toBeNull();
    expect(canonicalHash('#start-eight-windows')).toBeNull(); // the app handles start links itself
  });
});
