import { assert, assertEquals } from 'jsr:@std/assert@1';
import { hashToken } from '../_shared/tokens.ts';
import { captureLogs, post, seedOrder, setupOrder, TOKEN } from '../_shared/orderTestKit.ts';
import { makeHandler as view } from './index.ts';
import { diyLines, priceQuote, quoteLines } from '../_shared/quote.ts';

const KEYS = ['number', 'firstName', 'stage', 'paymentState', 'plan', 'feeCents', 'holdCents', 'holdExpiresAt', 'createdAt', 'summary', 'confirmable', 'refLinks', 'photos', 'briefChanges', 'briefChangesMax',
  'secondChanceUntil', 'closedBriefOnly', 'briefGist',
  'appUrl', 'roundsLeft', 'roundsMax', 'perDay', 'planEndsAt', 'paused', 'closing', 'rounds', 'hostedUntil', 'downloadUrl', 'previewCents', 'previewRefund', 'sketchUrl', 'path2'];
const PATH_NONE = { appUrl: null, roundsLeft: null, roundsMax: null, perDay: null, planEndsAt: null, paused: false, closing: false, rounds: [], hostedUntil: null, downloadUrl: null, previewCents: null, previewRefund: null, sketchUrl: null, path2: null };

Deno.test('order-view returns exactly the order page fields; briefUrl only when brief_path is set', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db);
  const res = await view(s.deps)(post({ orderToken: TOKEN }));
  assertEquals(res.status, 200);
  assertEquals(res.headers.get('access-control-allow-origin'), 'https://ninthwindow.app');
  const body = await res.json();
  assertEquals(Object.keys(body).sort(), [...KEYS].sort());
  assertEquals(body, {
    number: 1001, firstName: 'Ann', stage: 'brief', paymentState: 'held', plan: 'two_weeks', feeCents: 1500, holdCents: 8400,
    holdExpiresAt: '2026-12-10T10:00:00.000Z', createdAt: '2026-12-06T10:00:00.000Z', summary: [{ key: 'purpose', title: 'P', text: 'T', flagged: false, note: '' }],
    confirmable: true, refLinks: [], photos: 0, briefChanges: 0, briefChangesMax: 3, secondChanceUntil: null, closedBriefOnly: false, briefGist: null,
    ...PATH_NONE,
  });

  o.brief_path = `orders/${o.id}/brief.pdf`;
  const withBrief = await (await view(s.deps)(post({ orderToken: TOKEN }))).json();
  assertEquals(Object.keys(withBrief).sort(), [...KEYS, 'brief', 'briefUrl'].sort());
  assertEquals(withBrief.briefUrl, `https://signed.test/briefs/orders/${o.id}/brief.pdf?expiresIn=600`);
  // a PDF-only brief: no markdown
  assertEquals(withBrief.brief, { markdown: null, pdfUrl: withBrief.briefUrl, mockups: [], headline: null, fullMockups: [] });
});

Deno.test('order-view: the current brief version, its markdown, pdfUrl and the changes used', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db);
  const send = (expectedVersion: number, markdown: string, v: number) =>
    s.db.sendBrief({ orderId: o.id, expectedVersion, markdown, pdfPath: `${o.id}/v${v}-x.pdf`, force: false });
  assertEquals((await send(0, '# One', 1)).outcome, 'sent');
  assertEquals((await send(1, '# Two\n\nHello **there**', 2)).outcome, 'updated');
  const b = await (await view(s.deps)(post({ orderToken: TOKEN }))).json();
  assertEquals(b.briefChanges, 1);
  assertEquals(b.briefChangesMax, 3);
  assertEquals(b.brief, { markdown: '# Two\n\nHello **there**', pdfUrl: `https://signed.test/briefs/${o.id}/v2-x.pdf?expiresIn=600`, mockups: [], headline: null, fullMockups: [] });
});

Deno.test('order-view: briefGist is the first paragraph of the latest brief, plain and at most 200 characters; null for a PDF', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db);
  const send = (expectedVersion: number, markdown: string | null, v: number) =>
    s.db.sendBrief({ orderId: o.id, expectedVersion, markdown, pdfPath: `${o.id}/v${v}-x.pdf`, force: false });
  const gist = async () => (await (await view(s.deps)(post({ orderToken: TOKEN }))).json()).briefGist;
  assertEquals(await gist(), null, 'no brief yet');
  await send(0, '# Water tracker\n\nOne screen to count **glasses**.\n\nSecond paragraph.', 1);
  assertEquals(await gist(), 'One screen to count glasses.');
  await send(1, '# Only a heading\n\n- a list', 2);
  assertEquals(await gist(), null, 'no paragraph');
  await send(2, `# T\n\n${'word '.repeat(60)}`, 3);
  const long = await gist();
  assertEquals(long.length, 200);
  assert(long.endsWith('…'));
  await send(3, null, 4);
  assertEquals(await gist(), null, 'a PDF-only brief');
});

