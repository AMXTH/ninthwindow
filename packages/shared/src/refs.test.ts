import { expect, test } from 'vitest';
import { normaliseRefUrl, validRefLink, validRefLinks } from './refs.ts';

const ok = { url: 'https://example.com/look', note: 'this colour' };

test('accepts https links with a note up to the limits', () => {
  expect(validRefLink(ok)).toBe(true);
  expect(validRefLink({ url: 'https://a.co/' + 'x'.repeat(487), note: 'n'.repeat(300) })).toBe(true);
  expect(validRefLinks([])).toBe(true);
  expect(validRefLinks(Array(10).fill(ok))).toBe(true);
});

test('refuses anything else', () => {
  for (const bad of [
    { url: 'http://example.com', note: '' },
    { url: 'javascript:alert(1)', note: '' },
    { url: 'https://localhost/x', note: '' },
    { url: 'https://user:pw@example.com', note: '' },
    { url: 'not a url', note: '' },
    { url: 'https://a.co/' + 'x'.repeat(488), note: '' },
    { url: ok.url, note: 'n'.repeat(301) },
    { url: ok.url },
    { url: 1, note: '' },
    null,
    [ok],
  ]) expect(validRefLink(bad)).toBe(false);
  expect(validRefLinks(Array(11).fill(ok))).toBe(false);
  expect(validRefLinks(ok)).toBe(false);
  expect(validRefLinks([ok, { url: 'ftp://x.co', note: '' }])).toBe(false);
});

test('only the normalised https://host/... form is valid; normaliseRefUrl produces it', () => {
  expect(validRefLink({ url: 'https://example.com', note: '' })).toBe(false); // href is https://example.com/
  expect(validRefLink({ url: 'https://example.com/', note: '' })).toBe(true);
  expect(validRefLink({ url: 'https:////evil.com', note: '' })).toBe(false);
  expect(validRefLink({ url: 'https:evil.com', note: '' })).toBe(false);
  expect(validRefLink({ url: 'HTTPS://Example.com/A', note: '' })).toBe(false);
  expect(normaliseRefUrl('example.com/look')).toBe('https://example.com/look');
  expect(normaliseRefUrl('  https://Example.com ')).toBe('https://example.com/');
  expect(normaliseRefUrl('https:////evil.com')).toBe('https://evil.com/');
  expect(normaliseRefUrl('https:evil.com')).toBe('https://evil.com/');
  expect(normaliseRefUrl('http://example.com')).toBeNull();
  expect(normaliseRefUrl('javascript:alert(1)')).toBeNull();
  expect(normaliseRefUrl('https://localhost/')).toBeNull();
  expect(normaliseRefUrl('')).toBeNull();
});
