import { assert, assertEquals } from 'jsr:@std/assert@1';
import { createFakeDb, type OrderRow, PLAN_RULES } from '../_shared/db.ts';
import { seedOrder } from '../_shared/orderTestKit.ts';
import { CHECK_SYSTEM, TIDY_SYSTEM } from '../_shared/notesAi.ts';
import { hashPairCode } from '../_shared/pairCode.ts';
import { hashToken } from '../_shared/tokens.ts';
import { captureLogs } from '../_shared/orderTestKit.ts';
import { makeHandler } from './index.ts';

const SLUG = 'nw-aaaaaaaaaa';
const ORIGIN = `https://${SLUG}.pages.dev`;
const KEY = 'notes-key-abcdefghijklmnopqrstuvwxyz0123456789';
const T0 = '2026-12-09T15:00:00Z'; // 10:00 ET

type Body = { system: string; messages: { content: string }[] };
type Reply = (user: string) => unknown;

/** A notes key paired to a delivered Starter order, and a fake Claude that answers tidy and check by prompt. */
async function setup(over: Partial<OrderRow> = {}) {
  let t = new Date(T0);
  const db = createFakeDb(() => t);
  const o = await seedOrder(db, {
    stage: 'delivered', plan: 'starter', app_slug: SLUG, delivered_at: '2026-12-09T00:00:00.000Z',
    plan_ends_at: '2026-12-12T00:00:00.000Z', rounds_max: 3, rounds_per_day: null, brief_version: 1, ...over,
  });
  db.briefs.push({ id: 1, order_id: o.id, version: 1, markdown: '# Plant Pal\n\nOne screen: a list of plants.', pdf_path: 'p', counted: true, created_at: T0 });
  await db.mintPairCode(o.id, 'seed');
  await db.redeemPairCode('seed', await hashToken(KEY));
  const claude = { tidy: null as Reply | null, check: null as Reply | null, calls: [] as Body[], status: 500 };
  const emails: { to: string; subject: string; text: string }[] = [];
  const f = ((url: string, init?: RequestInit) => {
    if (url === 'https://api.resend.com/emails') {
      const m = JSON.parse(init!.body as string);
      emails.push({ to: m.to, subject: m.subject, text: m.text });
      return Promise.resolve(Response.json({ id: 'e1' }));
    }
    if (url !== 'https://api.anthropic.com/v1/messages') throw new Error(`unexpected ${url}`);
    const b = JSON.parse(init!.body as string) as Body;
    claude.calls.push(b);
    const reply = b.system === TIDY_SYSTEM ? claude.tidy : b.system === CHECK_SYSTEM ? claude.check : null;
    if (!reply) return Promise.resolve(new Response('{}', { status: claude.status }));
    return Promise.resolve(Response.json({
      usage: { input_tokens: 10_000, output_tokens: 1_000 }, content: [{ type: 'tool_use', name: 'submit_cards', input: reply(b.messages[0].content) }],
    }));
  }) as unknown as typeof fetch;
  const ENV: Record<string, string> = { ANTHROPIC_API_KEY: 'sk-test', ORDER_TOKEN_SECRET: 's'.repeat(32) };
  const h = makeHandler({ db, fetch: f, now: () => t, env: (k) => ENV[k] });
  return { db, o, claude, h, emails, setNow: (iso: string) => (t = new Date(iso)) };
}

const post = (body: unknown, origin: string | null = ORIGIN, ip = '1.2.3.4') => {
  const headers: Record<string, string> = { 'cf-connecting-ip': ip };
  if (origin) headers.origin = origin;
  return new Request('https://x/client-notes', { method: 'POST', headers, body: JSON.stringify(body) });
};
const call = async (h: (r: Request) => Promise<Response>, body: unknown, origin?: string | null, ip?: string) => {
  const res = await h(post(body, origin, ip));
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
};

