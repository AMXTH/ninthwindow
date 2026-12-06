import { expect, test } from 'vitest';
import { hashToken, newToken } from './tokens.ts';

test('tokens are 43 chars base64url and hash deterministically', async () => {
  const t = newToken();
  expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(await hashToken(t)).toBe(await hashToken(t));
  expect(await hashToken(t)).toMatch(/^[0-9a-f]{64}$/);
});
test('tokens differ and hash matches known SHA-256', async () => {
  expect(newToken()).not.toBe(newToken());
  expect(await hashToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
