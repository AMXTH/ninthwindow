import { assertEquals } from 'jsr:@std/assert@1';
import { normaliseUsPhone, SMS_CONSENT_V1, SMS_CONSENT_VERSION } from './phone.ts';
import * as shared from '../../../packages/shared/src/phone.ts';

Deno.test('copy matches packages/shared phone.ts', () => {
  assertEquals(normaliseUsPhone.toString(), shared.normaliseUsPhone.toString());
  assertEquals(SMS_CONSENT_V1, shared.SMS_CONSENT_V1);
  assertEquals(SMS_CONSENT_VERSION, shared.SMS_CONSENT_VERSION);
});