Deno.test('order-view: briefGist drops link syntax and cuts on code points', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db);
  const send = (expectedVersion: number, markdown: string | null, v: number) =>
    s.db.sendBrief({ orderId: o.id, expectedVersion, markdown, pdfPath: `${o.id}/v${v}-x.pdf`, force: false });
  const gist = async () => (await (await view(s.deps)(post({ orderToken: TOKEN }))).json()).briefGist;
  await send(0, 'See [the **site**](https://example.com/a) and <https://example.org/b> now.', 1);
  assertEquals(await gist(), 'See the site and https://example.org/b now.');
  await send(1, `${'a'.repeat(198)}😀 tail`, 2);
  const cut = await gist();
  assertEquals(Array.from(cut).length, 200);
  assertEquals(cut, `${'a'.repeat(198)}😀…`, 'the emoji at the cut stays whole');
});

Deno.test('order-view: a failed signed URL omits briefUrl instead of failing', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db);
  o.brief_path = `orders/${o.id}/brief.pdf`;
  s.db.createBriefUrl = () => Promise.reject(new Error('storage down'));
  let res!: Response;
  await captureLogs(async () => void (res = await view(s.deps)(post({ orderToken: TOKEN }))));
  assertEquals(res.status, 200);
  assertEquals(Object.keys(await res.json()).sort(), [...KEYS].sort());
});

Deno.test('order-view: a failed brief text read still shows the PDF link, logging brief_text_failed only', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db);
  assertEquals((await s.db.sendBrief({ orderId: o.id, expectedVersion: 0, markdown: '# One', pdfPath: `${o.id}/v1-x.pdf`, force: false })).outcome, 'sent');
  s.db.listBriefs = () => Promise.reject(new Error('db down'));
  let res!: Response;
  const logs = await captureLogs(async () => void (res = await view(s.deps)(post({ orderToken: TOKEN }))));
  assertEquals(res.status, 200);
  assertEquals((await res.json()).brief, { markdown: null, pdfUrl: `https://signed.test/briefs/${o.id}/v1-x.pdf?expiresIn=600`, mockups: [], headline: null, fullMockups: [] });
  assertEquals(logs.trim(), 'brief_text_failed');
});

Deno.test('order-view leaks no email, Stripe ids, token hash, answersHash or other orders', async () => {
  const s = setupOrder();
  await seedOrder(s.db);
  await seedOrder(s.db, { token_hash: await hashToken('other-token'), first_name: 'Bob', client_email: 'bob@example.com', number: 1002 });
  const text = await (await view(s.deps)(post({ orderToken: TOKEN }))).text();
  for (const secret of ['ann@example.com', 'bob@example.com', 'Bob', '1002', 'cus_1', 'pm_1', 'pi_fee_1', 'pi_hold_1', 'cs_1',
    await hashToken(TOKEN), 'answersHash', 'token']) {
    assert(!text.includes(secret), secret);
  }
});

Deno.test('order-view: unknown token 404, bad body 400, summary without cards is an empty list', async () => {
  const s = setupOrder();
  await seedOrder(s.db, { summary: null });
  assertEquals((await view(s.deps)(post({ orderToken: 'nope-nope-nope-nope-nope' }))).status, 404);
  assertEquals((await view(s.deps)(post({ orderToken: '' }))).status, 400);
  assertEquals((await view(s.deps)(post({ orderToken: 'x'.repeat(200) }))).status, 400);
  assertEquals((await view(s.deps)(post({}))).status, 400);
  assertEquals((await (await view(s.deps)(post({ orderToken: TOKEN }))).json()).summary, []);
});