/** Check's echo: every line back as itself, tag style, not flagged. */
const echoCheck: Reply = (user) => {
  const list = JSON.parse(user.split('<client_words>\n')[1].split('\n</client_words>')[0]) as { index: number; text: string; kind: string }[];
  return { lines: list.map((l) => ({ index: l.index, from: l.text, text: l.text, kind: l.kind, tag: 'style', flagged: false, reason: '' })) };
};
const lines = (n: number, prefix = 'Change number') => Array.from({ length: n }, (_, i) => ({ text: `${prefix} ${i + 1}`, kind: 'change' }));

Deno.test('client-notes: CORS only for client app origins; any other origin is 403', async () => {
  const { h } = await setup();
  const pre = await h(new Request('https://x/client-notes', { method: 'OPTIONS', headers: { origin: ORIGIN } }));
  assertEquals([pre.status, pre.headers.get('access-control-allow-origin')], [204, ORIGIN]);
  const preview = await h(new Request('https://x/client-notes', { method: 'OPTIONS', headers: { origin: `https://b12.${SLUG}.pages.dev` } }));
  assertEquals(preview.headers.get('access-control-allow-origin'), `https://b12.${SLUG}.pages.dev`);
  for (const origin of ['https://ninthwindow.app', 'https://evil.pages.dev', `https://handover.${SLUG}.pages.dev`, `https://r2.${SLUG}.pages.dev`,
    `https://random-alias.${SLUG}.pages.dev`, `https://b.${SLUG}.pages.dev`, `http://${SLUG}.pages.dev`, `https://${SLUG}.pages.dev.evil.com`, null]) {
    const pf = await h(new Request('https://x/client-notes', { method: 'OPTIONS', headers: origin ? { origin } : {} }));
    assertEquals(pf.headers.get('access-control-allow-origin'), null);
    const r = await call(h, { action: 'status', key: KEY }, origin);
    assertEquals([r.status, r.body], [403, { error: 'wrong_origin' }]);
    assertEquals(r.headers.get('access-control-allow-origin'), null);
  }
  const ok = await call(h, { action: 'status', key: KEY });
  assertEquals([ok.status, ok.headers.get('access-control-allow-origin')], [200, ORIGIN]);
});

Deno.test('client-notes: a key for nw-aaaaaaaaaa used from nw-bbbbbbbbbb.pages.dev is 403 wrong_app, for every action', async () => {
  const { db, h, claude } = await setup();
  claude.tidy = () => ({ items: [{ from: 'make it blue', text: 'Make it blue', kind: 'change' }] });
  claude.check = echoCheck;
  const other = 'https://nw-bbbbbbbbbb.pages.dev';
  for (const body of [
    { action: 'status', key: KEY }, { action: 'tidy', key: KEY, words: 'make it blue' }, { action: 'check', key: KEY, items: lines(1) },
    { action: 'photo', key: KEY }, { action: 'send', key: KEY, items: lines(1) },
  ]) {
    const r = await call(h, body, other);
    assertEquals([r.status, r.body], [403, { error: 'wrong_app' }], body.action);
  }
  assertEquals(claude.calls.length, 0);
  assertEquals(db.rounds.length, 0);
});

Deno.test('client-notes: an unknown, missing or revoked key is 401 bad_key', async () => {
  const { db, o, h } = await setup();
  for (const key of ['nope-nope-nope-nope-nope-nope', undefined, 5, 'x'.repeat(500)]) {
    assertEquals(await call(h, { action: 'status', key }).then((x) => [x.status, x.body]), [401, { error: 'bad_key' }]);
  }
  await db.revokeNotesKeys(o.id);
  assertEquals((await call(h, { action: 'status', key: KEY })).status, 401);
  assertEquals((await call(h, { action: 'nope', key: KEY })).status, 401);
});

Deno.test('client-notes: unknown action is 400; a bad body is 400', async () => {
  const { h } = await setup();
  assertEquals((await call(h, { action: 'dance', key: KEY })).body, { error: 'bad_request' });
  const r = await h(new Request('https://x/client-notes', { method: 'POST', headers: { origin: ORIGIN }, body: 'not json' }));
  assertEquals(r.status, 400);
});

