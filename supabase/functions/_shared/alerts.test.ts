import { assertEquals, assertStringIncludes, assert } from 'jsr:@std/assert@1';
import { createFakeDb } from './db.ts';
import type { Deps } from './db.ts';
import { alertForOrder, ALERT_STYLE, alertTitle, deliverAlert, PUSH_ONLY, raiseAlert, RESOLVED_BY } from './alerts.ts';

type Call = { url: string; body: string };
function setup(respond: (url: string) => Response | Error, env: Record<string, string> = {}) {
  const calls: Call[] = [];
  const db = createFakeDb();
  const e: Record<string, string> = {
    PUSHOVER_APP_TOKEN: 'tok', PUSHOVER_USER_KEY: 'usr', OWNER_EMAIL: 'owner@example.com',
    RESEND_API_KEY: 'rk', EMAIL_FROM: 'NinthWindow <team@ninthwindow.app>', ...env,
  };
  const fetchFn = ((url: string, init: RequestInit) => {
    calls.push({ url, body: String(init.body) });
    const r = respond(url);
    return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
  }) as unknown as typeof fetch;
  const deps: Deps = { db, fetch: fetchFn, now: () => new Date('2026-12-08T10:00:00Z'), env: (k) => e[k] };
  return { deps, db, calls };
}
const ok = () => new Response('{}', { status: 200 });
const push = (c: Call[]) => c.filter((x) => x.url.includes('pushover'));
const mail = (c: Call[]) => c.filter((x) => x.url.includes('resend'));
const base = { orderId: 'ord-1', kind: 'new_order' as const, dedupeKey: 'new_order:ord-1', order: { number: 12, plan: '2 weeks' } };

Deno.test('titles', () => {
  assertEquals(alertTitle('new_order', { number: 12, plan: '2 weeks' }), 'New order #12 · 2 weeks');
  assertEquals(alertTitle('hold_ending', { number: 12, plan: null }, 'final brief, not approved'),
    'Hold ends in under a day · #12 · final brief, not approved');
  assertEquals(alertTitle('test', null), 'Test alert');
});

Deno.test('style table and resolution map', () => {
  assertEquals(ALERT_STYLE.stuck, { sound: 'siren', priority: 2 });
  assertEquals(ALERT_STYLE.hold_lapsed, { sound: 'climb', priority: 1 });
  assertEquals(RESOLVED_BY.hold_confirmed, ['hold_ending', 'hold_lapsed']);
});

Deno.test('build alert kinds: styles, push-only and resolution', () => {
  assertEquals(ALERT_STYLE.build_ready, { sound: 'bugle', priority: 0 });
  assertEquals(ALERT_STYLE.build_failed, { sound: 'falling', priority: 1 });
  assertEquals(ALERT_STYLE.build_auto, { sound: 'tugboat', priority: 0 });
  assert(PUSH_ONLY.has('build_auto') && !PUSH_ONLY.has('build_ready') && !PUSH_ONLY.has('build_failed'));
  assertEquals(RESOLVED_BY.build_started, ['build_ready', 'build_failed', 'round_received']);
  assertEquals(alertTitle('build_ready', { number: 12, plan: null }), 'Build ready · #12');
});

Deno.test('order path alert kinds: a missed promise is an emergency; reminders and auto-sends only ring the phone', () => {
  assertEquals(ALERT_STYLE.promise_missed, { sound: 'siren', priority: 2 });
  for (const k of ['round_received', 'handover_ready', 'handover_soon', 'handover_auto_sent', 'cleanup_failed'] as const) {
    assert(ALERT_STYLE[k].priority < 2, k);
  }
  assert(PUSH_ONLY.has('handover_soon') && PUSH_ONLY.has('handover_auto_sent'));
  assert(!PUSH_ONLY.has('round_received') && !PUSH_ONLY.has('promise_missed') && !PUSH_ONLY.has('cleanup_failed') && !PUSH_ONLY.has('handover_ready'));
  assertEquals(RESOLVED_BY.handover_sent, ['handover_ready', 'handover_soon', 'build_failed']);
  assertEquals(alertTitle('round_received', { number: 7, plan: 'starter' }, 'Round 2'), 'Round received · #7 · starter · Round 2');
});