Deno.test('order-view: rate limit 30/min per token, keyed on the token hash; the token is never logged', async () => {
  const s = setupOrder();
  await seedOrder(s.db);
  const logs = await captureLogs(async () => {
    for (let i = 0; i < 30; i++) assertEquals((await view(s.deps)(post({ orderToken: TOKEN }))).status, 200);
    assertEquals((await view(s.deps)(post({ orderToken: TOKEN }))).status, 429);
    assertEquals((await view(s.deps)(post({ orderToken: 'another-token-another' }))).status, 404, 'other tokens unaffected');
  });
  const keys = [...s.db.hits.keys()].join('\n');
  assert(keys.includes(await hashToken(TOKEN)));
  assert(!keys.includes(TOKEN));
  assert(!logs.includes(TOKEN));
});

Deno.test('order-view: confirmable says whether a failed hold has an intent the client can confirm (never the id)', async () => {
  const s = setupOrder();
  await seedOrder(s.db, { stage: 'submitted', payment_state: 'hold_failed', hold_intent: null });
  const body = await (await view(s.deps)(post({ orderToken: TOKEN }))).json();
  assertEquals([body.paymentState, body.confirmable], ['hold_failed', false]);
  assert(!JSON.stringify(body).includes('pi_'));
});

Deno.test('order-view (R20): a second-chance hold is confirmable only while its window is open', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db, { stage: 'brief', payment_state: 'hold_failed', hold_intent: 'pi_re', second_chance_used: true, second_chance_until: '2026-12-07T10:00:00.000Z' });
  const confirmable = async () => (await (await view(s.deps)(post({ orderToken: TOKEN }))).json()).confirmable;
  assertEquals(await confirmable(), true, 'window still open (the order-kit clock is 2026-12-06T10:00Z)');
  o.second_chance_until = '2026-12-06T09:59:59.000Z';
  assertEquals(await confirmable(), false, 'window passed: hold-confirm would answer 409');
  o.second_chance_used = false; // an ordinary failed hold has no window to pass
  assertEquals(await confirmable(), true);
  o.second_chance_used = true;
  o.second_chance_until = null;
  assertEquals(await confirmable(), false, 'used with no window recorded: not confirmable either');
});

Deno.test('order-view returns the client\'s links and a photo count, never the photo paths', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db, {
    answers: { purpose: 'x', ref_links: [{ url: 'https://dribbble.com/shots/1', note: 'this look' }, { url: 'https://x.co/', note: '' }] },
    uploads: [{ path: 'orders/a/0.jpg' }, { path: 'orders/a/1.jpg' }, { nope: 1 }],
  });
  const body = await (await view(s.deps)(post({ orderToken: TOKEN }))).json();
  assertEquals(body.refLinks, [{ url: 'https://dribbble.com/shots/1', note: 'this look' }, { url: 'https://x.co/', note: '' }]);
  assertEquals(body.photos, 2);
  assert(!JSON.stringify(body).includes('orders/a/'), 'no storage paths');
  assert(o.id);
});

Deno.test('order-view drops links that are not https, malformed, or past the 10th', async () => {
  const s = setupOrder();
  const many = Array.from({ length: 12 }, (_, i) => ({ url: `https://site${i}.com/`, note: '' }));
  await seedOrder(s.db, {
    answers: { ref_links: [{ url: 'javascript:alert(1)', note: '' }, { url: 'http://x.com/', note: '' }, { url: 7 }, 'junk',
      { url: 'https://ok.com/', note: 5 }, ...many] },
  });
  const body = await (await view(s.deps)(post({ orderToken: TOKEN }))).json();
  assertEquals(body.refLinks.length, 10);
  assertEquals(body.refLinks[0], { url: 'https://ok.com/', note: '' });
  assert(body.refLinks.every((l: { url: string }) => l.url.startsWith('https://')));
});

Deno.test('order-view (§13): secondChanceUntil only while the chance is open; closedBriefOnly after a brief-only close', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db, { payment_state: 'hold_expired', second_chance_until: '2026-12-09T10:00:00.000Z' });
  const look = async () => await (await view(s.deps)(post({ orderToken: TOKEN }))).json();
  assertEquals((await look()).secondChanceUntil, '2026-12-09T10:00:00.000Z');
  o.second_chance_used = true;
  assertEquals((await look()).secondChanceUntil, null, 'used');
  Object.assign(o, { second_chance_used: false, second_chance_until: '2026-12-06T09:00:00.000Z' });
  assertEquals((await look()).secondChanceUntil, null, 'passed');
  Object.assign(o, { second_chance_until: '2026-12-09T10:00:00.000Z', stage: 'submitted' });
  assertEquals((await look()).secondChanceUntil, null, 'not at stage brief');

  Object.assign(o, { stage: 'declined' });
  assertEquals((await look()).closedBriefOnly, false, 'a plain decline');
  s.db.orderEvents.push({ order_id: o.id, kind: 'brief_only', detail: {}, at: '2026-12-09T11:00:00.000Z' });
  assertEquals((await look()).closedBriefOnly, true);
});

