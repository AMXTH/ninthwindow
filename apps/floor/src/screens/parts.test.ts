import { expect, test } from 'vitest';
import { OwnerError } from '../api.ts';
import { failWords } from './parts.tsx';

const GENERIC = "Couldn't reach the server. Try again in a moment.";

test('failWords keeps plain words even when they start with a number', () => {
  expect(failWords(new OwnerError(0, 'photos', "1 of 3 photos didn't download. Try again."))).toBe("1 of 3 photos didn't download. Try again.");
  expect(failWords(new OwnerError(0, 'timeout', 'The server took too long to answer. Try again.'))).toBe('The server took too long to answer. Try again.');
});

test('failWords says nothing after a sign-out, and the general words when there are no plain words', () => {
  expect(failWords(new OwnerError(401, 'signed_out', 'You were signed out.'))).toBeNull();
  expect(failWords(new OwnerError(403, 'not_owner'))).toBeNull();
  expect(failWords(new OwnerError(500, 'server_error'))).toBe(GENERIC);
  expect(failWords(new Error('boom'))).toBe(GENERIC);
});
