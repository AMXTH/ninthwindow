import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb } from './db.ts';
import { sendText, textBody } from './sms.ts';

const ENV: Record<string, string> = { TWILIO_ACCOUNT_SID: 'AC123', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+18885550100' };
const ORDER = { orderId: '', phone: '+15551234567', consentAt: '2026-12-08T10:00:00Z', optedOutAt: null as string | null };

function setup(reply: () => Response = () => Response.json({ sid: 'SM1' }, { status: 201 }), env: Record<string, string> = ENV) {
  const db = createFakeDb();
  db.ownerSettings.smsEnabled = true;
  const calls: { url: string; init: RequestInit }[] = [];
  const f = ((url: string, init: RequestInit) => { calls.push({ url, init }); return Promise.resolve(reply()); }) as unknown as typeof fetch;
  const deps = { db, fetch: f, now: () => new Date('2026-12-08T12:00:00Z'), env: (k: string) => env[k] };
  return { db, calls, deps };
}
const kinds = (db: ReturnType<typeof createFakeDb>) => db.orderEvents.map((e) => e.kind);

Deno.test('textBody: every message', () => {
  assertEquals(textBody('brief_ready', 'https://x/o'), 'NinthWindow: your brief is ready. Read and approve it here: https://x/o');
  assertEquals(textBody('brief_updated', 'https://x/o'), 'NinthWindow: your brief was updated. Read it here: https://x/o');
  assertEquals(textBody('hold_lapsed', 'https://x/o'), 'NinthWindow: your card hold ran out. Confirm your card to keep your order: https://x/o');
  assertEquals(textBody('app_delivered', 'https://x/o'), 'NinthWindow: your app is ready. Tap Install on your order page: https://x/o');
  assertEquals(textBody('round_delivered', 'https://x/o'), 'NinthWindow: your changes are in your app. Open it to see them. Your order page: https://x/o');
  assertEquals(textBody('app_handover', 'https://x/o'), "NinthWindow: your app is finished and it's yours. Download it and its code here: https://x/o");
});

Deno.test('sendText: skipped when texts are off, no phone, no consent; nothing is sent', async () => {
  const s = setup();
  const o = { ...ORDER, orderId: crypto.randomUUID() };
  s.db.ownerSettings.smsEnabled = false;
  assertEquals(await sendText(s.deps, o, 'hi'), 'skipped');
  s.db.ownerSettings.smsEnabled = true;
  assertEquals(await sendText(s.deps, { ...o, phone: null }, 'hi'), 'skipped');
  assertEquals(await sendText(s.deps, { ...o, consentAt: null }, 'hi'), 'skipped');
  assertEquals(s.calls.length, 0);
  assertEquals(kinds(s.db), ['sms_skipped', 'sms_skipped', 'sms_skipped']);
});

Deno.test('sendText: an opted-out client is not texted; missing Twilio secrets skip', async () => {
  const s = setup();
  const o = { ...ORDER, orderId: crypto.randomUUID() };
  assertEquals(await sendText(s.deps, { ...o, optedOutAt: '2026-12-07T00:00:00Z' }, 'hi'), 'opted_out');
  assertEquals(s.calls.length, 0);
  const t = setup(undefined, {});
  assertEquals(await sendText(t.deps, o, 'hi'), 'skipped');
  assertEquals(t.calls.length, 0);
});

Deno.test('sendText: posts the Twilio form with basic auth; the event holds no phone or body', async () => {
  const s = setup();
  const o = { ...ORDER, orderId: crypto.randomUUID() };
  assertEquals(await sendText(s.deps, o, 'NinthWindow: hello https://x/o'), 'sent');
  assertEquals(s.calls.length, 1);
  const { url, init } = s.calls[0]!;
  assertEquals(url, 'https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json');
  assertEquals(init.method, 'POST');
  assertEquals((init.headers as Record<string, string>).authorization, `Basic ${btoa('AC123:tok')}`);
  const f = new URLSearchParams(init.body as string);
  assertEquals(f.get('To'), '+15551234567');
  assertEquals(f.get('From'), '+18885550100');
  assertEquals(f.get('Body'), 'NinthWindow: hello https://x/o');
  assertEquals(s.db.orderEvents.map((e) => [e.order_id, e.kind, e.detail]), [[o.orderId, 'sms_sent', {}]]);
  assert(!JSON.stringify(s.db.orderEvents).includes('5551234567'));
});

Deno.test('sendText: Twilio 21610 records the opt-out', async () => {
  const s = setup(() => Response.json({ code: 21610, message: 'unsubscribed' }, { status: 400 }));
  s.db.orders.push({ id: 'o1', number: 1, stage: 'submitted' } as never);
  assertEquals(await sendText(s.deps, { ...ORDER, orderId: 'o1' }, 'hi'), 'opted_out');
  assert(s.db.orders[0]!.sms_opted_out_at);
  assert(kinds(s.db).includes('sms_opted_out'));
  assert(!JSON.stringify(s.db.orderEvents).includes('5551234567'));
});

Deno.test('sendText: a 500, another error code or a network error is failed', async () => {
  for (const reply of [() => new Response('boom', { status: 500 }), () => Response.json({ code: 21211 }, { status: 400 }),
    () => { throw new Error('net'); }]) {
    const s = setup(reply);
    assertEquals(await sendText(s.deps, { ...ORDER, orderId: 'o2' }, 'hi'), 'failed');
    assertEquals(kinds(s.db), ['sms_failed']);
  }
});

Deno.test('sendText: the Twilio call has a timeout signal; a timeout is failed', async () => {
  const s = setup();
  await sendText(s.deps, { ...ORDER, orderId: 'o3' }, 'hi');
  assert(s.calls[0]!.init.signal instanceof AbortSignal, 'a signal is passed');
  const t = setup(() => { throw new DOMException('Signal timed out.', 'TimeoutError'); });
  assertEquals(await sendText(t.deps, { ...ORDER, orderId: 'o3' }, 'hi'), 'failed');
  assertEquals(kinds(t.db), ['sms_failed']);
});
