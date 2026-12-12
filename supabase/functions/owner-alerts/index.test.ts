import { assertEquals } from 'jsr:@std/assert@1';
import { ownerReq, seedOrder, setupOwner, T0 } from '../_shared/orderTestKit.ts';
import { makeHandler } from './index.ts';

const ENV = { PUSHOVER_APP_TOKEN: 'tok', PUSHOVER_USER_KEY: 'usr', OWNER_EMAIL: 'o@example.com' };
const pushover = (url: string) => url === 'https://api.pushover.net/1/messages.json' ? Response.json({ status: 1 }) : undefined;
const pushes = (s: ReturnType<typeof setupOwner>) => s.calls.filter((c) => c.url.startsWith('https://api.pushover.net/'))
  .map((c) => Object.fromEntries(new URLSearchParams(String(c.init!.body))));
const alert = (id: number) => ({ id, order_id: null, kind: 'new_order' as const, dedupe_key: `k${id}`, priority: 0 as const, title: 't',
  created_at: '2026-12-06T00:00:00Z', sent_at: null, send_attempts: 0, dismissed_at: null });

Deno.test('owner-alerts: 401 without a session, 403 for another account; nothing raised or dismissed', async () => {
  for (const [user, status] of [[null, 401], ['someone-else', 403]] as const) {
    const s = setupOwner({ user, env: ENV, other: pushover });
    s.db.ownerAlerts.push(alert(1));
    assertEquals((await makeHandler(s.deps)(ownerReq({ dismiss: 1 }))).status, status);
    assertEquals((await makeHandler(s.deps)(ownerReq({ test: 'stuck' }))).status, status);
    assertEquals(s.db.ownerAlerts.length, 1);
    assertEquals(s.db.ownerAlerts[0].dismissed_at, null);
    assertEquals(pushes(s).length, 0);
  }
});

Deno.test('owner-alerts: dismiss closes the alert once; a second dismiss or an unknown id is dismissed:false', async () => {
  const s = setupOwner();
  s.db.ownerAlerts.push(alert(1));
  const h = makeHandler(s.deps);
  assertEquals(await (await h(ownerReq({ dismiss: 1 }))).json(), { dismissed: true });
  assertEquals(s.db.ownerAlerts[0].dismissed_at, T0.toISOString());
  assertEquals(await (await h(ownerReq({ dismiss: 1 }))).json(), { dismissed: false });
  assertEquals(await (await h(ownerReq({ dismiss: 99 }))).json(), { dismissed: false });
});

Deno.test('owner-alerts: test raises "Test: <kind>" with that kind\'s sound, no order, dedupe test:<now ms>, at priority 0', async () => {
  const s = setupOwner({ env: ENV, other: pushover });
  const res = await makeHandler(s.deps)(ownerReq({ test: 'stuck' }));
  assertEquals(await res.json(), { outcome: 'sent' });
  assertEquals(s.db.ownerAlerts.length, 1);
  const a = s.db.ownerAlerts[0];
  assertEquals([a.kind, a.title, a.dedupe_key, a.order_id, a.priority], ['test', 'Test: stuck', `test:${T0.getTime()}`, null, 0]);
  const [p] = pushes(s);
  assertEquals([p.message, p.sound, p.priority], ['Test: stuck', 'siren', '0']);
});

Deno.test('owner-alerts: a test uses the owner\'s own sound for that kind', async () => {
  const s = setupOwner({ env: ENV, other: pushover });
  s.db.ownerSettings.alertSounds = { new_order: 'bike' };
  await makeHandler(s.deps)(ownerReq({ test: 'new_order' }));
  assertEquals(pushes(s)[0].sound, 'bike');
});

Deno.test('owner-alerts: bad bodies are 400', async () => {
  const s = setupOwner();
  const h = makeHandler(s.deps);
  for (const body of [{}, { dismiss: 'x' }, { dismiss: 0 }, { dismiss: 1.5 }, { test: 'nope' }, { test: 'constructor' }, { test: 5 },
    { dismiss: 1, test: 'stuck' }]) {
    assertEquals((await h(ownerReq(body))).status, 400, JSON.stringify(body));
  }
  assertEquals(s.db.ownerAlerts.length, 0);
});

Deno.test('owner-alerts (3a-3): Done on a preview_refund alert records the $20 as refunded, then dismisses it', async () => {
  const s = setupOwner();
  const o = await seedOrder(s.db, { add_preview: true, preview_refund: 'owed' });
  s.db.ownerAlerts.push({ ...alert(1), order_id: o.id, kind: 'preview_refund', dedupe_key: `preview_refund:${o.id}` }, alert(2));
  const h = makeHandler(s.deps);
  assertEquals(await (await h(ownerReq({ dismiss: 1 }))).json(), { dismissed: true });
  assertEquals(o.preview_refund, 'refunded');
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'preview_refund').map((e) => e.detail), [{ state: 'refunded' }]);
  assertEquals(s.db.ownerAlerts[0].dismissed_at, T0.toISOString());
  // another kind's Done touches no money state
  const p = await seedOrder(s.db, { number: 1002, add_preview: true, preview_refund: 'owed' });
  s.db.ownerAlerts[1].order_id = p.id;
  assertEquals(await (await h(ownerReq({ dismiss: 2 }))).json(), { dismissed: true });
  assertEquals(p.preview_refund, 'owed');
});

Deno.test('owner-alerts (3a-3): if recording the refund fails, the preview_refund alert stays open (500)', async () => {
  const s = setupOwner();
  const o = await seedOrder(s.db, { add_preview: true, preview_refund: 'owed' });
  s.db.ownerAlerts.push({ ...alert(1), order_id: o.id, kind: 'preview_refund', dedupe_key: `preview_refund:${o.id}` });
  s.db.setPreviewRefund = () => Promise.reject(new Error('db_error'));
  assertEquals((await makeHandler(s.deps)(ownerReq({ dismiss: 1 }))).status, 500);
  assertEquals(s.db.ownerAlerts[0].dismissed_at, null);
});