Deno.test('client-notes pair: a code trades for a fresh key (only its hash kept); used/unknown 400, expired 410, other app 400 (not burned)', async () => {
  const { db, o, h, setNow } = await setup();
  await db.mintPairCode(o.id, await hashPairCode('ABC234'));
  const r = await call(h, { action: 'pair', code: ' abc234 ' });
  assertEquals(r.status, 200);
  assert(typeof r.body.key === 'string' && r.body.key.length >= 40);
  const hashes = db.notesKeys.map((k) => k.key_hash);
  assert(hashes.includes(await hashToken(r.body.key)) && !hashes.includes(r.body.key));
  assertEquals((await call(h, { action: 'status', key: r.body.key })).status, 200);
  assertEquals(await call(h, { action: 'pair', code: 'ABC234' }).then((x) => [x.status, x.body]), [400, { error: 'bad_code' }]); // used
  assertEquals(await call(h, { action: 'pair', code: 'ZZZ999' }).then((x) => [x.status, x.body]), [400, { error: 'bad_code' }]); // unknown
  assertEquals(await call(h, { action: 'pair', code: 'ABC1' }).then((x) => [x.status, x.body]), [400, { error: 'bad_code' }]); // malformed
  await db.mintPairCode(o.id, await hashPairCode('DEF567'));
  // from another app's origin: refused before the code is spent, and answered like an unknown code
  assertEquals(await call(h, { action: 'pair', code: 'DEF567' }, 'https://nw-bbbbbbbbbb.pages.dev').then((x) => [x.status, x.body]),
    [400, { error: 'bad_code' }]);
  const def = await hashPairCode('DEF567');
  assertEquals(db.pairCodes.find((c) => c.code_hash === def)?.used_at, null);
  setNow('2026-12-09T15:10:00Z');
  assertEquals(await call(h, { action: 'pair', code: 'DEF567' }).then((x) => [x.status, x.body]), [410, { error: 'expired' }]);
});

Deno.test('client-notes pair: 10 an hour per IP, then 429', async () => {
  const { h } = await setup();
  for (let i = 0; i < 10; i++) assertEquals((await call(h, { action: 'pair', code: 'ZZZ999' })).status, 400);
  assertEquals(await call(h, { action: 'pair', code: 'ZZZ999' }).then((x) => [x.status, x.body]), [429, { error: 'rate_limited' }]);
  assertEquals((await call(h, { action: 'pair', code: 'ZZZ999' }, ORIGIN, '5.6.7.8')).status, 400);
});

Deno.test('client-notes status: open, left, max, perDay, until, reason', async () => {
  const { db, o, h } = await setup();
  assertEquals((await call(h, { action: 'status', key: KEY })).body,
    { open: true, left: 3, max: 3, perDay: false, until: '2026-12-12T00:00:00.000Z', reason: null });
  o.plan = 'thirty_days';
  o.rounds_max = null;
  o.rounds_per_day = 3;
  assertEquals((await call(h, { action: 'status', key: KEY })).body,
    { open: true, left: 3, max: 3, perDay: true, until: '2026-12-12T00:00:00.000Z', reason: null });
  o.closing_at = T0;
  assertEquals((await call(h, { action: 'status', key: KEY })).body,
    { open: false, left: 3, max: 3, perDay: true, until: '2026-12-12T00:00:00.000Z', reason: 'closing' });
  assertEquals(db.rounds.length, 0);
});

Deno.test('client-notes tidy: the new words become items; current is context; the brief title goes with it', async () => {
  const { h, claude } = await setup();
  claude.tidy = () => ({
    items: [
      { from: 'make the header blue', text: 'Make the header blue', kind: 'change' },
      { from: 'add a rocket ship', text: 'Add a rocket ship', kind: 'change' }, // not in the words: dropped
    ],
  });
  const r = await call(h, { action: 'tidy', key: KEY, words: 'um make the header blue please', current: [{ text: 'Add a logo', kind: 'change' }] });
  assertEquals([r.status, r.body], [200, { items: [{ text: 'Make the header blue', kind: 'change' }] }]);
  const user = claude.calls[0].messages[0].content;
  assert(user.includes('Plant Pal') && user.includes('Add a logo') && user.includes('<client_words>\num make the header blue please\n</client_words>'));
  assert(!user.includes('Ann') && !user.includes('ann@example.com'));
});

