import { assertEquals } from 'jsr:@std/assert@1';
import { ownerReq, setupOwner } from '../_shared/orderTestKit.ts';
import { makeHandler } from './index.ts';

const TWILIO = { TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+18885550100' };
const key = (over: Record<string, unknown> = {}) => ({ key: 'k', label: 'Label', expires: '2027-01-31', doc: 'setup.md', ...over });
const post = (s: ReturnType<typeof setupOwner>, body: unknown) => makeHandler(s.deps)(ownerReq(body));

Deno.test('owner-settings: GET and POST reject non-owners', async () => {
  for (const [user, status] of [[null, 401], ['someone-else', 403]] as const) {
    const s = setupOwner({ user, env: TWILIO });
    assertEquals((await makeHandler(s.deps)(ownerReq(undefined, 'GET'))).status, status);
    assertEquals((await post(s, { briefHours: 48, smsEnabled: true })).status, status);
    assertEquals([s.db.ownerSettings.briefHours, s.db.ownerSettings.smsEnabled], [24, false]);
  }
});

Deno.test('owner-settings: GET returns the settings', async () => {
  const s = setupOwner();
  const res = await makeHandler(s.deps)(ownerReq(undefined, 'GET'));
  assertEquals(await res.json(), { ...JSON.parse(JSON.stringify(s.db.ownerSettings)), handoverAutoHours: 3, handoverExtra: '', aiSpendMonthUsd: 0 });
  assertEquals(s.db.ownerSettings.briefAutoHours, 3, 'the brief auto-send waits 3 hours by default');
});

Deno.test('owner-settings: POST changes only the fields given and answers with all of them', async () => {
  const s = setupOwner();
  const res = await post(s, { briefHours: 48, alertSounds: { stuck: 'siren', new_order: 'bike' }, keyDates: [key()] });
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.briefHours, 48);
  assertEquals(body.alertSounds, { stuck: 'siren', new_order: 'bike' });
  assertEquals(body.keyDates, [key()]);
  assertEquals(body.smsEnabled, false);
  assertEquals(s.db.ownerSettings.briefHours, 48);
});

Deno.test('owner-settings: key dates are validated (at most 10, real ISO dates, label 60, doc 120); nothing is written on a refusal', async () => {
  const s = setupOwner();
  const ok = [[], [key({ label: 'x'.repeat(60), doc: 'y'.repeat(120) })], Array.from({ length: 10 }, (_, i) => key({ key: `k${i}` }))];
  for (const k of ok) assertEquals((await post(s, { keyDates: k })).status, 200, JSON.stringify(k).slice(0, 60));
  const bad = [
    Array.from({ length: 11 }, (_, i) => key({ key: `k${i}` })), [key({ label: 'x'.repeat(61) })], [key({ doc: 'y'.repeat(121) })],
    [key({ expires: '2027-02-30' })], [key({ expires: '2027-1-5' })], [key({ expires: '2027-01-31T00:00:00Z' })], [key({ label: '' })],
    [key({ key: '' })], [{ key: 'k', label: 'L', expires: '2027-01-31' }], ['x'], 'x', {},
  ];
  const before = JSON.stringify(s.db.ownerSettings);
  for (const k of bad) assertEquals((await post(s, { keyDates: k, briefHours: 100 })).status, 400, JSON.stringify(k).slice(0, 60));
  assertEquals(JSON.stringify(s.db.ownerSettings), before);
});

Deno.test('owner-settings: sounds must be Pushover built-ins for a known alert kind', async () => {
  const s = setupOwner();
  assertEquals((await post(s, { alertSounds: { stuck: 'tugboat', test: 'none' } })).status, 200);
  for (const v of [{ stuck: 'kazoo' }, { nonsense: 'siren' }, { stuck: 5 }, [], 'siren', { constructor: 'siren' }]) {
    assertEquals((await post(s, { alertSounds: v })).status, 400, JSON.stringify(v));
  }
  assertEquals(s.db.ownerSettings.alertSounds, { stuck: 'tugboat', test: 'none' });
});

Deno.test('owner-settings: briefHours is a whole number from 24 to 168', async () => {
  const s = setupOwner();
  for (const n of [24, 168, 100]) assertEquals((await post(s, { briefHours: n })).status, 200);
  for (const n of [23, 169, 48.5, '48', null, 0]) assertEquals((await post(s, { briefHours: n })).status, 400, String(n));
  assertEquals(s.db.ownerSettings.briefHours, 100);
});

