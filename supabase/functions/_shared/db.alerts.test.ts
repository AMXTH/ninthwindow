import { assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb } from './db.ts';

const a = (dedupeKey: string, orderId: string | null = null) =>
  ({ orderId, kind: 'new_order' as const, dedupeKey, priority: 1 as const, title: 't' });

Deno.test('fake owner alerts dedupe, filter unsent and dismiss like the SQL', async () => {
  let clock = new Date('2026-12-08T10:00:00Z');
  const db = createFakeDb(() => clock);
  const id = await db.addOwnerAlert(a('k1', 'o1'));
  assertEquals(typeof id, 'number');
  assertEquals(await db.addOwnerAlert(a('k1', 'o1')), null);
  await db.addOwnerAlert(a('k2', 'o2'));
  assertEquals((await db.unsentAlerts()).length, 2);
  await db.markAlertSent(id!);
  for (let i = 0; i < 5; i++) await db.noteAlertAttempt(id! + 1);
  assertEquals((await db.unsentAlerts()).length, 0);
  assertEquals(await db.dismissAlerts('o1', ['approved']), 0);
  assertEquals(await db.dismissAlerts('o1', ['new_order']), 1);
  assertEquals(await db.dismissAlert(id! + 1), true);
  assertEquals(await db.dismissAlert(id! + 1), false);
  await db.addOwnerAlert(a('k3'));
  clock = new Date('2026-12-11T10:00:00Z');
  assertEquals((await db.unsentAlerts()).length, 0, 'older than 2 days is skipped');
});

Deno.test('fake owner settings update partially', async () => {
  const db = createFakeDb();
  await db.updateOwnerSettings({ smsEnabled: true });
  const s = await db.getOwnerSettings();
  assertEquals(s.smsEnabled, true);
  assertEquals(s.keyDates.length, 2);
});

Deno.test('fake flagStuckOrders reports an orphaned hold once per day', async () => {
  const db = createFakeDb();
  db.orders.push({ id: 'o1', number: 1, client_email: null, created_at: new Date().toISOString() } as never);
  db.orderEvents.push({ order_id: 'o1', kind: 'hold_orphaned', detail: { cancelled: false } });
  assertEquals((await db.flagStuckOrders()).map((r) => r.reason), ['hold_orphaned']);
  assertEquals((await db.flagStuckOrders()).length, 0);
});