Deno.test('client-notes tidy: over 24,000 characters is 413; nothing traceable is 422; Claude failing is 502', async () => {
  const { h, claude } = await setup();
  assertEquals(await call(h, { action: 'tidy', key: KEY, words: 'a'.repeat(24_001) }).then((x) => [x.status, x.body]), [413, { error: 'too_long' }]);
  assertEquals((await call(h, { action: 'tidy', key: KEY, words: '   ' })).status, 400);
  claude.tidy = () => ({ items: [{ from: 'teleport', text: 'Teleport', kind: 'change' }] });
  assertEquals(await call(h, { action: 'tidy', key: KEY, words: 'make it blue' }).then((x) => [x.status, x.body]), [422, { error: 'nothing_found' }]);
  claude.tidy = null; // Claude answers 500
  const logs = await captureLogs(async () => {
    assertEquals(await call(h, { action: 'tidy', key: KEY, words: 'make it blue secretword' }).then((x) => [x.status, x.body]), [502, { error: 'tidy_failed' }]);
  });
  assert(!logs.includes('secretword') && !logs.includes(KEY) && logs.includes('claude_http'));
});

Deno.test('client-notes tidy: the 11th tidy in an ET day is 429 limit; the next ET day is fresh', async () => {
  const { h, claude, setNow } = await setup();
  claude.tidy = () => ({ items: [{ from: 'make it blue', text: 'Make it blue', kind: 'change' }] });
  for (let i = 0; i < 10; i++) assertEquals((await call(h, { action: 'tidy', key: KEY, words: 'make it blue' })).status, 200);
  setNow('2026-12-10T04:59:00Z'); // 23:59 ET, still the same ET day
  assertEquals(await call(h, { action: 'tidy', key: KEY, words: 'make it blue' }).then((x) => [x.status, x.body]), [429, { error: 'limit' }]);
  assertEquals(claude.calls.length, 10);
  setNow('2026-12-10T05:01:00Z'); // 00:01 ET the next day
  assertEquals((await call(h, { action: 'tidy', key: KEY, words: 'make it blue' })).status, 200);
});

Deno.test('client-notes check: splits and flags, saves the answer on the key; 10 a day; over 25 lines is 422', async () => {
  const { db, h, claude } = await setup();
  claude.check = () => ({
    lines: [
      { index: 0, from: 'Make it blue', text: 'Make it blue', kind: 'change', tag: 'style', flagged: false, reason: '' },
      { index: 0, from: 'add a settings page', text: 'Add a settings page', kind: 'change', tag: 'feature', flagged: true,
        reason: 'The brief has "One screen"; this adds a settings screen.' },
      { index: 1, from: 'Love the icons', text: 'Love the icons', kind: 'change', tag: 'praise', flagged: false, reason: '' },
    ],
  });
  const items = [{ text: 'Make it blue and add a settings page', kind: 'change' }, { text: 'Love the icons', kind: 'change' }];
  const r = await call(h, { action: 'check', key: KEY, items });
  assertEquals(r.status, 200);
  assertEquals(r.body.items, [
    { text: 'Make it blue', kind: 'change', tag: 'style', flagged: false, splitFrom: 0, splitCount: 2 },
    { text: 'Add a settings page', kind: 'change', tag: 'feature', flagged: true, reason: 'The brief has "One screen"; this adds a settings screen.', splitFrom: 0, splitCount: 2 },
    { text: 'Love the icons', kind: 'change', tag: 'praise', flagged: false },
  ]);
  assertEquals(db.notesKeys[0].last_check, r.body.items);
  assert(claude.calls[0].messages[0].content.includes('One screen: a list of plants.'));
  assertEquals(await call(h, { action: 'check', key: KEY, items: lines(26) }).then((x) => [x.status, x.body]), [422, { error: 'too_many', count: 26 }]);
  for (let i = 0; i < 9; i++) assertEquals((await call(h, { action: 'check', key: KEY, items })).status, 200);
  assertEquals(await call(h, { action: 'check', key: KEY, items }).then((x) => [x.status, x.body]), [429, { error: 'limit' }]);
  assertEquals((await call(h, { action: 'check', key: KEY, items: [] })).status, 400);
});

