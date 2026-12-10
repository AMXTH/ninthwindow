import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { createDb, createFakeDb, type NoteItem } from './db.ts';
import { seedOrder } from './orderTestKit.ts';

// 0024: notes keys, pairing, rounds and notes (fake mirrors the SQL; the pgTAP test is the source of truth)
const line = (text: string, over: Partial<NoteItem> = {}): NoteItem => ({ text, kind: 'change', tag: 'style', flagged: false, flag_reason: null, ...over });

async function setup(over = {}, at = '2026-12-09T15:00:00Z') {
  let t = new Date(at);
  const db = createFakeDb(() => t);
  const o = await seedOrder(db, {
    stage: 'delivered', plan: 'starter', app_slug: 'nw-ssssssssss', delivered_at: '2026-12-09T00:00:00.000Z',
    plan_ends_at: '2026-12-12T00:00:00.000Z', rounds_max: 3, rounds_per_day: null, ...over,
  });
  return { db, o, setNow: (iso: string) => (t = new Date(iso)) };
}

Deno.test('pairing: mint, redeem, used, expired after 10 minutes, wrong stage', async () => {
  const { db, o, setNow } = await setup();
  assertEquals(await db.mintPairCode(crypto.randomUUID(), 'c0'), 'wrong_stage');
  assertEquals(await db.mintPairCode(o.id, 'c1'), 'ok');
  assertEquals(db.pairCodes[0]!.expires_at, '2026-12-09T15:10:00.000Z');
  assertEquals(await db.redeemPairCode('nope', 'k0'), { outcome: 'bad_code', orderId: null });
  assertEquals(await db.redeemPairCode('c1', 'k1'), { outcome: 'ok', orderId: o.id });
  assertEquals(await db.redeemPairCode('c1', 'k1b'), { outcome: 'used', orderId: null });
  assertEquals(await db.mintPairCode(o.id, 'c2'), 'ok');
  setNow('2026-12-09T15:10:00Z');
  assertEquals(await db.redeemPairCode('c2', 'k2'), { outcome: 'expired', orderId: null });
  assertEquals(db.notesKeys.map((k) => k.key_hash), ['k1']);
  // a dead code's hash can be minted again; a live one cannot
  assertEquals(await db.mintPairCode(o.id, 'c2'), 'ok');
  await assertRejects(() => db.mintPairCode(o.id, 'c2'));
  o.closing_at = '2026-12-09T15:10:00.000Z';
  assertEquals(await db.mintPairCode(o.id, 'c3'), 'wrong_stage');
});

Deno.test('a 4th device revokes the oldest key; keyOrder, saveLastCheck, revokeNotesKeys', async () => {
  const { db, o, setNow } = await setup();
  for (const [i, at] of ['15:00', '15:01', '15:02', '15:03'].entries()) {
    setNow(`2026-12-09T${at}:00Z`);
    assertEquals(await db.mintPairCode(o.id, `c${i}`), 'ok');
    assertEquals((await db.redeemPairCode(`c${i}`, `k${i}`)).outcome, 'ok');
  }
  assertEquals(db.notesKeys.filter((k) => !k.revoked_at).map((k) => k.key_hash), ['k1', 'k2', 'k3']);
  assertEquals(db.notesKeys[0]!.revoked_at, '2026-12-09T15:03:00.000Z');
  assert(db.orderEvents.some((e) => e.kind === 'notes_key_paired' && e.detail.revoked === 1));
  assertEquals(await db.keyOrder('k0'), null);
  assertEquals(await db.keyOrder('nope'), null);
  assertEquals(await db.keyOrder('k1'), {
    orderId: o.id, slug: 'nw-ssssssssss', plan: 'starter', stage: 'delivered', closingAt: null, planEndsAt: '2026-12-12T00:00:00.000Z',
    pausedAt: null, roundsLeft: { left: 3, perDay: false, open: true, reason: null },
  });
  assertEquals(db.notesKeys[1]!.last_used_at, '2026-12-09T15:03:00.000Z');
  assertEquals(await db.saveLastCheck('k1', [{ text: 'a' }]), true);
  assertEquals(db.notesKeys[1]!.last_check, [{ text: 'a' }]);
  assertEquals(await db.saveLastCheck('k0', []), false);
  assertEquals(await db.revokeNotesKeys(o.id), 3);
  assertEquals(await db.revokeNotesKeys(o.id), 0);
  assertEquals(await db.keyOrder('k1'), null);
  assert(db.orderEvents.some((e) => e.kind === 'notes_keys_revoked' && e.detail.count === 3));
});

