import { assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb, type Deps } from './db.ts';
import { AI_LIMIT_TITLE, aiMeter, raiseAiLimit, recordAiSpend } from './aiSpend.ts';
import { ALERT_STYLE } from './alerts.ts';

function setup(at = '2026-12-18T23:30:00Z') {
  const db = createFakeDb(() => new Date(at));
  const pushes: string[] = [];
  const fetchFn = ((url: string, init: RequestInit) => {
    if (url.includes('pushover')) pushes.push(String(init.body));
    return Promise.resolve(new Response('{}', { status: 200 }));
  }) as unknown as typeof fetch;
  const env: Record<string, string> = { PUSHOVER_APP_TOKEN: 't', PUSHOVER_USER_KEY: 'u' };
  const deps: Deps = { db, fetch: fetchFn, now: () => new Date(at), env: (k) => env[k] };
  return { db, deps, pushes };
}
const usage = { input_tokens: 20_000, output_tokens: 8_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

Deno.test('ai_limit and ai_spend: siren emergency, and climb high', () => {
  assertEquals(ALERT_STYLE.ai_limit, { sound: 'siren', priority: 2 });
  assertEquals(ALERT_STYLE.ai_spend, { sound: 'climb', priority: 1 });
});

Deno.test('aiMeter: a billed call is priced by the answering model and recorded with its source and ref', async () => {
  const { db, deps } = setup();
  await aiMeter(deps, 'draft', '42')({ model: 'claude-opus-5-5', usage });
  await aiMeter(deps, 'tidy')({ model: 'claude-haiku-5-5', usage });
  assertEquals(db.aiSpend.map(({ at: _, ...r }) => r), [
    { source: 'draft', ref: '42', model: 'claude-opus-5-5', costUsd: 0.24 },
    { source: 'tidy', ref: null, model: 'claude-haiku-5-5', costUsd: 0.006 },
  ]);
  assertEquals(db.ownerAlerts.length, 0);
});

Deno.test('aiMeter: credit, monthly limit and 429 ring ai_limit once a UTC day; other failures nothing', async () => {
  const { db, deps, pushes } = setup();
  const m = aiMeter(deps, 'draft', '1');
  await m({ error: 'claude_http_529' });
  await m({ error: 'claude_timeout' });
  assertEquals(db.ownerAlerts.length, 0);
  await m({ error: 'claude_credit' });
  await m({ error: 'claude_limit' });
  await m({ error: 'claude_http_429' });
  assertEquals(db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.priority, a.title, a.order_id]),
    [['ai_limit', 'ai_limit:2026-12-18', 2, AI_LIMIT_TITLE, null]]);
  assertEquals(pushes.length, 1);
  assertEquals(new URLSearchParams(pushes[0]).get('sound'), 'siren');
  assertEquals(db.aiSpend.length, 0); // a failed call records nothing
  const next = setup('2026-12-19T00:00:01Z');
  await raiseAiLimit(next.deps);
  assertEquals(next.db.ownerAlerts[0].dedupe_key, 'ai_limit:2026-12-19');
});

Deno.test('recording and the alert never throw', async () => {
  const { db, deps } = setup();
  db.addAiSpend = () => Promise.reject(new Error('db_error'));
  db.addOwnerAlert = () => Promise.reject(new Error('db_error'));
  await recordAiSpend(deps, { source: 'robot', ref: '1', model: null, costUsd: 1 });
  await aiMeter(deps, 'other')({ model: 'claude-opus-5-5', usage });
  await aiMeter(deps, 'other')({ error: 'claude_credit' });
});

Deno.test('fake ai_spend: the table checks, and the month total from 00:00 UTC on the 1st', async () => {
  const { db } = setup('2026-12-01T00:00:00Z');
  for (const bad of [{ costUsd: -1 }, { costUsd: 100.01 }, { costUsd: NaN }, { ref: '' }, { model: 'x'.repeat(81) }]) {
    let threw = false;
    await db.addAiSpend({ source: 'robot', ref: null, model: null, costUsd: 1, ...bad }).catch(() => { threw = true; });
    assertEquals(threw, true);
  }
  db.aiSpend.push({ source: 'robot', ref: null, model: null, costUsd: 9, at: '2026-11-30T23:59:59Z' });
  await db.addAiSpend({ source: 'robot', ref: '3', model: null, costUsd: 3.10004 });
  await db.addAiSpend({ source: 'draft', ref: '4', model: null, costUsd: 0.5 });
  assertEquals(await db.aiSpendMonth(), 3.6);
});
