import { describe, expect, it } from 'vitest';
import { canonicalHash, hrefOf, parseRoute } from './router.ts';

const ID = '0b7c3c1e-5f6a-4d2b-9a8e-1c2d3e4f5a6b';

describe('floor routes', () => {
  it('reads #floor, #orders, #order-<id> and #settings', () => {
    expect(parseRoute('#floor')).toEqual({ name: 'floor' });
    expect(parseRoute('#orders')).toEqual({ name: 'orders' });
    expect(parseRoute('#settings')).toEqual({ name: 'settings' });
    expect(parseRoute('#clients')).toEqual({ name: 'clients' });
    expect(parseRoute(`#order-${ID}`)).toEqual({ name: 'order', id: ID });
  });

  it('reads #orders-<stage> as the Orders screen on that stage; an unknown stage is plain Orders', () => {
    expect(parseRoute('#orders-testing')).toEqual({ name: 'orders', stage: 'testing' });
    expect(parseRoute('#orders-submitted')).toEqual({ name: 'orders', stage: 'submitted' });
    expect(parseRoute('#orders-nope')).toEqual({ name: 'orders' });
    expect(parseRoute('#orders-')).toEqual({ name: 'orders' });
    expect(hrefOf({ name: 'orders', stage: 'brief' })).toBe('#orders-brief');
    expect(hrefOf({ name: 'orders' })).toBe('#orders');
    expect(canonicalHash('#orders-nope')).toBe('#orders');
  });

  it('reads the Plan tab and its views; an unknown view is the plan itself', () => {
    expect(parseRoute('#plan')).toEqual({ name: 'plan', view: '' });
    expect(parseRoute('#plan-notes')).toEqual({ name: 'plan', view: 'notes' });
    expect(parseRoute('#plan-w-company')).toEqual({ name: 'plan', view: 'w-company' });
    expect(canonicalHash('#plan-nope')).toBe('#plan');
    for (const h of ['#plan', '#plan-next', '#plan-w-company']) expect(hrefOf(parseRoute(h))).toBe(h);
  });

  it('anything else is the Floor', () => {
    for (const h of ['', '#', '#home', '#order-', '#order-not-an-id', '#order-../x', '#access_token=abc&type=magiclink']) {
      expect(parseRoute(h), h).toEqual({ name: 'floor' });
    }
  });

  it('writes each route back the same way', () => {
    for (const h of ['#floor', '#orders', '#orders-brief', '#clients', '#settings', `#order-${ID}`]) expect(hrefOf(parseRoute(h))).toBe(h);
  });

  it('says when the address should be tidied, but never while it still holds a sign-in link', () => {
    expect(canonicalHash('#floor')).toBeNull();
    expect(canonicalHash('')).toBe('#floor');
    expect(canonicalHash('#nonsense')).toBe('#floor');
    expect(canonicalHash('#access_token=abc&refresh_token=def')).toBeNull();
    expect(canonicalHash('#error=access_denied&error_code=otp_expired')).toBeNull();
  });
});
