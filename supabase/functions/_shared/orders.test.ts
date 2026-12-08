import { assertEquals } from 'jsr:@std/assert@1';
import { deadline } from './orders.ts';

Deno.test('deadline: a client deadline in Pacific time with the hour, never a day late for US clients', () => {
  assertEquals(deadline('2026-12-10T10:00:00.000Z'), 'Thu 10 Dec, 2:00 am PT');
  // 00:00-08:00 UTC is still the day before in California: UTC would read a day late
  assertEquals(deadline('2026-12-11T05:00:00Z'), 'Thu 10 Dec, 9:00 pm PT');
  assertEquals(deadline('2026-12-11T00:00:00Z'), 'Thu 10 Dec, 4:00 pm PT');
  assertEquals(deadline('2026-12-11T07:59:00Z'), 'Thu 10 Dec, 11:59 pm PT');
  assertEquals(deadline('2026-12-11T08:00:00Z'), 'Fri 11 Dec, 12:00 am PT');
  assertEquals(deadline('2026-12-11T20:30:00Z'), 'Fri 11 Dec, 12:30 pm PT');
  // summer time (PDT) is still PT
  assertEquals(deadline('2027-07-01T03:15:00Z'), 'Wed 30 Jun, 8:15 pm PT');
});

Deno.test('deadline: empty for no date or a bad one', () => {
  assertEquals(deadline(null), '');
  assertEquals(deadline(undefined), '');
  assertEquals(deadline('nope'), '');
});