Deno.test('client-notes send: checked lines go as checked, with the check\'s tags and flags; raw words kept', async () => {
  const { db, o, h, claude } = await setup();
  claude.check = () => ({
    lines: [
      { index: 0, from: 'Make it blue', text: 'Make it blue', kind: 'change', tag: 'style', flagged: false, reason: '' },
      { index: 1, from: 'Add a settings page', text: 'Add a settings page', kind: 'change', tag: 'feature', flagged: true, reason: 'The brief has "One screen".' },
    ],
  });
  const items = [{ text: 'Make it blue', kind: 'change' }, { text: 'Add a settings page', kind: 'change' }];
  assertEquals((await call(h, { action: 'check', key: KEY, items })).status, 200);
  const sent = await call(h, { action: 'send', key: KEY, items: [{ ...items[0], flagged: true, tag: 'bug' }, items[1]], raw: 'make it blue and a settings page' });
  assertEquals([sent.status, sent.body.number], [200, 1]);
  assertEquals(claude.calls.length, 1); // nothing changed since the check: no second call
  assertEquals(db.notes.map((n) => [n.text, n.tag, n.flagged, n.flag_reason]), [
    ['Make it blue', 'style', false, null], ['Add a settings page', 'feature', true, 'The brief has "One screen".'],
  ]);
  assertEquals(db.rounds[0].raw_words, 'make it blue and a settings page');
  assertEquals(db.rounds[0].order_id, o.id);
  assertEquals(db.notesKeys[0].last_check, []); // a sent round starts the next check afresh
});

Deno.test('client-notes send: a line edited after the check into three changes is checked again and stored as 3 notes (Review Focus 2)', async () => {
  const { db, h, claude } = await setup();
  claude.check = echoCheck;
  const checked = [{ text: 'Make it blue', kind: 'change' }, { text: 'Bigger buttons', kind: 'change' }];
  assertEquals((await call(h, { action: 'check', key: KEY, items: checked })).status, 200);
  const bundle = 'Bigger buttons, a dark mode, and a new logo';
  claude.check = () => ({
    lines: [
      { index: 0, from: 'Bigger buttons', text: 'Bigger buttons', kind: 'change', tag: 'layout', flagged: false, reason: '' },
      { index: 0, from: 'a dark mode', text: 'A dark mode', kind: 'change', tag: 'feature', flagged: true, reason: 'The brief has "One screen".' },
      { index: 0, from: 'a new logo', text: 'A new logo', kind: 'change', tag: 'style', flagged: false, reason: '' },
    ],
  });
  const photo = `${db.orders[0].id}/11111111-2222-4333-8444-555555555555.jpg`;
  const r = await call(h, { action: 'send', key: KEY, items: [checked[0], { text: bundle, kind: 'change', photo_path: photo }] });
  assertEquals(r.status, 200);
  // only the edited line went back to Claude
  const again = claude.calls[1].messages[0].content;
  assert(again.includes(bundle) && !again.includes('Make it blue'));
  assertEquals(db.notes.map((n) => [n.position, n.text, n.tag, n.flagged, n.photo_path]), [
    [1, 'Make it blue', 'style', false, null],
    [2, 'Bigger buttons', 'layout', false, photo],
    [3, 'A dark mode', 'feature', true, null],
    [4, 'A new logo', 'style', false, null],
  ]);
  const ev = db.orderEvents.find((e) => e.kind === 'round_sent');
  assertEquals((ev?.detail as { notes: number }).notes, 4);
});