async function paired(db: ReturnType<typeof createFakeDb>, orderId: string, key = 'k') {
  db.notesKeys.push({ id: db.notesKeys.length + 1, order_id: orderId, key_hash: key, created_at: '2026-12-09T00:00:00.000Z', last_used_at: null, revoked_at: null, last_check: null });
  return key;
}

Deno.test('Starter: 3 sends, the 4th none_left; the round is queued, due in 24 hours, and pauses the clock', async () => {
  const { db, o } = await setup();
  const k = await paired(db, o.id);
  const s1 = await db.submitRound(k, [line('Make the header blue'), line('Bigger logo?', { kind: 'question', tag: 'layout', flagged: true, flag_reason: ' New look. ' })], 'raw');
  assertEquals([s1.outcome, s1.number], ['sent', 1]);
  const r = db.rounds.find((x) => x.id === s1.roundId)!;
  assertEquals([r.status, r.counted, r.sent_at, r.due_at, r.raw_words], ['queued', true, '2026-12-09T15:00:00.000Z', '2026-12-10T15:00:00.000Z', 'raw']);
  const ns = await db.listNotes(s1.roundId!);
  assertEquals(ns.map((n) => [n.position, n.kind, n.flagged, n.flag_reason]), [[1, 'change', false, null], [2, 'question', true, 'New look.']]);
  assertEquals(o.paused_at, '2026-12-09T15:00:00.000Z');
  assertEquals((await db.submitRound(k, [line('b')], '  ')).number, 2);
  assertEquals(db.rounds.at(-1)!.raw_words, null);
  assertEquals((await db.submitRound(k, [line('c')], null)).outcome, 'sent');
  assertEquals(await db.submitRound(k, [line('d')], null), { outcome: 'none_left', roundId: null, number: null });
  assertEquals(await db.roundsLeft(o.id), { left: 0, perDay: false, open: false, reason: 'none_left' });
  assertEquals(db.rounds.length, 3);
  assert(db.orderEvents.some((e) => e.kind === 'round_sent' && e.detail.number === 1 && e.detail.notes === 2 && e.detail.flagged === 1));
});

Deno.test('30 days: 3 sends a day (ET), the 4th none_left, the next ET day sends again', async () => {
  // 2026-12-10T04:30Z is 23:30 ET on the 9th; 05:00Z is midnight ET
  const { db, o, setNow } = await setup({ plan: 'thirty_days', rounds_max: null, rounds_per_day: 3, plan_ends_at: '2027-01-08T00:00:00.000Z' }, '2026-12-10T04:30:00Z');
  const k = await paired(db, o.id);
  for (const t of ['a', 'b', 'c']) assertEquals((await db.submitRound(k, [line(t)], null)).outcome, 'sent');
  assertEquals((await db.submitRound(k, [line('d')], null)).outcome, 'none_left');
  assertEquals(await db.roundsLeft(o.id), { left: 0, perDay: true, open: false, reason: 'none_left' });
  setNow('2026-12-10T05:00:00Z');
  assertEquals(await db.roundsLeft(o.id), { left: 3, perDay: true, open: true, reason: null });
  assertEquals(await db.submitRound(k, [line('e')], null), { outcome: 'sent', roundId: 4, number: 4 });
  assertEquals((await db.roundsLeft(o.id)).left, 2);
});