// Plan 3a-2: the order page past Approved.
const viewOf = async (s: ReturnType<typeof setupOrder>) => await (await view(s.deps)(post({ orderToken: TOKEN }))).json();
const DELIVERED = {
  stage: 'delivered', payment_state: 'captured', app_slug: 'nw-abcdefghij', app_url: 'https://nw-abcdefghij.pages.dev',
  delivered_at: '2026-12-04T10:00:00.000Z', plan_ends_at: '2026-12-18T10:00:00.000Z', rounds_max: 14,
};

Deno.test('order-view: delivered shows the app, rounds left of the plan, the end date and each round (number, status, due only)', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db, { ...DELIVERED, paused_at: '2026-12-06T09:00:00.000Z' });
  s.db.rounds.push(
    { id: 1, order_id: o.id, number: 1, status: 'delivered', sent_at: '2026-12-05T09:00:00.000Z', due_at: '2026-12-06T09:00:00.000Z', delivered_at: 'x', counted: true, raw_words: 'secret words' },
    { id: 2, order_id: o.id, number: 2, status: 'queued', sent_at: '2026-12-06T09:00:00.000Z', due_at: '2026-12-07T09:00:00.000Z', delivered_at: null, counted: true, raw_words: null },
  );
  const b = await viewOf(s);
  assertEquals([b.appUrl, b.roundsLeft, b.roundsMax, b.perDay, b.planEndsAt, b.paused, b.closing, b.hostedUntil, b.downloadUrl],
    ['https://nw-abcdefghij.pages.dev', 12, 14, false, '2026-12-18T10:00:00.000Z', true, false, null, null]);
  assertEquals(b.rounds, [{ number: 1, status: 'delivered', dueAt: '2026-12-06T09:00:00.000Z' }, { number: 2, status: 'queued', dueAt: '2026-12-07T09:00:00.000Z' }]);
  assert(!JSON.stringify(b).includes('secret words'));
  o.closing_at = '2026-12-06T09:30:00.000Z';
  assertEquals((await viewOf(s)).closing, true);
});

Deno.test('order-view: the 30-day plan counts rounds per day', async () => {
  const s = setupOrder();
  await seedOrder(s.db, { ...DELIVERED, plan: 'thirty_days', rounds_max: null, rounds_per_day: 3 });
  const b = await viewOf(s);
  assertEquals([b.roundsLeft, b.roundsMax, b.perDay], [3, 3, true]);
});

Deno.test('order-view: complete has a 10-minute download link until hosting ends; none after, none before complete', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db, {
    ...DELIVERED, closing_at: '2026-12-05T00:00:00.000Z', handover_ready_at: '2026-12-05T01:00:00.000Z', handover_zip_path: 'nw-abcdefghij/handover-b5.zip',
  });
  let b = await viewOf(s);
  assertEquals([b.downloadUrl, b.closing, b.roundsLeft], [null, true, 14]);
  Object.assign(o, { stage: 'complete', handover_sent_at: '2026-12-05T02:00:00.000Z', hosted_until: '2027-01-04T02:00:00.000Z' });
  b = await viewOf(s);
  assertEquals([b.downloadUrl, b.hostedUntil, b.appUrl, b.roundsLeft], [
    'https://signed.test/handovers/nw-abcdefghij/handover-b5.zip?expiresIn=600', '2027-01-04T02:00:00.000Z', 'https://nw-abcdefghij.pages.dev', null,
  ]);
  o.hosted_until = '2026-12-06T10:00:00.000Z'; // the clock (T0) has reached it
  assertEquals((await viewOf(s)).downloadUrl, null);
});

Deno.test('order-view: a failing signed download link hides only the button', async () => {
  const s = setupOrder();
  await seedOrder(s.db, { ...DELIVERED, stage: 'complete', handover_zip_path: 'z.zip', hosted_until: '2027-01-04T00:00:00.000Z' });
  s.db.createHandoverUrl = () => Promise.reject(new Error('db_error'));
  const logs = await captureLogs(async () => {
    const res = await view(s.deps)(post({ orderToken: TOKEN }));
    assertEquals([res.status, (await res.json()).downloadUrl], [200, null]);
  });
  assertEquals(logs, 'handover_url_failed');
});