Deno.test('client-notes send: 23 checked lines plus one edited into 3 is 422 too_many { count: 26 }; nothing is sent', async () => {
  const { db, h, claude } = await setup();
  claude.check = echoCheck;
  const checked = lines(25);
  // the panel checks 25; Claude's echo saves them
  assertEquals((await call(h, { action: 'check', key: KEY, items: checked })).status, 200);
  claude.check = () => ({
    lines: [
      { index: 0, from: 'red', text: 'Make it red', kind: 'change', tag: 'style', flagged: false, reason: '' },
      { index: 0, from: 'green', text: 'Make it green', kind: 'change', tag: 'style', flagged: false, reason: '' },
      { index: 0, from: 'blue', text: 'Make it blue', kind: 'change', tag: 'style', flagged: false, reason: '' },
    ],
  });
  const items = [...checked.slice(0, 23), { text: 'red, green and blue', kind: 'change' }]; // 24 lines as sent
  const r = await call(h, { action: 'send', key: KEY, items });
  assertEquals([r.status, r.body], [422, { error: 'too_many', count: 26 }]);
  assertEquals([db.rounds.length, db.notes.length], [0, 0]);
});

Deno.test('client-notes send: 26 lines is 422 { count: 26 } without a Claude call; closed and none_left are 409', async () => {
  const { db, o, h, claude } = await setup();
  const r = await call(h, { action: 'send', key: KEY, items: lines(26) });
  assertEquals([r.status, r.body, claude.calls.length, db.rounds.length], [422, { error: 'too_many', count: 26 }, 0, 0]);
  claude.check = echoCheck;
  for (let i = 0; i < 3; i++) assertEquals((await call(h, { action: 'send', key: KEY, items: lines(1, `Round ${i}`) })).status, 200);
  assertEquals(await call(h, { action: 'send', key: KEY, items: lines(1) }).then((x) => [x.status, x.body]), [409, { error: 'none_left' }]);
  o.closing_at = T0;
  assertEquals(await call(h, { action: 'send', key: KEY, items: lines(1) }).then((x) => [x.status, x.body]), [409, { error: 'closed' }]);
});

Deno.test('client-notes send: a basic order gets one round, then the existing none_left', async () => {
  const { db, o, h, claude } = await setup();
  Object.assign(o, { plan: 'basic', rounds_max: PLAN_RULES.basic.roundsMax, rounds_per_day: PLAN_RULES.basic.roundsPerDay });
  claude.check = echoCheck;
  assertEquals((await call(h, { action: 'send', key: KEY, items: lines(1, 'It crashes') })).status, 200);
  assertEquals(await call(h, { action: 'send', key: KEY, items: lines(1, 'Another') }).then((x) => [x.status, x.body]), [409, { error: 'none_left' }]);
  assertEquals(db.rounds.length, 1);
});

Deno.test('client-notes send: a photo outside this order\'s folder, a blank line or long raw words are refused', async () => {
  const { db, h, claude } = await setup();
  claude.check = echoCheck;
  const other = `${crypto.randomUUID()}/11111111-2222-4333-8444-555555555555.jpg`;
  assertEquals((await call(h, { action: 'send', key: KEY, items: [{ text: 'x y z', kind: 'change', photo_path: other }] })).status, 400);
  assertEquals((await call(h, { action: 'send', key: KEY, items: [{ text: '  ', kind: 'change' }] })).status, 400);
  assertEquals((await call(h, { action: 'send', key: KEY, items: [{ text: 'a'.repeat(2001), kind: 'change' }] })).status, 400);
  assertEquals((await call(h, { action: 'send', key: KEY, items: lines(1), raw: 'a'.repeat(24_001) })).status, 413);
  assertEquals(db.rounds.length, 0);
});

Deno.test('client-notes send: a failed re-check sends nothing (never unchecked)', async () => {
  const { db, h } = await setup();
  const r = await call(h, { action: 'send', key: KEY, items: lines(1) });
  assertEquals([r.status, r.body, db.rounds.length], [502, { error: 'check_failed' }, 0]);
});