Deno.test('owner-settings: texts switch on only when every TWILIO_* secret exists (else 409 sms_not_configured)', async () => {
  const s = setupOwner();
  const res = await post(s, { smsEnabled: true, briefHours: 30 });
  assertEquals([res.status, await res.json()], [409, { error: 'sms_not_configured' }]);
  assertEquals([s.db.ownerSettings.smsEnabled, s.db.ownerSettings.briefHours], [false, 24], 'nothing was written');
  for (const missing of Object.keys(TWILIO)) {
    const rest: Record<string, string> = { ...TWILIO };
    delete rest[missing];
    assertEquals((await post(setupOwner({ env: rest }), { smsEnabled: true })).status, 409, missing);
  }
  const t = setupOwner({ env: TWILIO });
  assertEquals((await post(t, { smsEnabled: true })).status, 200);
  assertEquals(t.db.ownerSettings.smsEnabled, true);
  // switching off never needs the secrets
  const u = setupOwner();
  u.db.ownerSettings.smsEnabled = true;
  assertEquals((await post(u, { smsEnabled: false })).status, 200);
  assertEquals(u.db.ownerSettings.smsEnabled, false);
});

Deno.test('owner-settings: unknown fields, wrong types and bad bodies are 400', async () => {
  const s = setupOwner({ env: TWILIO });
  for (const body of [{ other: 1 }, { smsEnabled: 'yes' }, { smsEnabled: 1 }]) assertEquals((await post(s, body)).status, 400, JSON.stringify(body));
  assertEquals((await makeHandler(s.deps)(new Request('https://x/fn', { method: 'POST', headers: { authorization: 'Bearer t' }, body: '[1]' }))).status, 400);
});

Deno.test('owner-settings: idleMinutes is one of 1, 5, 10, 15, 30', async () => {
  const s = setupOwner();
  assertEquals(s.db.ownerSettings.idleMinutes, 5);
  for (const n of [1, 5, 10, 15, 30]) assertEquals((await post(s, { idleMinutes: n })).status, 200, String(n));
  assertEquals((await (await post(s, { idleMinutes: 10 })).json()).idleMinutes, 10);
  for (const n of [7, 0, 60, 5.5, '10', null]) assertEquals((await post(s, { idleMinutes: n })).status, 400, String(n));
  assertEquals(s.db.ownerSettings.idleMinutes, 10);
});

Deno.test('owner-settings: handoverAutoHours is a whole number from 1 to 47', async () => {
  const s = setupOwner();
  for (const n of [1, 6, 47]) assertEquals((await post(s, { handoverAutoHours: n })).status, 200, String(n));
  assertEquals((await (await post(s, { handoverAutoHours: 12 })).json()).handoverAutoHours, 12);
  for (const n of [0, 48, 2.5, '6', null]) assertEquals((await post(s, { handoverAutoHours: n })).status, 400, String(n));
  assertEquals(s.db.settings.handover_auto_hours, 12);
});

Deno.test('owner-settings: handoverExtra is trimmed text up to 2,000 characters; blank clears it', async () => {
  const s = setupOwner();
  const res = await post(s, { handoverExtra: '  Leave us a review?  ' });
  assertEquals([res.status, (await res.json()).handoverExtra, s.db.settings.handover_extra], [200, 'Leave us a review?', 'Leave us a review?']);
  assertEquals((await post(s, { handoverExtra: '😀'.repeat(2000) })).status, 200, '2,000 code points');
  for (const v of ['x'.repeat(2001), 5, null]) assertEquals((await post(s, { handoverExtra: v })).status, 400);
  assertEquals((await post(s, { handoverExtra: '   ' })).status, 200);
  assertEquals(s.db.settings.handover_extra, '');
});

Deno.test('owner-settings: briefAutoHours is a whole number from 1 to 23', async () => {
  const s = setupOwner();
  for (const n of [1, 3, 23]) assertEquals((await post(s, { briefAutoHours: n })).status, 200, String(n));
  assertEquals((await (await post(s, { briefAutoHours: 5 })).json()).briefAutoHours, 5);
  for (const n of [0, 24, 2.5, '3', null]) assertEquals((await post(s, { briefAutoHours: n })).status, 400, String(n));
  assertEquals(s.db.ownerSettings.briefAutoHours, 5);
});