Deno.test('limits and bad input: 26 lines, 6 photos, bad lines, unknown or revoked key', async () => {
  const { db, o } = await setup({ plan: 'two_weeks', rounds_max: 14 });
  const k = await paired(db, o.id);
  const many = (n: number, photo = false) => Array.from({ length: n }, (_, i) => line(`l${i}`, photo ? { photo_path: `${o.id}/p${i}.jpg` } : {}));
  assertEquals(await db.submitRound(k, many(26), null), { outcome: 'too_many', roundId: null, number: null });
  assertEquals((await db.submitRound(k, many(25), null)).outcome, 'sent');
  assertEquals((await db.submitRound(k, many(6, true), null)).outcome, 'too_many');
  const r5 = await db.submitRound(k, many(5, true), null);
  assertEquals((await db.listNotes(r5.roundId!)).filter((n) => n.photo_path).length, 5);
  for (const bad of [[], [line('')], [line('x'.repeat(2001))], [line('x', { kind: 'wish' as NoteItem['kind'] })], [line('x', { tag: 'mood' as NoteItem['tag'] })],
    [line('x', { photo_path: `${crypto.randomUUID()}/p.jpg` })], { text: 'x' } as unknown as NoteItem[]]) {
    assertEquals((await db.submitRound(k, bad, null)).outcome, 'bad');
  }
  assertEquals((await db.submitRound('nope', [line('x')], null)).outcome, 'bad');
  await db.revokeNotesKeys(o.id);
  assertEquals((await db.submitRound(k, [line('x')], null)).outcome, 'bad');
  assertEquals(db.rounds.length, 2);
});

Deno.test('closed: while closing, once the handover is ready, after the plan ends; not delivered', async () => {
  const { db, o } = await setup({ closing_at: '2026-12-09T14:00:00.000Z' });
  const k = await paired(db, o.id);
  assertEquals((await db.submitRound(k, [line('x')], null)).outcome, 'closed');
  assertEquals((await db.roundsLeft(o.id)).reason, 'closing');
  o.closing_at = null;
  o.handover_ready_at = '2026-12-09T14:00:00.000Z';
  assertEquals((await db.submitRound(k, [line('x')], null)).outcome, 'closed');
  o.handover_ready_at = null;
  o.plan_ends_at = '2026-12-09T14:00:00.000Z';
  assertEquals((await db.roundsLeft(o.id)).reason, 'ended');
  o.paused_at = '2026-12-09T13:00:00.000Z'; // paused before the end: the paused time is added back
  assertEquals((await db.roundsLeft(o.id)).open, true);
  o.stage = 'complete';
  assertEquals((await db.roundsLeft(o.id)).reason, 'ended');
  o.stage = 'testing';
  assertEquals((await db.submitRound(k, [line('x')], null)).outcome, 'closed');
  assertEquals(await db.roundsLeft(crypto.randomUUID()), { left: 0, perDay: false, open: false, reason: 'not_delivered' });
  assertEquals(db.rounds.length, 0);
});

Deno.test('striking every note returns the round, gives it back and resumes the clock', async () => {
  const { db, o, setNow } = await setup();
  const k = await paired(db, o.id);
  const s = await db.submitRound(k, [line('A new screen', { flagged: true, flag_reason: 'One screen.' }), line('And a login', { flagged: true })], null);
  assertEquals((await db.roundsLeft(o.id)).left, 2);
  const [n1, n2] = await db.listNotes(s.roundId!);
  assertEquals(await db.ruleNote(999, 'struck', null), 'not_found');
  setNow('2026-12-09T20:00:00Z');
  assertEquals(await db.ruleNote(n1!.id, 'struck', ' New feature. '), 'ok');
  assertEquals([n1!.ruling, n1!.ruling_reason], ['struck', 'New feature.']);
  assertEquals(await db.ruleNote(n2!.id, 'let_through', ''), 'ok');
  assertEquals([n2!.ruling_reason, db.rounds[0]!.status], [null, 'queued']);
  assertEquals(await db.ruleNote(n2!.id, 'struck', null), 'ok');
  assertEquals([db.rounds[0]!.status, db.rounds[0]!.counted], ['returned', false]);
  assertEquals((await db.roundsLeft(o.id)).left, 3);
  // paused 15:00 -> 20:00: the plan ends 5 hours later
  assertEquals([o.paused_at, o.plan_ends_at], [null, '2026-12-12T05:00:00.000Z']);
  assertEquals(db.orderEvents.filter((e) => e.kind === 'note_ruled').length, 3);
  assert(db.orderEvents.some((e) => e.kind === 'round_returned' && e.detail.round === s.roundId));
});