Deno.test('raiseAlert posts the exact Pushover form and marks sent', async () => {
  const { deps, db, calls } = setup(ok);
  assertEquals(await raiseAlert(deps, base), 'sent');
  assertEquals(calls.length, 1);
  assertEquals(calls[0].url, 'https://api.pushover.net/1/messages.json');
  const p = new URLSearchParams(calls[0].body);
  assertEquals(p.get('token'), 'tok');
  assertEquals(p.get('user'), 'usr');
  assertEquals(p.get('title'), 'NinthWindow');
  assertEquals(p.get('message'), 'New order #12 · 2 weeks');
  assertEquals(p.get('sound'), 'cashregister');
  assertEquals(p.get('priority'), '0');
  assertEquals(p.get('url'), 'https://ninthwindow.app/floor/#order-ord-1');
  assertEquals(p.get('url_title'), 'Open');
  assert(!p.has('retry') && !p.has('expire'));
  assert(db.ownerAlerts[0].sent_at);
});

Deno.test('no order id links to the floor', async () => {
  const { deps, calls } = setup(ok);
  await raiseAlert(deps, { ...base, orderId: null, kind: 'test', dedupeKey: 't', order: null });
  assertEquals(new URLSearchParams(calls[0].body).get('url'), 'https://ninthwindow.app/floor/#floor');
});

Deno.test('priority 2 carries retry and expire', async () => {
  const { deps, calls } = setup(ok);
  await raiseAlert(deps, { ...base, kind: 'stuck', dedupeKey: 's' });
  const p = new URLSearchParams(calls[0].body);
  assertEquals(p.get('priority'), '2');
  assertEquals(p.get('retry'), '60');
  assertEquals(p.get('expire'), '3600');
  assertEquals(p.get('sound'), 'siren');
});

Deno.test('Pushover 500 falls back to one email to the owner', async () => {
  const { deps, db, calls } = setup((u) => u.includes('pushover') ? new Response('x', { status: 500 }) : ok());
  assertEquals(await raiseAlert(deps, base), 'emailed');
  assertEquals(mail(calls).length, 1);
  const b = JSON.parse(mail(calls)[0].body);
  assertEquals(b.to, 'owner@example.com');
  assertEquals(b.subject, 'NinthWindow: New order #12 · 2 weeks');
  assert(db.ownerAlerts[0].sent_at);
});

Deno.test('a network error also falls back to email', async () => {
  const { deps } = setup((u) => u.includes('pushover') ? new Error('net') : ok());
  assertEquals(await raiseAlert(deps, base), 'emailed');
});

Deno.test('a missing Pushover secret counts as a Pushover failure', async () => {
  const { deps, calls } = setup(ok, { PUSHOVER_APP_TOKEN: '' });
  assertEquals(await raiseAlert(deps, base), 'emailed');
  assertEquals(push(calls).length, 0);
  assertEquals(mail(calls).length, 1);
});

Deno.test('both failing returns failed and notes an attempt', async () => {
  const { deps, db } = setup(() => new Response('x', { status: 500 }));
  assertEquals(await raiseAlert(deps, base), 'failed');
  assertEquals(db.ownerAlerts[0].send_attempts, 1);
  assertEquals(db.ownerAlerts[0].sent_at, null);
});

Deno.test('no OWNER_EMAIL and Pushover down is failed', async () => {
  const { deps } = setup(() => new Response('x', { status: 500 }), { OWNER_EMAIL: '' });
  assertEquals(await raiseAlert(deps, base), 'failed');
});

Deno.test('the same dedupe key twice is a duplicate with one fetch', async () => {
  const { deps, calls } = setup(ok);
  assertEquals(await raiseAlert(deps, base), 'sent');
  assertEquals(await raiseAlert(deps, base), 'duplicate');
  assertEquals(calls.length, 1);
});

Deno.test('an alert_sounds override changes the sound', async () => {
  const { deps, db, calls } = setup(ok);
  await db.updateOwnerSettings({ alertSounds: { new_order: 'bike' } });
  await raiseAlert(deps, base);
  assertEquals(new URLSearchParams(calls[0].body).get('sound'), 'bike');
});

Deno.test('the message carries no client name', async () => {
  const { deps, db, calls } = setup(ok);
  db.orders.push({ id: 'ord-1', number: 12, first_name: 'Zelda', client_email: 'z@example.com' } as never);
  await raiseAlert(deps, base);
  assert(!calls[0].body.includes('Zelda') && !calls[0].body.includes('z%40example.com'));
});

Deno.test('deliverAlert resends an existing row', async () => {
  const { deps, db } = setup(ok);
  const id = await db.addOwnerAlert({ orderId: null, kind: 'test', dedupeKey: 'x', priority: 0, title: 'Test alert' });
  const row = (await db.unsentAlerts())[0];
  assertEquals(row.id, id);
  assertEquals(await deliverAlert(deps, row), 'sent');
  assertStringIncludes(JSON.stringify(db.ownerAlerts[0]), 'sent_at');
});

