import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb } from '../_shared/db.ts';
import { captureLogs, seedOrder } from '../_shared/orderTestKit.ts';
import { makeHandler as briefDraft } from './index.ts';

const T0 = new Date('2026-12-12T15:00:00Z');
const CRON = 'cron-secret-'.padEnd(40, 'c');

type Claude = (body: Record<string, unknown>) => Response;
const answer = (obj: unknown, stop = 'end_turn') =>
  Response.json({ stop_reason: stop, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(obj) }] });
const DECK = {
  headline: 'Water your plants on time', pitch: 'A calm phone app that tells you which plant is thirsty today.',
  why: 'You forget to water and plants suffer.', success: ['You never miss a watering', 'Every plant looks healthy', 'Checking takes seconds'],
  goals: ['See what to water today', 'Mark a plant as watered'], notNow: ['Sharing with friends'],
  failure: ['You still forget', 'The list is confusing'], steps: [{ title: 'Add plants', text: 'Add each plant once.' },
    { title: 'See today', text: 'The home screen shows what is thirsty.' }, { title: 'Water', text: 'Tap a plant when you water it.' }],
  screens: ['Today', 'Plants'],
};
const DRAFT = {
  brief: "# Sam's plant app\n\nIt reminds you to water. Questions: sam@example.com", buildPlan: '## Screens\n\n1. Home',
  fit: 'fits', fitNote: '', title: "Sam's plants",
  estimateHours: 7, suggestions: ['**Streaks**: a flame for each day you water', "**Photos**: see Sam's plants grow"],
  deck: DECK,
};

async function setup(claude: Claude = () => answer(DRAFT), stage = 'submitted') {
  const db = createFakeDb(() => T0);
  const sent: string[] = [];
  const f = ((url: string, init: RequestInit = {}) => {
    if (url === 'https://api.anthropic.com/v1/messages') {
      sent.push(String(init.body));
      return Promise.resolve(claude(JSON.parse(String(init.body))));
    }
    if (url.startsWith('https://api.pushover.net')) return Promise.resolve(Response.json({ status: 1 }));
    return Promise.reject(new Error(`unexpected ${url}`));
  }) as unknown as typeof fetch;
  const env = (k: string) => ({ DAILY_CRON_SECRET: CRON, ANTHROPIC_API_KEY: 'sk-test', PUSHOVER_TOKEN: 'p', PUSHOVER_USER: 'u' } as Record<string, string>)[k];
  const o = await seedOrder(db, {
    stage, first_name: 'Sam', client_email: 'sam@example.com', phone: '+447911123456', payment_state: 'held',
    summary: { cards: [{ key: 'purpose', title: 'What for', text: 'Sam wants a plant app, ring 07911 123456', flagged: false, note: '' }] },
  });
  o.uploads = [{ path: `orders/${o.id}/0.jpg` }];
  const { draftId } = await db.queueBriefDraft(o.id, null);
  return { db, sent, o, draftId: draftId!, handler: briefDraft({ db, fetch: f, now: () => T0, env }) };
}
const call = (h: (r: Request) => Promise<Response>, body: unknown, secret: string | null = CRON) =>
  h(new Request('https://x/brief-draft', {
    method: 'POST', headers: secret ? { 'x-cron-secret': secret } : {}, body: JSON.stringify(body),
  }));

Deno.test('no secret or a wrong one: 401, nothing claimed', async () => {
  const t = await setup();
  assertEquals((await call(t.handler, { draftId: t.draftId }, null)).status, 401);
  assertEquals((await call(t.handler, { draftId: t.draftId }, 'x'.repeat(40))).status, 401);
  assertEquals(t.db.briefDrafts[0].status, 'queued');
  assertEquals(t.sent.length, 0);
});

Deno.test('a bad body: 400', async () => {
  const t = await setup();
  assertEquals((await call(t.handler, { draftId: 'one' })).status, 400);
});

