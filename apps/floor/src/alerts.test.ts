import { expect, test } from 'vitest';
import { ALERT_KINDS, DEFAULT_SOUND, PUSHOVER_SOUNDS } from './alerts.ts';
// The Deno source as text: the Floor can't import Deno code, so its copy is checked against it here.
import deno from '../../../supabase/functions/_shared/alerts.ts?raw';

test('the sound list matches PUSHOVER_SOUNDS in supabase/functions/_shared/alerts.ts', () => {
  const list = /export const PUSHOVER_SOUNDS = \[([^\]]*)\]/.exec(deno)?.[1];
  expect(list).toBeTruthy();
  expect([...PUSHOVER_SOUNDS]).toEqual([...list!.matchAll(/'([a-z]+)'/g)].map((m) => m[1]));
});

test('the alert kinds and their default sounds match ALERT_STYLE (test alerts aside)', () => {
  const style = /export const ALERT_STYLE[^=]*= \{([^;]*)\};/.exec(deno)?.[1];
  expect(style).toBeTruthy();
  const pairs = [...style!.matchAll(/(\w+): \{ sound: '(\w+)'/g)].map((m) => [m[1], m[2]]).filter(([k]) => k !== 'test');
  expect(ALERT_KINDS.map((k) => [k, DEFAULT_SOUND[k]])).toEqual(pairs);
});