Deno.test('R6: the Pushover request carries a 10 second timeout signal, and a timeout falls back to email', async () => {
  const seen: (AbortSignal | null | undefined)[] = [];
  const { deps, db } = setup(ok);
  const inner = deps.fetch;
  const f = ((url: string, init: RequestInit) => {
    if (url.includes('pushover')) {
      seen.push(init.signal);
      return Promise.reject(new DOMException('The signal timed out.', 'TimeoutError'));
    }
    return inner(url, init);
  }) as typeof fetch;
  assertEquals(await raiseAlert({ ...deps, fetch: f }, base), 'emailed');
  assert(seen[0] instanceof AbortSignal, 'a signal is passed');
  assertEquals(seen[0]!.aborted, false);
  assert(db.ownerAlerts[0].sent_at, 'the email counts as delivered');
});

Deno.test('R6: a Pushover call that never answers is cut off by its signal and counts as a failure', async () => {
  const { deps } = setup(ok);
  const inner = deps.fetch;
  const f = ((url: string, init: RequestInit) => {
    if (!url.includes('pushover')) return inner(url, init);
    const sig = init.signal!;
    return new Promise((_, reject) => {
      if (sig.aborted) reject(sig.reason);
      else sig.addEventListener('abort', () => reject(sig.reason));
    });
  }) as typeof fetch;
  // stand in for the 10 s timer: the same kind of signal, aborted at once
  const real = AbortSignal.timeout;
  let ms = 0;
  AbortSignal.timeout = (n: number) => ((ms = n), AbortSignal.abort(new DOMException('timed out', 'TimeoutError')));
  try {
    assertEquals(await raiseAlert({ ...deps, fetch: f }, base), 'emailed');
  } finally {
    AbortSignal.timeout = real;
  }
  assertEquals(ms, 10_000);
});

Deno.test('the email fallback carries a 10 second timeout signal and a hung Resend counts as failed', async () => {
  const seen: (AbortSignal | null | undefined)[] = [];
  const { deps, db } = setup((u) => (u.includes('pushover') ? new Error('net') : new Error('hung')));
  const inner = deps.fetch;
  const f = ((url: string, init: RequestInit) => {
    if (url.includes('resend')) seen.push(init.signal);
    return inner(url, init);
  }) as typeof fetch;
  assertEquals(await raiseAlert({ ...deps, fetch: f }, base), 'failed');
  assert(seen[0] instanceof AbortSignal && !seen[0].aborted);
  assertEquals(db.ownerAlerts[0].send_attempts, 1);
});

Deno.test('alertForOrder dismisses even when the raise throws, and a failing dismiss is logged, not thrown', async () => {
  const { deps, db } = setup(ok);
  const id = crypto.randomUUID();
  await db.addOwnerAlert({ orderId: id, kind: 'new_order', dedupeKey: `new_order:${id}`, priority: 0, title: 'x' });
  db.orders.push({ id, number: 5, plan: 'starter' } as never);
  db.addOwnerAlert = () => Promise.reject(new Error('db_error'));
  await alertForOrder(deps, id, 'approved', RESOLVED_BY.approved);
  assert(db.ownerAlerts[0].dismissed_at, 'the open new_order alert is dismissed');
  db.dismissAlerts = () => Promise.reject(new Error('db_error'));
  await alertForOrder(deps, id, 'approved', RESOLVED_BY.approved); // must not throw
});

Deno.test('client_happy: news for the phone, never listed under Needs you', () => {
  assertEquals(ALERT_STYLE.client_happy, { sound: 'magic', priority: 0 });
  assert(PUSH_ONLY.has('client_happy'));
  assertEquals(alertTitle('client_happy', { number: 7, plan: 'starter' }), 'Client is happy: #7 · starter');
});

Deno.test('brief auto-send alert kinds: reminders and the auto-send only ring the phone', () => {
  assertEquals(ALERT_STYLE.brief_auto_soon, { sound: 'echo', priority: 0 });
  assertEquals(ALERT_STYLE.brief_auto_sent, { sound: 'cosmic', priority: 0 });
  assert(PUSH_ONLY.has('brief_auto_soon') && PUSH_ONLY.has('brief_auto_sent'));
  assertEquals(alertTitle('brief_auto_sent', { number: 7, plan: null }), 'Brief sent by itself · #7');
});

Deno.test('path2_stopped: the client stopped at halfway is work for the owner (Needs you), with its own title', () => {
  assertEquals(ALERT_STYLE.path2_stopped.priority, 0);
  assert(!PUSH_ONLY.has('path2_stopped'));
  assert(PUSH_ONLY.has('path2_paid'));
  assertEquals(alertTitle('path2_stopped', { number: 7, plan: 'basic' }), 'Client stopped at halfway · #7 · basic');
});