Deno.test('order-view: before delivery, no app address, rounds or download even if columns are set', async () => {
  const s = setupOrder();
  await seedOrder(s.db, { stage: 'testing', payment_state: 'captured', app_url: 'https://nw-abcdefghij.pages.dev' });
  const b = await viewOf(s);
  assertEquals([b.appUrl, b.rounds, b.roundsLeft, b.downloadUrl], [null, [], null, null]);
});

Deno.test('order-view: a failing rounds count or list hides those parts only, with a reason code', async () => {
  const s = setupOrder();
  await seedOrder(s.db, DELIVERED);
  s.db.roundsLeft = () => Promise.reject(new Error('db_error'));
  s.db.listRounds = () => Promise.reject(new Error('db_error'));
  const logs = await captureLogs(async () => {
    const res = await view(s.deps)(post({ orderToken: TOKEN }));
    const b = await res.json();
    assertEquals([res.status, b.roundsLeft, b.roundsMax, b.perDay, b.rounds, b.appUrl], [200, null, null, null, [], 'https://nw-abcdefghij.pages.dev']);
  });
  assertEquals(logs, 'rounds_left_failed\nrounds_list_failed');
});

Deno.test('order-view (3a-3): sketchUrl only after a send that came after the first ok sketch', async () => {
  const URL = 'https://sketch.nw-abcdefghij.pages.dev';
  const get = async (s: ReturnType<typeof setupOrder>) => (await (await view(s.deps)(post({ orderToken: TOKEN }))).json()).sketchUrl;
  const send = (s: ReturnType<typeof setupOrder>, id: string, v: number) =>
    s.db.sendBrief({ orderId: id, expectedVersion: v, markdown: '# One', pdfPath: `${id}/v${v + 1}-x.pdf`, force: false });
  const ok = (s: ReturnType<typeof setupOrder>, id: string) => s.db.orderEvents.push({ order_id: id, kind: 'sketch_ok', detail: {} });

  // sketch ok, then brief sent -> link
  let s = setupOrder();
  let o = await seedOrder(s.db, { stage: 'submitted', add_preview: true, brief_version: 0, sketch_url: URL });
  ok(s, o.id);
  assertEquals(await get(s), null, 'made, but the owner has not sent the brief');
  await send(s, o.id, 0);
  assertEquals(await get(s), URL);
  o.sketch_url = null; // no ok sketch
  assertEquals(await get(s), null);

  // brief sent, then sketch ok (made at stage brief) -> no link
  s = setupOrder();
  o = await seedOrder(s.db, { stage: 'submitted', add_preview: true, brief_version: 0 });
  await send(s, o.id, 0);
  o.sketch_url = URL;
  ok(s, o.id);
  assertEquals(await get(s), null, 'the send did not carry this sketch');
  await send(s, o.id, 1); // Send brief again (an update) carries it
  assertEquals(await get(s), URL);

  // sketch ok, sent, remade -> link (known limit: one fixed address)
  s = setupOrder();
  o = await seedOrder(s.db, { stage: 'submitted', add_preview: true, brief_version: 0, sketch_url: URL });
  ok(s, o.id);
  await send(s, o.id, 0);
  ok(s, o.id);
  assertEquals(await get(s), URL);
});

Deno.test('order-view (3a-3): no sketchUrl once the order is declined, closed or being cancelled', async () => {
  const URL = 'https://sketch.nw-abcdefghij.pages.dev';
  const get = async (s: ReturnType<typeof setupOrder>) => (await (await view(s.deps)(post({ orderToken: TOKEN }))).json()).sketchUrl;
  const s = setupOrder();
  const o = await seedOrder(s.db, { stage: 'submitted', add_preview: true, brief_version: 0, sketch_url: URL });
  s.db.orderEvents.push({ order_id: o.id, kind: 'sketch_ok', detail: {} });
  await s.db.sendBrief({ orderId: o.id, expectedVersion: 0, markdown: '# One', pdfPath: `${o.id}/v1-x.pdf`, force: false });
  assertEquals(await get(s), URL);
  o.stage = 'declined'; // declined by the client, or closed by the owner
  assertEquals(await get(s), null);
  o.stage = 'brief';
  for (const p of ['refunding', 'refunded'] as const) {
    o.payment_state = p as never; // cancel and refund
    assertEquals(await get(s), null, p);
  }
});