Deno.test('owner-settings: path2 is the whole object (rate, margin, bases, slots 1-5, weekly hours 1-60, paused); out of range is 400', async () => {
  const s = setupOwner();
  const ok = { rateCents: 5000, marginPct: 20, baseCents: 20000, baseHours: 6, recBaseCents: 9000, recBaseHours: 4, slots: 3, weeklyHours: 20, paused: true };
  const res = await post(s, { path2: ok });
  assertEquals(res.status, 200);
  assertEquals((await res.json()).path2, ok);
  assertEquals(s.db.ownerSettings.path2, ok);
  for (const edge of [{ ...ok, baseCents: 0, baseHours: 0 }, { ...ok, recBaseCents: 100000, recBaseHours: 20 }]) {
    assertEquals((await post(s, { path2: edge })).status, 200, JSON.stringify(edge));
  }
  assertEquals((await post(s, { path2: ok })).status, 200);
  const { baseCents: _b, ...noBase } = ok;
  for (const bad of [
    { ...ok, slots: 0 }, { ...ok, slots: 6 }, { ...ok, slots: 2.5 }, { ...ok, weeklyHours: 0 }, { ...ok, weeklyHours: 61 },
    { ...ok, rateCents: 999 }, { ...ok, rateCents: 50001 }, { ...ok, rateCents: 4000.5 }, { ...ok, marginPct: -1 }, { ...ok, marginPct: 101 },
    { ...ok, baseCents: -1 }, { ...ok, baseCents: 100001 }, { ...ok, baseCents: 150.5 }, { ...ok, baseHours: -1 }, { ...ok, baseHours: 21 },
    { ...ok, baseHours: 2.5 }, { ...ok, recBaseCents: -1 }, { ...ok, recBaseCents: 100001 }, { ...ok, recBaseHours: 21 }, { ...ok, recBaseHours: '3' },
    noBase, { ...ok, paused: 'yes' }, { rateCents: 4000, marginPct: 15, slots: 2, weeklyHours: 15, paused: false }, { ...ok, extra: 1 }, null, [], 'x',
  ]) {
    assertEquals((await post(s, { path2: bad })).status, 400, JSON.stringify(bad));
  }
  assertEquals(s.db.ownerSettings.path2, ok, 'nothing written on a refusal');
});

Deno.test('owner-settings: aiMonthlyLimitUsd is whole dollars 1 to 10000, or null (warnings off); off by default', async () => {
  const s = setupOwner();
  assertEquals(s.db.ownerSettings.aiMonthlyLimitUsd, null);
  for (const n of [1, 40, 10000]) assertEquals((await post(s, { aiMonthlyLimitUsd: n })).status, 200, String(n));
  assertEquals((await (await post(s, { aiMonthlyLimitUsd: 40 })).json()).aiMonthlyLimitUsd, 40);
  for (const n of [0, 10001, 40.5, '40', -1, true]) assertEquals((await post(s, { aiMonthlyLimitUsd: n })).status, 400, String(n));
  assertEquals(s.db.ownerSettings.aiMonthlyLimitUsd, 40);
  assertEquals((await (await post(s, { aiMonthlyLimitUsd: null })).json()).aiMonthlyLimitUsd, null);
  assertEquals(s.db.ownerSettings.aiMonthlyLimitUsd, null);
});

Deno.test('owner-settings: GET and POST carry this month\'s AI spend estimate; an unreadable one is null, not a failure', async () => {
  const s = setupOwner();
  s.db.aiSpend.push({ source: 'robot', ref: '1', model: null, costUsd: 3.1, at: '2026-12-05T10:00:00.000Z' });
  s.db.aiSpend.push({ source: 'draft', ref: '2', model: null, costUsd: 0.25, at: '2026-12-06T09:00:00.000Z' });
  s.db.aiSpend.push({ source: 'robot', ref: '0', model: null, costUsd: 9, at: '2026-11-30T23:00:00.000Z' }); // last month
  assertEquals((await (await makeHandler(s.deps)(ownerReq(undefined, 'GET'))).json()).aiSpendMonthUsd, 3.35);
  assertEquals((await (await post(s, { aiMonthlyLimitUsd: 40 })).json()).aiSpendMonthUsd, 3.35);
  s.db.aiSpendMonth = () => Promise.reject(new Error('db_error'));
  const res = await makeHandler(s.deps)(ownerReq(undefined, 'GET'));
  assertEquals([res.status, (await res.json()).aiSpendMonthUsd], [200, null]);
  assertEquals((await post(s, { aiSpendMonthUsd: 5 })).status, 400, 'the estimate is read only');
});
