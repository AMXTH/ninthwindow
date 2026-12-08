import { describe, expect, it } from 'vitest';
import { siteFor } from './site.ts';

describe('siteFor', () => {
  it('production at / is NinthWindow, scope /, and keeps its service worker away from the /dev/ preview', () => {
    const s = siteFor(undefined);
    expect(s.base).toBe('/');
    expect(s.manifest).toMatchObject({ id: '/', name: 'NinthWindow', short_name: 'NinthWindow', start_url: '/', scope: '/' });
    expect(s.manifest.icons.map((i) => i.src)).toEqual(['/icons/icon-192.png', '/icons/icon-512.png', '/icons/maskable-512.png']);
    expect(s.navigateFallback).toBe('/index.html');
    expect(s.title).toBe('NinthWindow');
    expect(s.navigateFallbackDenylist.some((r) => r.test('/dev/'))).toBe(true);
    expect(s.navigateFallbackDenylist.some((r) => r.test('/dev/index.html'))).toBe(true);
    // typed without the slash: Pages redirects /dev to /dev/, but only if the root worker leaves the navigation alone
    expect(s.navigateFallbackDenylist.some((r) => r.test('/dev'))).toBe(true);
    expect(s.navigateFallbackDenylist.some((r) => r.test('/devices'))).toBe(false);
    expect(s.navigateFallbackDenylist.some((r) => r.test('/'))).toBe(false);
    // the owner's Floor (/floor/) is a separate app too: the root worker leaves its pages alone
    expect(s.navigateFallbackDenylist.map(String)).toEqual([String(/^\/dev(\/|$)/), String(/^\/floor(\/|$)/)]);
    expect(s.navigateFallbackDenylist.some((r) => r.test('/floor/'))).toBe(true);
    expect(s.navigateFallbackDenylist.some((r) => r.test('/floor'))).toBe(true);
    expect(s.navigateFallbackDenylist.some((r) => r.test('/floorplan'))).toBe(false);
  });

  it('the /dev/ preview is a separate app: its own name, id, scope, icons and fallback', () => {
    const s = siteFor('/dev/');
    expect(s.base).toBe('/dev/');
    expect(s.manifest).toMatchObject({ id: '/dev/', name: 'NinthWindow (dev)', short_name: 'NW dev', start_url: '/dev/', scope: '/dev/' });
    expect(s.manifest.icons.every((i) => i.src.startsWith('/dev/icons/'))).toBe(true);
    expect(s.navigateFallback).toBe('/dev/index.html');
    expect(s.title).toBe('NinthWindow (dev)');
    expect(s.navigateFallbackDenylist).toEqual([]);
  });

  it("the Floor at /floor/ is the owner's app: NinthWindow Floor, short name Floor, id and scope /floor/", () => {
    const s = siteFor('/floor/', 'floor');
    expect(s.base).toBe('/floor/');
    expect(s.title).toBe('NinthWindow Floor');
    expect(s.manifest).toMatchObject({ id: '/floor/', name: 'NinthWindow Floor', short_name: 'Floor', start_url: '/floor/', scope: '/floor/' });
    expect(s.manifest.icons.map((i) => i.src)).toEqual(['/floor/icons/icon-192.png', '/floor/icons/icon-512.png', '/floor/icons/maskable-512.png']);
    expect(s.navigateFallback).toBe('/floor/index.html');
    // its own worker's scope is /floor/: nothing under it to leave alone
    expect(s.navigateFallbackDenylist).toEqual([]);
  });

  it("the app defaults to the client, so the client's own call is unchanged", () => {
    expect(siteFor('/dev/', 'client')).toEqual(siteFor('/dev/'));
    expect(siteFor(undefined, 'client').manifest.name).toBe('NinthWindow');
  });

  it('refuses a base that is not a plain /path/', () => {
    for (const bad of ['dev', '/dev', 'dev/', '//evil.test/', '/a b/', 'https://x.test/', '/../']) {
      expect(() => siteFor(bad), bad).toThrow(/NW_BASE/);
    }
    expect(siteFor('').base).toBe('/');
  });
});