Deno.test('order-view (3a-3): previewCents is the amount charged for the preview, from order_created; previewRefund follows', async () => {
  const get = async (s: ReturnType<typeof setupOrder>) => {
    const b = await (await view(s.deps)(post({ orderToken: TOKEN }))).json();
    return { previewCents: b.previewCents, previewRefund: b.previewRefund };
  };
  let s = setupOrder();
  let o = await seedOrder(s.db, { stage: 'submitted', add_preview: false });
  s.db.orderEvents.push({ order_id: o.id, kind: 'order_created', detail: { preview_cents: 0 } });
  assertEquals(await get(s), { previewCents: null, previewRefund: null }, 'no add-on');

  s = setupOrder();
  o = await seedOrder(s.db, { stage: 'submitted', add_preview: true });
  s.db.orderEvents.push({ order_id: o.id, kind: 'order_created', detail: { preview_cents: 2000 } });
  assertEquals(await get(s), { previewCents: 2000, previewRefund: null });
  o.preview_refund = 'owed';
  assertEquals((await get(s)).previewRefund, 'owed');
  o.preview_refund = 'refunded';
  assertEquals(await get(s), { previewCents: 2000, previewRefund: 'refunded' });

  s = setupOrder();
  await seedOrder(s.db, { stage: 'submitted', add_preview: true }); // no event: the line is hidden, never guessed
  assertEquals((await get(s)).previewCents, null);
});

// Plan 4a Task 7: the brief's quoted option
const q6 = {
  ...priceQuote({ claudeCents: 1500, hostingCents: 0, hours: 6, baseCents: 7500, baseHours: 3, rateCents: 2500, marginPct: 5, creditCents: 2400 }),
  kind: 'recommended' as const, items: ['**Streaks** and a weekly chart'],
};

Deno.test('order-view: path2 carries the frozen quote for the page (kind, items, lines, diy, eta); null when none or cancelled', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db, { plan: 'basic' });
  const p2 = async () => (await (await view(s.deps)(post({ orderToken: TOKEN }))).json()).path2;
  assertEquals(await p2(), null);
  await s.db.offerPath2(o.id, 1, q6, '2026-12-19');
  assertEquals(await p2(), {
    kind: 'recommended', state: 'offered', totalCents: 14900, halfCents: 7500, items: ['**Streaks** and a weekly chart'],
    lines: quoteLines(q6), diy: diyLines(6), eta: '2026-12-19', payUrl: null, halfway: null, appUrl: null, stoppedFrom: null,
  });
  assertEquals((await p2()).lines.slice(0, 3), ['Build, first 3 hours: $75.00', 'Extra hours, 3 at $25: $75.00', 'AI use: $15.00']);
  assertEquals(s.calls, [], 'no Stripe call without a session');
  await s.db.cancelPath2Offer(o.id);
  assertEquals(await p2(), null);
});

Deno.test('order-view: a quote frozen before the base price shows its old wording and the totals it was offered at', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db, { plan: 'basic', stage: 'full_build', payment_state: 'released' });
  await s.db.offerPath2(o.id, 1, {
    claudeCents: 1500, hostingCents: 0, hours: 6, rateCents: 4000, marginPct: 15, creditCents: 2400, laborCents: 24000,
    subtotalCents: 25500, marginCents: 3825, totalCents: 26900, halfCents: 13500, pastLine: false, kind: 'full', items: [],
  }, '2026-12-19');
  s.db.path2Jobs[0]!.state = 'queued';
  const p2 = (await (await view(s.deps)(post({ orderToken: TOKEN }))).json()).path2;
  assertEquals([p2.totalCents, p2.halfCents], [26900, 13500]);
  assertEquals(p2.lines, [
    'Claude build work: $15.00', 'Review and setup, 6 hours: $240.00', 'Margin (15%): $38.25', 'Your $24 start, credited: −$24.00',
    "Total: $269.00 (half to start, half at the halfway check)",
  ]);
});