Deno.test('client-notes photo: a path under the order\'s folder and a signed upload URL; 5 per round draft', async () => {
  const { o, h, claude } = await setup();
  const paths: string[] = [];
  for (let i = 0; i < 5; i++) {
    const r = await call(h, { action: 'photo', key: KEY });
    assertEquals(r.status, 200);
    assert(new RegExp(`^${o.id}/[0-9a-f-]{36}\\.jpg$`).test(r.body.path));
    assert(r.body.uploadUrl.includes(`/note-photos/${r.body.path}`));
    paths.push(r.body.path);
  }
  assertEquals(new Set(paths).size, 5);
  assertEquals(await call(h, { action: 'photo', key: KEY }).then((x) => [x.status, x.body]), [429, { error: 'limit' }]);
  // a sent round starts a new draft
  claude.check = echoCheck;
  assertEquals((await call(h, { action: 'send', key: KEY, items: [{ text: 'Change one', kind: 'change', photo_path: paths[0] }] })).status, 200);
  assertEquals((await call(h, { action: 'photo', key: KEY })).status, 200);
  o.closing_at = T0;
  assertEquals(await call(h, { action: 'photo', key: KEY }).then((x) => [x.status, x.body]), [409, { error: 'closed' }]);
});

Deno.test('client-notes: logs carry reason codes only, never keys or client text', async () => {
  const { h } = await setup();
  const logs = await captureLogs(async () => {
    await call(h, { action: 'status', key: KEY }, 'https://nw-bbbbbbbbbb.pages.dev');
    await call(h, { action: 'tidy', key: KEY, words: 'my secret words' });
  });
  assert(!logs.includes(KEY) && !logs.includes('secret words'));
});

Deno.test('client-notes send: an edited line that comes back as one line keeps the client\'s own words; split pieces use the model\'s', async () => {
  const { db, h, claude } = await setup();
  claude.check = echoCheck;
  const checked = [{ text: 'Make it blue', kind: 'change' }];
  assertEquals((await call(h, { action: 'check', key: KEY, items: checked })).status, 200);
  claude.check = () => ({
    lines: [{ index: 0, from: 'bigger buttons', text: 'Enlarge every button', kind: 'change', tag: 'layout', flagged: true, reason: 'The brief has "One screen".' }],
  });
  const r = await call(h, { action: 'send', key: KEY, items: [{ text: '  Bigger buttons please ', kind: 'change' }] });
  assertEquals(r.status, 200);
  assertEquals(db.notes.map((n) => [n.text, n.tag, n.flagged, n.flag_reason]), [['Bigger buttons please', 'layout', true, 'The brief has "One screen".']]);
});

Deno.test('client-notes send: a line that would split into more than 10 is 422 too_many with the count; nothing is dropped or sent', async () => {
  const { db, h, claude } = await setup();
  claude.check = () => ({
    lines: Array.from({ length: 12 }, (_, i) => ({ index: 0, from: `item${i}`, text: `Item ${i}`, kind: 'change', tag: 'other', flagged: false, reason: '' })),
  });
  const text = Array.from({ length: 12 }, (_, i) => `item${i}`).join(' and ');
  const r = await call(h, { action: 'send', key: KEY, items: [{ text, kind: 'change' }] });
  assertEquals([r.status, r.body], [422, { error: 'too_many', count: 12 }]);
  assertEquals([db.rounds.length, db.notes.length], [0, 0]);
});

Deno.test('client-notes: the ET day follows daylight time (03:59Z is still yesterday in July, 04:01Z is today)', async () => {
  const { h, claude, setNow } = await setup();
  claude.tidy = () => ({ items: [{ from: 'make it blue', text: 'Make it blue', kind: 'change' }] });
  setNow('2026-07-15T03:59:00Z'); // 23:59 EDT on the 14th
  for (let i = 0; i < 10; i++) assertEquals((await call(h, { action: 'tidy', key: KEY, words: 'make it blue' })).status, 200);
  assertEquals((await call(h, { action: 'tidy', key: KEY, words: 'make it blue' })).status, 429);
  setNow('2026-07-15T04:01:00Z'); // 00:01 EDT on the 15th
  assertEquals((await call(h, { action: 'tidy', key: KEY, words: 'make it blue' })).status, 200);
});

