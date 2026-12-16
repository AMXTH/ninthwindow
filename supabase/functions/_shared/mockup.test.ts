import { assertEquals } from 'jsr:@std/assert@1';
import { checkTheme, MOCKUP_FONTS } from './mockup.ts';

const THEME = { bg: '#f7f3ea', surface: '#FFFFFF', text: '#1d2b1f', muted: '#6b7a6d', accent: '#2E7D4F', font: 'system-rounded' };

Deno.test('checkTheme: a good theme comes back as a fresh copy, either hex case', () => {
  const t = checkTheme(THEME);
  assertEquals(t, THEME);
  t!.bg = '#000000';
  assertEquals(THEME.bg, '#f7f3ea');
  for (const font of MOCKUP_FONTS) assertEquals(checkTheme({ ...THEME, font })?.font, font);
});

Deno.test('checkTheme: colours must be # and exactly 6 hex digits', () => {
  for (const bad of ['#fff', '#ffffff0', 'ffffff', '#gggggg', '#ffffff ', ' #ffffff', 'rgb(0,0,0)', 'red', '', 123, null, ['#ffffff']]) {
    assertEquals(checkTheme({ ...THEME, accent: bad }), null, String(bad));
  }
  assertEquals(checkTheme({ ...THEME, bg: '#12345\n' }), null);
});

Deno.test('checkTheme: the font is one of the four words', () => {
  for (const bad of ['Inter', 'system-Sans', 'system-sans ', 'sans', '', null, 1]) {
    assertEquals(checkTheme({ ...THEME, font: bad }), null, String(bad));
  }
});

Deno.test('checkTheme: exactly the six keys, an object', () => {
  const { muted: _m, ...missing } = THEME;
  assertEquals(checkTheme(missing), null);
  assertEquals(checkTheme({ ...THEME, extra: '#ffffff' }), null);
  for (const bad of [null, undefined, 'theme', 7, [], [THEME]]) assertEquals(checkTheme(bad), null, String(bad));
});