Deno.test('createDb: notes rpc names, arguments and row mapping', async () => {
  const calls: { path: string; body: unknown }[] = [];
  const replies: Record<string, unknown> = {
    save_last_check: true,
    mint_pair_code: 'ok',
    redeem_pair_code: [{ outcome: 'ok', order_id: 'o1' }],
    key_order: [{ order_id: 'o1', slug: 'nw-aaaaaaaaaa', plan: 'starter', stage: 'delivered', closing_at: null, plan_ends_at: '2026-12-12T00:00:00+00:00',
      paused_at: null, rounds_left: 2, per_day: false, open: true, reason: null }],
    rounds_left: [{ left: 0, per_day: true, open: false, reason: 'none_left' }],
    submit_round: [{ outcome: 'sent', round_id: 7, number: 2 }],
    rule_note: 'not_found',
    revoke_notes_keys: 2,
  };
  const f = (async (input: Request | string, init?: RequestInit) => {
    const r = new Request(input, init);
    const path = new URL(r.url).pathname;
    calls.push({ path, body: r.method === 'POST' ? await r.json() : null });
    const name = path.split('/').at(-1)!;
    if (path.endsWith('/rest/v1/notes')) return Response.json([{ id: 1, position: 1 }]);
    if (name === 'key_order' && calls.filter((c) => c.path.endsWith('key_order')).length > 1) return Response.json([]);
    return Response.json(replies[name] ?? null);
  }) as unknown as typeof fetch;
  const db = createDb('https://proj.supabase.co', 'service-key', f);
  assertEquals(await db.saveLastCheck('kh', [{ text: 'a' }]), true);
  assertEquals(await db.mintPairCode('o1', 'ch'), 'ok');
  assertEquals(await db.redeemPairCode('ch', 'kh'), { outcome: 'ok', orderId: 'o1' });
  assertEquals(await db.keyOrder('kh'), {
    orderId: 'o1', slug: 'nw-aaaaaaaaaa', plan: 'starter', stage: 'delivered', closingAt: null, planEndsAt: '2026-12-12T00:00:00+00:00',
    pausedAt: null, roundsLeft: { left: 2, perDay: false, open: true, reason: null },
  });
  assertEquals(await db.keyOrder('kh'), null);
  assertEquals(await db.roundsLeft('o1'), { left: 0, perDay: true, open: false, reason: 'none_left' });
  assertEquals(await db.submitRound('kh', [line('x')], 'raw'), { outcome: 'sent', roundId: 7, number: 2 });
  assertEquals(await db.ruleNote(5, 'struck', 'why'), 'not_found');
  assertEquals(await db.revokeNotesKeys('o1'), 2);
  assertEquals((await db.listNotes(7)).length, 1);
  const body = (name: string) => calls.find((c) => c.path === `/rest/v1/rpc/${name}`)?.body;
  assertEquals(body('save_last_check'), { p_key_hash: 'kh', p_items: [{ text: 'a' }] });
  assertEquals(body('mint_pair_code'), { p_order: 'o1', p_code_hash: 'ch' });
  assertEquals(body('redeem_pair_code'), { p_code_hash: 'ch', p_key_hash: 'kh' });
  assertEquals(body('key_order'), { p_key_hash: 'kh' });
  assertEquals(body('rounds_left'), { p_order: 'o1' });
  assertEquals(body('submit_round'), { p_key_hash: 'kh', p_items: [line('x')], p_raw: 'raw' });
  assertEquals(body('rule_note'), { p_note: 5, p_ruling: 'struck', p_reason: 'why' });
  assertEquals(body('revoke_notes_keys'), { p_order: 'o1' });
});

