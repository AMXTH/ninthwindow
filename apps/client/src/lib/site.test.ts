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

  it('refuses a base that is not a plain /path/', () => {
    for (const bad of ['dev', '/dev', 'dev/', '//evil.test/', '/a b/', 'https://x.test/', '/../']) {
      expect(() => siteFor(bad), bad).toThrow(/NW_BASE/);
    }
    expect(siteFor('').base).toBe('/');
  });
});