Deno.test('order-view: payUrl is the open first-half (or second-half) session, else null; a Stripe failure hides it only', async () => {
  let reply: (id: string) => { status: number; body: unknown } = (id) => ({ status: 200, body: { id, status: 'open', url: `https://checkout.stripe.com/c/pay/${id}` } });
  const s = setupOrder({ sessionGet: (id) => reply(id) });
  const o = await seedOrder(s.db, { plan: 'basic', stage: 'full_build', payment_state: 'released' });
  await s.db.offerPath2(o.id, 1, q6, '2026-12-19');
  const p2 = async () => (await (await view(s.deps)(post({ orderToken: TOKEN }))).json()).path2;
  s.db.path2Jobs[0]!.state = 'queued';
  assertEquals((await p2()).payUrl, null);
  s.db.path2Jobs[0]!.state = 'awaiting_first';
  assertEquals((await p2()).payUrl, null, 'no session yet');
  s.db.path2Jobs[0]!.first_session = 'cs_a';
  assertEquals(await p2(), { ...(await p2()), state: 'awaiting_first', payUrl: 'https://checkout.stripe.com/c/pay/cs_a' });
  reply = (id) => ({ status: 200, body: { id, status: 'expired', url: null } });
  assertEquals((await p2()).payUrl, null);
  reply = () => ({ status: 500, body: { error: { type: 'api_error' } } });
  const res = await view(s.deps)(post({ orderToken: TOKEN }));
  assertEquals(res.status, 200);
  assertEquals((await res.json()).path2.payUrl, null);
  reply = (id) => ({ status: 200, body: { id, status: 'open', url: `https://checkout.stripe.com/c/pay/${id}` } });
  Object.assign(s.db.path2Jobs[0]!, { state: 'awaiting_second', second_session: 'cs_b' });
  assertEquals((await p2()).payUrl, 'https://checkout.stripe.com/c/pay/cs_b');
});

Deno.test('order-view: the halfway check (preview, built, left) from awaiting_second on; appUrl once complete; never before', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db, { plan: 'basic', stage: 'full_build', payment_state: 'released' });
  await s.db.offerPath2(o.id, 1, q6, '2026-12-19');
  const p2 = async () => (await (await view(s.deps)(post({ orderToken: TOKEN }))).json()).path2;
  const check = { previewUrl: 'https://preview.example.com/b1', done: ['Home', 'Log a plant'], left: ['Reminders'] };
  Object.assign(s.db.path2Jobs[0]!, {
    state: 'in_progress', halfway_preview: check.previewUrl, halfway_done: check.done, halfway_left: check.left,
    halfway_at: '2026-12-10T10:00:00.000Z', app_url: 'https://app.example.com/b1',
  });
  assertEquals([(await p2()).halfway, (await p2()).appUrl], [null, null], 'in_progress: not yet');
  for (const state of ['awaiting_second', 'finishing', 'stopped']) {
    s.db.path2Jobs[0]!.state = state;
    const v = await p2();
    assertEquals([v.state, v.halfway, v.appUrl], [state, check, null], state);
  }
  s.db.path2Jobs[0]!.state = 'complete';
  o.stage = 'complete';
  const done = await p2();
  assertEquals([done.halfway, done.appUrl], [check, 'https://app.example.com/b1']);
  // a job from before the halfway check (no check stored): null, the page copes
  Object.assign(s.db.path2Jobs[0]!, { state: 'awaiting_second', halfway_preview: null });
  assertEquals((await p2()).halfway, null);
});

Deno.test('order-view: stoppedFrom says where the client stopped (so the page counts what was paid), null otherwise', async () => {
  const s = setupOrder();
  const o = await seedOrder(s.db, { plan: 'basic', stage: 'full_build', payment_state: 'released' });
  await s.db.offerPath2(o.id, 1, q6, '2026-12-19');
  const p2 = async () => (await (await view(s.deps)(post({ orderToken: TOKEN }))).json()).path2;
  s.db.path2Jobs[0]!.state = 'finishing';
  assertEquals((await p2()).stoppedFrom, null);
  assertEquals(await s.db.path2Stop(o.id, 'finishing'), 'stopped');
  const v = await p2();
  assertEquals([v.state, v.stoppedFrom, v.halfway], ['stopped', 'finishing', null]);
});

// ---------- Brief mockups (M7): the brief's pictures ----------

const DECK = { headline: 'Never forget a plant', pitch: 'p', why: 'w', success: ['s'], goals: ['g'], notNow: ['n'], failure: ['f'],
  steps: [{ title: 'a', text: 'b' }], screens: ['Today', 'Plants', 'Reminders'] };