Deno.test('one call to claude-opus-5-5: no name, email or phone in the request, no tool_choice; draft stored and Draft brief ready rings', async () => {
  const t = await setup();
  const res = await call(t.handler, { draftId: t.draftId });
  assertEquals([res.status, await res.json()], [200, { outcome: 'ready' }]);
  assertEquals(t.sent.length, 1);
  const body = JSON.parse(t.sent[0]);
  assertEquals(body.model, 'claude-opus-5-5');
  assertEquals('tool_choice' in body || 'tools' in body, false);
  assertEquals(body.output_config.effort, 'medium');
  assertEquals(body.max_tokens, 16_000);
  for (const bad of ['Sam', 'sam@example.com', '07911', '+447911123456', t.o.stripe_session_id!]) assert(!t.sent[0].includes(bad), bad);
  const img = body.messages[0].content.find((b: { type: string }) => b.type === 'image');
  assertEquals(img.source.type, 'url');
  assert(img.source.url.includes('expiresIn=600'), 'a 10-minute signed URL');
  const d = t.db.briefDrafts[0];
  assertEquals([d.status, d.model, d.fit, d.title], ['ready', 'claude-opus-5-5', 'fits', 'Your plants']);
  assert(!/\bsam\b/i.test(d.brief_md!) && !d.brief_md!.includes('@'));
  assertEquals(t.db.ownerAlerts.map((a) => [a.kind, a.title, a.dedupe_key]),
    [['draft_ready', 'Draft brief ready: #1001 · Fits', `draft_ready:${t.draftId}`]]);
});

Deno.test('a refusal: the draft fails with claude_refusal and Draft failed rings', async () => {
  const t = await setup(() => Response.json({ stop_reason: 'refusal', content: [] }));
  let res: Response | undefined;
  const logs = await captureLogs(async () => {
    res = await call(t.handler, { draftId: t.draftId });
  });
  assertEquals(await res!.json(), { outcome: 'failed' });
  assertEquals([t.db.briefDrafts[0].status, t.db.briefDrafts[0].error_code], ['failed', 'claude_refusal']);
  assertEquals(t.db.ownerAlerts.map((a) => [a.kind, a.title]), [['draft_failed', 'Draft failed: write it in the Claude app: #1001']]);
  assert(!logs.includes('Sam') && !logs.includes('sk-test'));
});

Deno.test('a draft that fails the checks: failed with draft_invalid', async () => {
  const t = await setup(() => answer({ ...DRAFT, fit: 'trimmed' }));
  assertEquals(await (await call(t.handler, { draftId: t.draftId })).json(), { outcome: 'failed' });
  assertEquals(t.db.briefDrafts[0].error_code, 'draft_invalid');
});

Deno.test('attempt 2 (the hourly re-kick) uses claude-sonnet-5-5', async () => {
  const t = await setup();
  t.db.briefDrafts[0].attempts = 1; // a first attempt that crashed, queued again by stale_brief_drafts
  await call(t.handler, { draftId: t.draftId });
  assertEquals(JSON.parse(t.sent[0]).model, 'claude-sonnet-5-5');
  assertEquals(t.db.briefDrafts[0].model, 'claude-sonnet-5-5');
});

Deno.test('a draft of an order that moved on (declined) is not claimed: failed not_needed, no Claude call, no alert', async () => {
  const t = await setup();
  t.o.stage = 'declined';
  assertEquals(await (await call(t.handler, { draftId: t.draftId })).json(), { outcome: 'skipped' });
  assertEquals([t.db.briefDrafts[0].status, t.db.briefDrafts[0].error_code], ['failed', 'not_needed']);
  assertEquals(t.sent.length, 0);
  assertEquals(t.db.ownerAlerts, []);
});

Deno.test('a draft that is not queued is not called twice; an unknown one is not_found', async () => {
  const t = await setup();
  await call(t.handler, { draftId: t.draftId });
  assertEquals(await (await call(t.handler, { draftId: t.draftId })).json(), { outcome: 'skipped' });
  assertEquals(await (await call(t.handler, { draftId: 999 })).json(), { outcome: 'not_found' });
  assertEquals(t.sent.length, 1);
});

Deno.test('a Redraft sends the previous draft and the note', async () => {
  const t = await setup();
  await call(t.handler, { draftId: t.draftId });
  const { draftId } = await t.db.queueBriefDraft(t.o.id, 'simpler, 3 screens');
  await call(t.handler, { draftId: draftId! });
  const text = JSON.parse(t.sent[1]).messages[0].content.find((b: { type: string }) => b.type === 'text').text;
  assert(text.includes('simpler, 3 screens') && text.includes('Your plants'));
});
