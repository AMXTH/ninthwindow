import { describe, expect, it } from 'vitest';
import { AuthApiError, AuthRetryableFetchError, AuthUnknownError, AuthImplicitGrantRedirectError } from '@supabase/supabase-js';
import { linkErrorWords, passkeyErrorWords } from './auth.ts';

describe('sign-in errors in plain words', () => {
  it('a fingerprint prompt the owner closed', () => {
    const e = Object.assign(new Error('The operation either timed out or was not allowed.'), { code: 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY', cause: new DOMException('x', 'NotAllowedError') });
    expect(passkeyErrorWords(e)).toBe('Fingerprint sign-in was cancelled. Try again, or email yourself a login link.');
  });

  it('passkeys not switched on in Supabase yet', () => {
    expect(passkeyErrorWords(new AuthApiError('Not Found', 404, undefined))).toBe("Passkeys aren't switched on yet. Email yourself a login link instead.");
    expect(passkeyErrorWords(new AuthApiError('Passkeys are disabled', 422, 'passkey_disabled'))).toBe("Passkeys aren't switched on yet. Email yourself a login link instead.");
  });

  it('a phone that cannot use a fingerprint here', () => {
    expect(passkeyErrorWords(new AuthUnknownError('Browser does not support WebAuthn', null))).toBe("This browser can't use your fingerprint. Email yourself a login link instead.");
  });

  it('no connection', () => {
    expect(passkeyErrorWords(new AuthRetryableFetchError('Failed to fetch', 0))).toBe('No connection. Check your signal and try again.');
  });

  it('anything else', () => {
    expect(passkeyErrorWords(new Error('boom'))).toBe("That didn't work. Try again, or email yourself a login link.");
  });

  it('an expired or used email link', () => {
    expect(linkErrorWords(new AuthImplicitGrantRedirectError('Email link is invalid or has expired', { error: 'access_denied', code: 'otp_expired' })))
      .toBe('That login link has expired or was already used. Ask for a new one.');
    expect(linkErrorWords(new Error('x'))).toBe("That login link didn't work. Ask for a new one.");
  });
});