/** An order whose brief version 1 was sent from a ready draft with a deck, designed or plain, with these shots. */
async function sentFromDraft(s: ReturnType<typeof setupOrder>, designed: boolean, shots: string[] | null, deck: object = DECK) {
  const o = await seedOrder(s.db);
  const { draftId } = await s.db.queueBriefDraft(o.id, null);
  await s.db.claimBriefDraft(draftId!);
  await s.db.finishBriefDraft(draftId!, { brief: '# Plant pal\n\nHi.', buildPlan: 'Plan', fit: 'fits', fitNote: '', title: 'Plant pal', model: 'm',
    estimateHours: 5, suggestions: [], deck: deck as typeof DECK });
  const r = await s.db.sendBrief({ orderId: o.id, expectedVersion: 0, markdown: '# Plant pal\n\nHi.', pdfPath: `${o.id}/v1-x.pdf`, force: false,
    draftId: draftId!, designed, mockupShots: shots });
  assertEquals(r.outcome, 'sent');
  return o;
}

Deno.test("order-view (M7): a designed brief's shots are signed, in order, with the deck's screen names as alt text and its headline", async () => {
  const s = setupOrder();
  await sentFromDraft(s, true, ['x/shot-1.png', 'x/shot-2.png', 'x/shot-3.png']);
  const b = (await (await view(s.deps)(post({ orderToken: TOKEN }))).json()).brief;
  assertEquals(b.headline, 'Never forget a plant');
  assertEquals(b.mockups, [
    { url: 'https://signed.test/brief-mockups/x/shot-1.png?expiresIn=600', alt: 'Today' },
    { url: 'https://signed.test/brief-mockups/x/shot-2.png?expiresIn=600', alt: 'Plants' },
    { url: 'https://signed.test/brief-mockups/x/shot-3.png?expiresIn=600', alt: 'Reminders' },
  ]);
});

Deno.test('order-view (M7): a plain brief has no pictures', async () => {
  const s = setupOrder();
  await sentFromDraft(s, false, null);
  const b = (await (await view(s.deps)(post({ orderToken: TOKEN }))).json()).brief;
  assertEquals([b.mockups, b.headline], [[], null]);
});

Deno.test('order-view (M7): a shot that cannot be signed is dropped; the page still loads', async () => {
  const s = setupOrder();
  await sentFromDraft(s, true, ['x/shot-1.png', 'x/shot-2.png']);
  s.db.signMockupUrl = (p) => p.endsWith('shot-1.png') ? Promise.reject(new Error('storage_error')) : Promise.resolve(`https://signed.test/${p}`);
  let res!: Response;
  await captureLogs(async () => void (res = await view(s.deps)(post({ orderToken: TOKEN }))));
  assertEquals(res.status, 200);
  assertEquals((await res.json()).brief.mockups, [{ url: 'https://signed.test/x/shot-2.png', alt: 'Plants' }]);
});

Deno.test("order-view: the bigger version's 2 shots come apart as fullMockups, named from deck.full; the brief's own stay in mockups", async () => {
  const s = setupOrder();
  const deck = { ...DECK, full: { kind: 'full', screens: ['Sign in', 'Shared list'], adds: ['a', 'b'] } };
  await sentFromDraft(s, true, ['x/shot-1.png', 'x/shot-2.png', 'x/full-1.png', 'x/full-2.png'], deck);
  const b = (await (await view(s.deps)(post({ orderToken: TOKEN }))).json()).brief;
  assertEquals(b.mockups.map((m: { alt: string }) => m.alt), ['Today', 'Plants']);
  assertEquals(b.fullMockups, [
    { url: 'https://signed.test/brief-mockups/x/full-1.png?expiresIn=600', alt: 'Sign in' },
    { url: 'https://signed.test/brief-mockups/x/full-2.png?expiresIn=600', alt: 'Shared list' },
  ]);
});

Deno.test('order-view: one bigger-version shot that cannot be signed drops both (both or none)', async () => {
  const s = setupOrder();
  await sentFromDraft(s, true, ['x/shot-1.png', 'x/shot-2.png', 'x/full-1.png', 'x/full-2.png']);
  s.db.signMockupUrl = (p) => p.endsWith('full-2.png') ? Promise.reject(new Error('storage_error')) : Promise.resolve(`https://signed.test/${p}`);
  let res!: Response;
  await captureLogs(async () => void (res = await view(s.deps)(post({ orderToken: TOKEN }))));
  const b = (await res.json()).brief;
  assertEquals([b.mockups.length, b.fullMockups], [2, []]);
});
