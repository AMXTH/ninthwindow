import { expect, test } from 'vitest';
import { normaliseUsPhone, SMS_CONSENT_V1, SMS_CONSENT_VERSION } from './phone.ts';

test('accepts 10 digits, or 11 starting with 1, with spaces, dots, dashes or brackets', () => {
  for (const ok of ['5551234567', '555 123 4567', '555.123.4567', '555-123-4567', '(555) 123-4567', '1 555 123 4567',
    '1-555-123-4567', '15551234567', '+1 (555) 123-4567', '+15551234567', '  (555)123-4567  ']) {
    expect(normaliseUsPhone(ok), ok).toBe('+15551234567');
  }
});

test('refuses anything else', () => {
  for (const bad of ['', '555-1234', '+44 20 7946 0958', '25551234567', '555123456', '555123456789', '+5551234567',
    '555-123-456a', 'call me', '555 123 4567 ext 2', '+1+5551234567', '++15551234567']) {
    expect(normaliseUsPhone(bad), bad).toBeNull();
  }
});

test('the consent copy', () => {
  expect(SMS_CONSENT_V1).toBe('Order updates only, never marketing. Msg & data rates may apply. Reply STOP to opt out.');
  expect(SMS_CONSENT_VERSION).toBe('v1');
});