Deno.test('fake agrees with the SQL: code-point lengths, space/tab/CR/LF trims, the raw cap, check size, redeem while closing', async () => {
  const { db, o } = await setup({ plan: 'two_weeks', rounds_max: 14 });
  const k = await paired(db, o.id);
  // SQL length() counts code points: 2,000 emoji are 2,000 characters (4,000 UTF-16 units)
  assertEquals((await db.submitRound(k, [line('😀'.repeat(2000))], null)).outcome, 'sent');
  assertEquals((await db.submitRound(k, [line('😀'.repeat(2001))], null)).outcome, 'bad');
  assertEquals((await db.submitRound(k, [line('x')], 'w'.repeat(24001))).outcome, 'bad');
  assertEquals((await db.submitRound(k, [line('x')], '😀'.repeat(24000))).outcome, 'sent');
  // btrim(x, E' \t\r\n'): a no-break space is not blank
  const s = await db.submitRound(k, [line('a', { flag_reason: ' \t\r\nwhy\r\n' }), line('b', { flag_reason: ' ' })], ' ');
  const [n1, n2] = await db.listNotes(s.roundId!);
  assertEquals([n1!.flag_reason, n2!.flag_reason, db.rounds.at(-1)!.raw_words], ['why', ' ', ' ']);
  await db.ruleNote(n1!.id, 'let_through', ' ');
  assertEquals(n1!.ruling_reason, ' ');
  await db.ruleNote(n1!.id, 'let_through', ' \t\r\n');
  assertEquals(n1!.ruling_reason, null);
  // save_last_check: a list of at most 25 lines
  await assertRejects(() => db.saveLastCheck(k, Array.from({ length: 26 }, () => ({ text: 'a' }))));
  await assertRejects(() => db.saveLastCheck(k, { text: 'a' }));
  assertEquals(await db.saveLastCheck(k, Array.from({ length: 25 }, () => ({ text: 'a' }))), true);
  // a code minted before Close job no longer connects a device
  assertEquals(await db.mintPairCode(o.id, 'c1'), 'ok');
  o.closing_at = '2026-12-09T15:00:00.000Z';
  assertEquals(await db.redeemPairCode('c1', 'k1'), { outcome: 'expired', orderId: null });
  assertEquals(db.notesKeys.map((x) => x.key_hash), [k]);
});

Deno.test('lastCheck and the note photo upload URL (fake and real)', async () => {
  const { db, o } = await setup();
  assertEquals(await db.mintPairCode(o.id, 'c1'), 'ok');
  assertEquals((await db.redeemPairCode('c1', 'k1')).outcome, 'ok');
  assertEquals(await db.lastCheck('k1'), null);
  await db.saveLastCheck('k1', [{ text: 'a' }]);
  assertEquals(await db.lastCheck('k1'), [{ text: 'a' }]);
  assertEquals(await db.lastCheck('nope'), null);
  await db.revokeNotesKeys(o.id);
  assertEquals(await db.lastCheck('k1'), null);

  const calls: { method: string; path: string; search: string; headers: Headers }[] = [];
  const f = (async (input: Request | string, init?: RequestInit) => {
    const r = new Request(input, init);
    const u = new URL(r.url);
    calls.push({ method: r.method, path: u.pathname, search: u.search, headers: r.headers });
    if (u.pathname === '/rest/v1/notes_keys') return Response.json({ last_check: [{ text: 'b' }] });
    if (u.pathname === '/rest/v1/pair_codes') return u.search.includes('code_hash=eq.ch') ? Response.json({ order_id: 'o9' }) : Response.json(null);
    if (u.pathname === '/rest/v1/orders') return Response.json({ app_slug: 'nw-qqqqqqqqqq' });
    if (u.pathname === '/storage/v1/object/upload/sign/note-photos/o1/p.jpg') return Response.json({ url: '/object/upload/sign/note-photos/o1/p.jpg?token=w' });
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  const real = createDb('https://proj.supabase.co', 'service-key', f);
  assertEquals(await real.lastCheck('kh'), [{ text: 'b' }]);
  assert(calls[0].search.includes('key_hash=eq.kh') && calls[0].search.includes('revoked_at=is.null'));
  const up = await real.createNotePhotoUploadUrl('o1/p.jpg');
  assert(up.startsWith('https://proj.supabase.co/storage/v1/object/upload/sign/note-photos/o1/p.jpg?token=w'));
  assert(calls[1].headers.get('x-upsert') !== 'true'); // never overwrites a photo
  assertEquals(await real.pairCodeSlug('ch'), 'nw-qqqqqqqqqq');
  assert(calls[3].search.includes('id=eq.o9'));
});

Deno.test('pairCodeSlug: the slug of the code\'s order, without spending the code', async () => {
  const { db, o } = await setup();
  assertEquals(await db.mintPairCode(o.id, 'c1'), 'ok');
  assertEquals(await db.pairCodeSlug('c1'), 'nw-ssssssssss');
  assertEquals(await db.pairCodeSlug('nope'), null);
  assertEquals(db.pairCodes[0]!.used_at, null);
});
