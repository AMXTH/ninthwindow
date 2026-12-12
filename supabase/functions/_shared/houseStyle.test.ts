import { assert, assertEquals, assertMatch } from 'jsr:@std/assert@1';
import { HOUSE_STYLE, SCOPE_CAP } from './houseStyle.ts';
// A static text import: module loading is not gated by --allow-read, so CI's flags stay as they are.
import source from '../../../docs/house-style.md' with { type: 'text' };

Deno.test('copy matches docs/house-style.md byte for byte', () => {
  assertEquals(HOUSE_STYLE, source);
});

Deno.test('has every section', () => {
  for (const h of [
    '## Scope cap',
    '## Clean, beautiful code',
    '## One hero gadget',
    '## A second layer',
    '## Feel',
    '## The 9-rhythm',
    '## Mints on the pillow',
    '## tactile-gadget-ui',
    '## app-dev-harness',
    '## digital-root-symmetry',
  ]) {
    assert(HOUSE_STYLE.split('\n').includes(h), `missing heading ${h}`);
  }
  assert(HOUSE_STYLE.includes('Later, if you want it'));
});

Deno.test('holds no address or phone number', () => {
  assert(!/\S@\S/.test(HOUSE_STYLE), 'an @-address');
  assert(!/\+?\d[\d ().-]{7,}\d/.test(HOUSE_STYLE), 'a phone-like string');
});

Deno.test('SCOPE_CAP is the Scope cap section alone', () => {
  assertMatch(SCOPE_CAP, /^## Scope cap\n/);
  assert(SCOPE_CAP.includes('Later, if you want it'));
  assertEquals(SCOPE_CAP.match(/^## /gm)?.length, 1);
  assert(HOUSE_STYLE.includes(SCOPE_CAP));
  assertEquals(SCOPE_CAP, SCOPE_CAP.trim());
});