Deno.test('client-notes check: a malformed model answer (flagged not boolean, kind or tag outside its enum) is 502 check_failed', async () => {
  const { h, claude } = await setup();
  const base = { index: 0, from: 'Make it blue', text: 'Make it blue', kind: 'change', tag: 'style', flagged: false, reason: '' };
  for (const bad of [{ flagged: 'false' }, { flagged: undefined }, { kind: 'idea' }, { tag: 'color' }, { tag: undefined }]) {
    claude.check = () => ({ lines: [{ ...base, ...bad }] });
    const r = await call(h, { action: 'check', key: KEY, items: [{ text: 'Make it blue', kind: 'change' }] });
    assertEquals([r.status, r.body], [502, { error: 'check_failed' }], JSON.stringify(bad));
  }
});

Deno.test('client-notes send: the owner gets one round_received alert and the client the "We\'ve got your round" email', async () => {
  const { db, h, claude, emails } = await setup();
  claude.check = () => ({
    lines: [
      { index: 0, from: 'Make it blue', text: 'Make it blue', kind: 'change', tag: 'style', flagged: false, reason: '' },
      { index: 1, from: 'Add a map', text: 'Add a map', kind: 'change', tag: 'feature', flagged: true, reason: 'New feature.' },
    ],
  });
  const sent = await call(h, { action: 'send', key: KEY, items: [{ text: 'Make it blue', kind: 'change' }, { text: 'Add a map', kind: 'change' }] });
  assertEquals(sent.status, 200);
  assertEquals(db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.title]), [['round_received', 'round_received:1', 'Round received · #1001 · starter · Round 1 · 1 flagged']]);
  assertEquals(emails.map((m) => [m.to, m.subject]), [['ann@example.com', "We've got your round"]]);
  assert(emails[0].text.startsWith("We've got round 1 for order #1001.\n\nIt comes back by Thu 10 Dec, 10:00 am ET."));
  assert(emails[0].text.includes('Open your order page: https://ninthwindow.app/#order-'));
  assert(!emails[0].text.includes('Make it blue'), 'the email never repeats the notes');
});

Deno.test('client-notes send: no client email sends no email; a failing email or alert never changes the answer', async () => {
  const { db, h, claude, emails } = await setup({ client_email: null });
  claude.check = echoCheck;
  assertEquals((await call(h, { action: 'send', key: KEY, items: lines(1) })).status, 200);
  assertEquals([emails.length, db.ownerAlerts.length], [0, 1]);
  const failing = await setup();
  failing.claude.check = echoCheck;
  failing.db.addOwnerAlert = () => Promise.reject(new Error('db_error'));
  failing.db.listRounds = () => Promise.reject(new Error('db_error'));
  const logs = await captureLogs(async () => {
    const r = await call(failing.h, { action: 'send', key: KEY, items: lines(1) });
    assertEquals([r.status, r.body.number], [200, 1]);
  });
  assertEquals(logs, 'alert_failed round_received\nclient_email_failed round_received error');
});

Deno.test('client-notes: AI spend: tidy and check record their cost (source tidy, ref the order); a 429 rings ai_limit', async () => {
  const { db, o, claude, h } = await setup();
  claude.tidy = () => ({ items: [{ from: 'make it blue', text: 'Make it blue', kind: 'change' }] });
  claude.check = echoCheck;
  assertEquals((await call(h, { action: 'tidy', key: KEY, words: 'make it blue' })).status, 200);
  assertEquals((await call(h, { action: 'check', key: KEY, items: lines(1) })).status, 200);
  assertEquals(db.aiSpend.map(({ at: _, ...r }) => r), [
    { source: 'tidy', ref: o.id, model: 'claude-haiku-5-5', costUsd: 0.0015 },
    { source: 'tidy', ref: o.id, model: 'claude-haiku-5-5', costUsd: 0.0015 },
  ]);
  claude.tidy = null;
  claude.status = 429;
  assertEquals((await call(h, { action: 'tidy', key: KEY, words: 'make it blue' })).status, 502);
  assertEquals(db.aiSpend.length, 2);
  assertEquals(db.ownerAlerts.filter((a) => a.kind === 'ai_limit').map((a) => a.dedupe_key), [`ai_limit:${T0.slice(0, 10)}`]);
});
