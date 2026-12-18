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

async function setup(claude: Claude = () => answer(DRAFT), stage = 'submitted', plan = 'basic') {
  const db = createFakeDb(() => T0);
  const sent: string[] = [];
  const gh: string[] = [];
  const f = ((url: string, init: RequestInit = {}) => {
    if (url === 'https://api.anthropic.com/v1/messages') {
      sent.push(String(init.body));
      return Promise.resolve(claude(JSON.parse(String(init.body))));
    }
    if (url.startsWith('https://api.github.com/')) {
      gh.push(`${/\/workflows\/([\w.]+)\/dispatches$/.exec(url)?.[1]} ${JSON.stringify(JSON.parse(String(init.body)).inputs)}`);
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (url.startsWith('https://api.pushover.net')) return Promise.resolve(Response.json({ status: 1 }));
    return Promise.reject(new Error(`unexpected ${url}`));
  }) as unknown as typeof fetch;
  const env = (k: string) => ({ DAILY_CRON_SECRET: CRON, ANTHROPIC_API_KEY: 'sk-test', PUSHOVER_TOKEN: 'p', PUSHOVER_USER: 'u', STUDIO_REPO: 'acme/studio', STUDIO_GITHUB_TOKEN: 'ghp_x' } as Record<string, string>)[k];
  const o = await seedOrder(db, {
    plan, stage, first_name: 'Sam', client_email: 'sam@example.com', phone: '+447911123456', payment_state: 'held',
    summary: { cards: [{ key: 'purpose', title: 'What for', text: 'Sam wants a plant app, ring 07911 123456', flagged: false, note: '' }] },
  });
  o.uploads = [{ path: `orders/${o.id}/0.jpg` }];
  const { draftId } = await db.queueBriefDraft(o.id, null);
  return { db, sent, gh, o, draftId: draftId!, handler: briefDraft({ db, fetch: f, now: () => T0, env }) };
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

Deno.test('a ready draft starts a mockup', async () => {
  const t = await setup();
  assertEquals((await (await call(t.handler, { draftId: t.draftId })).json()), { outcome: 'ready' });
  assertEquals(t.db.builds.map((b) => [b.kind, b.started_by, b.draft_id, b.status]), [['mockup', 'auto', t.draftId, 'starting']]);
  assertEquals(t.gh, ['build.yml {"build_id":"1"}']);
  assertEquals(t.db.briefDrafts[0].mockup_status, 'running');
  assertEquals(t.o.stage, 'submitted', 'a mockup never moves the stage');
});

Deno.test('a draft with an invalid or missing deck is still ready, with deck null, and starts no mockup (its brief goes plain)', async () => {
  for (const deck of [{ ...DECK, steps: [] }, undefined]) {
    const { deck: _d, ...rest } = DRAFT;
    const t = await setup(() => answer(deck === undefined ? rest : { ...DRAFT, deck }));
    const logs = await captureLogs(async () => {
      assertEquals((await (await call(t.handler, { draftId: t.draftId })).json()), { outcome: 'ready' });
    });
    assert(logs.includes('deck_invalid'));
    assertEquals([t.db.briefDrafts[0].status, t.db.briefDrafts[0].deck, t.db.briefDrafts[0].mockup_status], ['ready', null, 'none']);
    assertEquals([t.db.builds.length, t.gh], [0, []]);
    assertEquals(t.db.ownerAlerts.map((a) => a.kind), ['draft_ready']);
  }
});

Deno.test('an order on an old plan starts no mockup (mockups are only for $39 orders); the answer stays ready', async () => {
  const t = await setup(undefined, 'submitted', 'two_weeks');
  assertEquals((await (await call(t.handler, { draftId: t.draftId })).json()), { outcome: 'ready' });
  assertEquals([t.db.builds.length, t.gh, t.db.briefDrafts[0].mockup_status], [0, [], 'none']);
});

Deno.test('a busy order starts no mockup and the answer stays ready', async () => {
  const t = await setup();
  t.db.builds.push({ id: 1, order_id: t.o.id, kind: 'sketch', status: 'running' } as unknown as (typeof t.db.builds)[number]);
  assertEquals((await (await call(t.handler, { draftId: t.draftId })).json()), { outcome: 'ready' });
  assertEquals(t.db.builds.filter((b) => b.kind === 'mockup').length, 0);
  assertEquals(t.gh, []);
  assertEquals(t.db.ownerAlerts.map((a) => a.kind), ['draft_ready']);
});

Deno.test('a failed draft starts no mockup', async () => {
  const t = await setup(() => answer({ nonsense: true }));
  assertEquals((await (await call(t.handler, { draftId: t.draftId })).json()), { outcome: 'failed' });
  assertEquals(t.db.builds.length, 0);
});

Deno.test('a refused dispatch rings build_failed and the draft answer is still ready', async () => {
  const t = await setup();
  const env = (k: string) => ({ DAILY_CRON_SECRET: CRON, ANTHROPIC_API_KEY: 'sk-test', PUSHOVER_TOKEN: 'p', PUSHOVER_USER: 'u' } as Record<string, string>)[k];
  const h = briefDraft({ db: t.db, fetch: ((u: string, i: RequestInit) => u.startsWith('https://api.github.com/')
    ? Promise.resolve(new Response(null, { status: 500 })) : u.includes('anthropic') ? Promise.resolve(answer(DRAFT)) : Promise.resolve(Response.json({ status: 1 }))) as unknown as typeof fetch,
  now: () => T0, env: (k) => k === 'STUDIO_REPO' ? 'acme/studio' : k === 'STUDIO_GITHUB_TOKEN' ? 'ghp_x' : env(k) });
  assertEquals((await (await call(h, { draftId: t.draftId })).json()), { outcome: 'ready' });
  assertEquals(t.db.builds[0].status, 'failed');
  assert(t.db.ownerAlerts.some((a) => a.kind === 'build_failed'));
});

Deno.test('AI spend: a ready draft records its cost (source draft, ref the draft id, priced by the answering model)', async () => {
  const t = await setup(() => Response.json({
    model: 'claude-sonnet-5-5', usage: { input_tokens: 30_000, output_tokens: 10_000 },
    stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(DRAFT) }],
  }));
  assertEquals(await (await call(t.handler, { draftId: t.draftId })).json(), { outcome: 'ready' });
  assertEquals(t.db.aiSpend.map(({ at: _, ...r }) => r), [{ source: 'draft', ref: String(t.draftId), model: 'claude-sonnet-5-5', costUsd: 0.16 }]);
  assertEquals(t.db.ownerAlerts.some((a) => a.kind === 'ai_limit'), false);
});

Deno.test('AI spend: Anthropic refusing for the monthly limit fails the draft, records nothing and rings ai_limit once a day', async () => {
  const t = await setup(() => Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.' } }, { status: 400 }));
  const logs = await captureLogs(async () => {
    assertEquals(await (await call(t.handler, { draftId: t.draftId })).json(), { outcome: 'failed' });
  });
  assertEquals(t.db.briefDrafts[0].error_code, 'claude_limit');
  assertEquals(t.db.aiSpend.length, 0);
  const ai = t.db.ownerAlerts.filter((a) => a.kind === 'ai_limit');
  assertEquals(ai.map((a) => [a.dedupe_key, a.priority, a.order_id]), [['ai_limit:2026-12-12', 2, null]]);
  assert(!JSON.stringify(logs).includes('usage limits'), 'the API message never reaches a log');
  // a Redraft refused the same day rings nothing new
  const again = await t.db.queueBriefDraft(t.o.id, 'shorter');
  if (again.draftId) await call(t.handler, { draftId: again.draftId });
  assertEquals(t.db.ownerAlerts.filter((a) => a.kind === 'ai_limit').length, 1);
});
