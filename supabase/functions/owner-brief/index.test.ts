import { assert, assertEquals } from 'jsr:@std/assert@1';
import { PDFDocument } from 'npm:pdf-lib@1.17.1';
import { createFakeDb, type OrderRow } from '../_shared/db.ts';
import { captureLogs, seedOrder, T0 } from '../_shared/orderTestKit.ts';
import { orderToken } from '../_shared/orderToken.ts';
import { orderLink } from '../_shared/orders.ts';
import { priceQuote } from '../_shared/quote.ts';
import { makeHandler } from './index.ts';

const OWNER = 'aaaaaaaa-2222-3333-4444-555555555555';
const SECRET = 'x'.repeat(32);
const ENV: Record<string, string> = {
  SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_ANON_KEY: 'anon', OWNER_USER_ID: OWNER, ORDER_TOKEN_SECRET: SECRET,
  RESEND_API_KEY: 're_1', EMAIL_FROM: 'NinthWindow <team@ninthwindow.app>',
  TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+18885550100',
};

type Call = { url: string; init?: RequestInit };
function setup(opts: { user?: string | null; resend?: () => Response } = {}) {
  const db = createFakeDb(() => T0);
  db.ownerSettings.smsEnabled = true;
  const calls: Call[] = [];
  const f = ((url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    if (url.endsWith('/auth/v1/user')) {
      return Promise.resolve(opts.user === null ? new Response('{}', { status: 401 }) : Response.json({ id: opts.user ?? OWNER }));
    }
    if (url === 'https://api.resend.com/emails') return Promise.resolve(opts.resend?.() ?? Response.json({ id: 'em_1' }));
    if (url.startsWith('https://api.twilio.com/')) return Promise.resolve(Response.json({ sid: 'SM1' }, { status: 201 }));
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch;
  const deps = { db, fetch: f, now: () => T0, env: (k: string) => ENV[k] };
  return { db, calls, handler: makeHandler(deps) };
}
const seed = (db: ReturnType<typeof createFakeDb>, over: Partial<OrderRow> = {}) => seedOrder(db, {
  stage: 'submitted', brief_version: 0, brief_changes: 0, phone: '+15551234567', sms_consent_at: '2026-12-06T10:00:00Z',
  sms_opted_out_at: null, ...over,
});
const req = (body: unknown, auth = 'Bearer owner-jwt') => new Request('https://x/owner-brief', {
  method: 'POST', headers: { origin: 'https://ninthwindow.app', authorization: auth }, body: JSON.stringify(body),
});
const emails = (calls: Call[]) => calls.filter((c) => c.url === 'https://api.resend.com/emails').map((c) => JSON.parse(String(c.init!.body)));
const texts = (calls: Call[]) => calls.filter((c) => c.url.startsWith('https://api.twilio.com/'))
  .map((c) => new URLSearchParams(String(c.init!.body)).get('Body'));
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

Deno.test('owner-brief: 401 without a session, 403 for another account; nothing written', async () => {
  const s = setup({ user: null });
  const o = await seed(s.db);
  assertEquals((await s.handler(req({ orderId: o.id, expectedVersion: 0, markdown: '# Hi' }))).status, 401);
  const t = setup({ user: 'someone-else' });
  const p = await seed(t.db);
  assertEquals((await t.handler(req({ orderId: p.id, expectedVersion: 0, markdown: '# Hi' }))).status, 403);
  assertEquals(s.db.briefObjects.size + t.db.briefObjects.size, 0);
  assertEquals(s.db.briefs.length + t.db.briefs.length, 0);
});

Deno.test('owner-brief: first brief from Markdown: PDF upload at v1, brief_ready with the PDF, text, alerts dismissed', async () => {
  const s = setup();
  const o = await seed(s.db);
  await s.db.addOwnerAlert({ orderId: o.id, kind: 'new_order', dedupeKey: 'n1', priority: 0, title: 't' });
  await s.db.addOwnerAlert({ orderId: o.id, kind: 'hold_ending', dedupeKey: 'h1', priority: 1, title: 't' });
  const res = await s.handler(req({ orderId: o.id, expectedVersion: 0, markdown: '# Plant tracker\n\nIt’s calm 🌱.' }));
  assertEquals(res.status, 200);
  assertEquals(res.headers.get('access-control-allow-origin'), 'https://ninthwindow.app');
  assertEquals(await res.json(), { outcome: 'sent', version: 1, changes: 0, emailed: true, texted: true });

  const path = o.brief_path!;
  assert(new RegExp(`^${o.id}/v1-[0-9a-f-]{36}\\.pdf$`).test(path), path);
  assertEquals([...s.db.briefObjects.keys()], [path]);
  const pdf = s.db.briefObjects.get(path)!;
  assertEquals(new TextDecoder().decode(pdf.slice(0, 5)), '%PDF-');
  assertEquals((await PDFDocument.load(pdf)).getPageCount(), 1);
  assertEquals(o.stage, 'brief');
  assertEquals((await s.db.listBriefs(o.id)).map((b) => [b.version, b.markdown, b.pdf_path, b.counted]),
    [[1, '# Plant tracker\n\nIt’s calm 🌱.', path, false]], 'the original text is kept intact for the client page');

  const link = orderLink(await orderToken(SECRET, 'cs_1'));
  const [mail] = emails(s.calls);
  assertEquals(mail.to, 'ann@example.com');
  assertEquals(mail.subject, 'Your NinthWindow brief is ready');
  assert(String(mail.text).includes('3 of 3 brief changes left · Approve by Thu 10 Dec, 5:00 am ET'));
  assert(String(mail.text).includes(link));
  assertEquals(mail.attachments.length, 1);
  assertEquals(mail.attachments[0].filename, 'NinthWindow-brief-1001.pdf');
  assertEquals(fromB64(mail.attachments[0].content), pdf);
  assertEquals(texts(s.calls), [`NinthWindow: your brief is ready. Read and approve it here: ${link}`]);
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, !!a.dismissed_at]), [['new_order', true], ['hold_ending', false]]);
});

Deno.test('owner-brief: the same call twice (Review Focus 2): one version, one email, the second 409 stale', async () => {
  const s = setup();
  const o = await seed(s.db);
  const body = { orderId: o.id, expectedVersion: 0, markdown: '# Brief' };
  let uploads = 0;
  const upload = s.db.uploadBriefPdf;
  s.db.uploadBriefPdf = (p, pdf) => (uploads++, upload(p, pdf));
  const [a, b] = await Promise.all([s.handler(req(body)), s.handler(req(body))]);
  assertEquals(uploads, 2, 'both taps got past the early check: send_brief is what refused the second');
  const answers = [await a.json(), await b.json()];
  assertEquals([a.status, b.status].sort(), [200, 409]);
  assert(answers.some((x) => x.error === 'stale' && x.version === 1));
  assertEquals(emails(s.calls).length, 1);
  assertEquals(texts(s.calls).length, 1);
  assertEquals(o.brief_version, 1);
  assertEquals(s.db.briefs.length, 1);
  assertEquals([...s.db.briefObjects.keys()], [o.brief_path], "the loser's object is deleted");
  // and later, a repeat of the already-sent version is refused before anything is uploaded
  s.db.briefObjects.clear();
  const late = await s.handler(req(body));
  assertEquals(late.status, 409);
  assertEquals(await late.json(), { error: 'stale', version: 1 });
  assertEquals(s.db.briefObjects.size, 0, 'a stale call never overwrites the current PDF');
  assertEquals(emails(s.calls).length, 1);
});

Deno.test('owner-brief: two devices send different briefs at once: the client gets the winner everywhere', async () => {
  const s = setup();
  const o = await seed(s.db, { stage: 'brief', brief_version: 1, brief_path: 'old.pdf' });
  const [a, b] = await Promise.all([
    s.handler(req({ orderId: o.id, expectedVersion: 1, markdown: '# Alpha brief' })),
    s.handler(req({ orderId: o.id, expectedVersion: 1, markdown: '# Beta brief' })),
  ]);
  assertEquals([a.status, b.status].sort(), [200, 409]);
  const winner = a.status === 200 ? '# Alpha brief' : '# Beta brief';
  assertEquals(s.db.briefs.map((r) => r.markdown), [winner]);
  assertEquals([...s.db.briefObjects.keys()], [o.brief_path], "only the winner's object is left");
  const stored = s.db.briefObjects.get(o.brief_path!)!;
  const mails = emails(s.calls);
  assertEquals(mails.length, 1);
  assertEquals(fromB64(mails[0].attachments[0].content), stored, 'the download is the PDF that was emailed');
});

Deno.test('owner-brief: an uploaded PDF is stored and attached as it is; updates count to 3, then final, limit, force', async () => {
  const s = setup();
  const o = await seed(s.db);
  const doc = await PDFDocument.create();
  doc.addPage();
  const mine = await doc.save();
  const sent = await (await s.handler(req({ orderId: o.id, expectedVersion: 0, pdfBase64: b64(mine) }))).json();
  assertEquals(sent.outcome, 'sent');
  assertEquals(s.db.briefObjects.get(o.brief_path!), mine);
  assertEquals(fromB64(emails(s.calls)[0].attachments[0].content), mine);
  assertEquals(s.db.briefs[0]!.markdown, null);

  for (const [v, left] of [[1, '2'], [2, '1']] as const) {
    const r = await (await s.handler(req({ orderId: o.id, expectedVersion: v, markdown: `# v${v + 1}` }))).json();
    assertEquals([r.outcome, r.version, r.changes], ['updated', v + 1, v]);
    const m = emails(s.calls).at(-1);
    assertEquals(m.subject, 'Your NinthWindow brief was updated');
    assert(String(m.text).includes(`${left} of 3 brief changes left`));
  }
  const third = await (await s.handler(req({ orderId: o.id, expectedVersion: 3, markdown: '# v4' }))).json();
  assertEquals([third.outcome, third.changes], ['updated', 3]);
  const fin = emails(s.calls).at(-1);
  assert(String(fin.text).includes('This is your final brief. Approve it, and small tweaks can still happen in your build rounds.'));
  assert(!String(fin.text).includes('brief changes left'));
  assertEquals(texts(s.calls).at(-1)?.startsWith('NinthWindow: your brief was updated.'), true);

  const lim = await s.handler(req({ orderId: o.id, expectedVersion: 4, markdown: '# v5' }));
  assertEquals(lim.status, 409);
  assertEquals(await lim.json(), { error: 'limit' });
  const n = emails(s.calls).length;
  const forced = await (await s.handler(req({ orderId: o.id, expectedVersion: 4, markdown: '# v5', force: true }))).json();
  assertEquals([forced.outcome, forced.version, forced.changes], ['updated', 5, 3]);
  assertEquals(emails(s.calls).length, n + 1);
  assert(String(emails(s.calls).at(-1).text).includes('This is your final brief.'));
  assertEquals(s.db.briefObjects.size, 5);
});

Deno.test('owner-brief: the Resend call has a 10 s timeout, so a hung Resend cannot hold the send', async () => {
  const s = setup();
  const o = await seed(s.db);
  assertEquals((await s.handler(req({ orderId: o.id, expectedVersion: 0, markdown: '# Hi' }))).status, 200);
  const call = s.calls.find((c) => c.url === 'https://api.resend.com/emails')!;
  assert(call.init?.signal instanceof AbortSignal, 'the email fetch carries an abort signal');
  assertEquals(call.init.signal.aborted, false);
});

Deno.test('owner-brief: a timed-out Resend is emailed:false with a 200; the brief is still sent', async () => {
  const s = setup({ resend: () => { throw new DOMException('timed out', 'TimeoutError'); } });
  const o = await seed(s.db);
  const logs = await captureLogs(async () => {
    const res = await s.handler(req({ orderId: o.id, expectedVersion: 0, markdown: '# Hi' }));
    assertEquals(res.status, 200);
    assertEquals((await res.json()).emailed, false);
  });
  assert(logs.includes('owner_brief_email_failed'));
  assertEquals(o.stage, 'brief');
});

Deno.test('owner-brief: a Resend failure is emailed:false with a 200; the brief is still sent', async () => {
  const s = setup({ resend: () => new Response('{}', { status: 500 }) });
  const o = await seed(s.db);
  let res!: Response;
  const logs = await captureLogs(async () => void (res = await s.handler(req({ orderId: o.id, expectedVersion: 0, markdown: '# Hi' }))));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { outcome: 'sent', version: 1, changes: 0, emailed: false, texted: true });
  assert(!logs.includes('ann@example.com') && !logs.includes('5551234567'), 'no email or phone in the logs');
});

Deno.test('owner-brief: no text without consent; an expired hold adds the confirm-your-card line', async () => {
  const s = setup();
  const o = await seed(s.db, { sms_consent_at: null, payment_state: 'hold_expired' });
  const r = await (await s.handler(req({ orderId: o.id, expectedVersion: 0, markdown: '# Hi' }))).json();
  assertEquals([r.emailed, r.texted], [true, false]);
  assertEquals(texts(s.calls).length, 0);
  const text = String(emails(s.calls)[0].text);
  assert(text.includes('Your card hold ran out. Confirm your card on your order page to keep your order.'));
  assert(text.includes('3 of 3 brief changes left'));
  assert(!text.includes('Approve by'), 'no approve-by date while the hold is not active');
});

Deno.test('owner-brief (§13): the first brief on an expired hold opens the second chance; the email offers Confirm your card by its end', async () => {
  const s = setup();
  const o = await seed(s.db, { payment_state: 'hold_expired' });
  assertEquals((await s.handler(req({ orderId: o.id, expectedVersion: 0, markdown: '# Hi' }))).status, 200);
  assertEquals(o.second_chance_until, '2026-12-09T10:00:00.000Z', '3 days from the send');
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'hold_lapsed_notified').length, 1);
  const e = emails(s.calls)[0];
  assertEquals(e.subject, 'Your NinthWindow brief is ready');
  const link = orderLink(await orderToken(SECRET, 'cs_1'));
  assert(String(e.text).includes('Your card hold ran out. Confirm your card on your order page to keep your order.'));
  assert(String(e.text).includes('Do this by Wed 9 Dec, 5:00 am ET.'));
  assert(String(e.text).includes(`Confirm your card: ${link}`));

  // an update inside the window repeats the offer with the same date; the window is not moved
  assertEquals((await s.handler(req({ orderId: o.id, expectedVersion: 1, markdown: '# Hi again' }))).status, 200);
  assertEquals(o.second_chance_until, '2026-12-09T10:00:00.000Z');
  assert(String(emails(s.calls)[1].text).includes('Do this by Wed 9 Dec, 5:00 am ET.'));
});

Deno.test('owner-brief (R20): if the second chance cannot be opened after the first brief on an expired hold, the owner is alerted (kind and number only)', async () => {
  const s = setup();
  const o = await seed(s.db, { payment_state: 'hold_expired' });
  s.db.openSecondChance = () => Promise.reject(new Error('db_error'));
  const logs = await captureLogs(async () => {
    const res = await s.handler(req({ orderId: o.id, expectedVersion: 0, markdown: '# Hi' }));
    assertEquals(res.status, 200, 'the brief itself was sent');
  });
  assert(logs.includes('owner_brief_second_chance_failed'));
  assertEquals(o.second_chance_until ?? null, null);
  assertEquals(s.db.ownerAlerts.map((a) => [a.kind, a.dedupe_key, a.order_id, a.title]),
    [['stuck', `second_chance_open:${o.id}`, o.id, `Order stuck · #${o.number} · ${o.plan} · second chance not opened`]]);
  assert(!emails(s.calls)[0].text.includes('Confirm your card'), 'no offer without a window');
  // an update repeats nothing new: the same alert key, so no second alert
  assertEquals((await s.handler(req({ orderId: o.id, expectedVersion: 1, markdown: '# Again' }))).status, 200);
  assertEquals(s.db.ownerAlerts.length, 1);
});

Deno.test('owner-brief (R20): no alert when the second chance opens, or on a held order', async () => {
  const s = setup();
  const a = await seed(s.db, { payment_state: 'hold_expired' });
  assertEquals((await s.handler(req({ orderId: a.id, expectedVersion: 0, markdown: '# Hi' }))).status, 200);
  const b = await seed(s.db, { id: crypto.randomUUID(), number: 1002, token_hash: 'h2', stripe_session_id: 'cs_2' });
  assertEquals((await s.handler(req({ orderId: b.id, expectedVersion: 0, markdown: '# Hi' }))).status, 200);
  assertEquals(s.db.ownerAlerts.length, 0);
});

Deno.test('owner-brief (§13): an update after the chance was used or passed offers no card confirmation', async () => {
  const s = setup();
  const o = await seed(s.db, { stage: 'brief', brief_version: 1, payment_state: 'hold_expired', second_chance_used: true,
    second_chance_until: '2026-12-07T10:00:00.000Z' });
  s.db.briefs.push({ id: 1, order_id: o.id, version: 1, markdown: '# a', pdf_path: 'p', counted: false, created_at: T0.toISOString() });
  assertEquals((await s.handler(req({ orderId: o.id, expectedVersion: 1, markdown: '# b' }))).status, 200);
  const text = String(emails(s.calls)[0].text);
  assert(!text.includes('Confirm your card'), text);
  assert(text.includes('Read and approve your brief'));
});

Deno.test('owner-brief: the approve-by date is Eastern time with the hour, so a hold ending 00:00-05:00 UTC is not a day early or late', async () => {
  const s = setup();
  await seed(s.db, { hold_expires_at: '2026-12-11T05:00:00.000Z' });
  const o = s.db.orders[0];
  assertEquals((await s.handler(req({ orderId: o.id, expectedVersion: 0, markdown: '# Hi' }))).status, 200);
  assert(String(emails(s.calls)[0].text).includes('Approve by Fri 11 Dec, 12:00 am ET'));
});

Deno.test('owner-brief: a held hold whose end has passed gives no approve-by date either', async () => {
  const s = setup();
  const o = await seed(s.db, { hold_expires_at: '2026-12-06T09:00:00.000Z' });
  assertEquals((await s.handler(req({ orderId: o.id, expectedVersion: 0, markdown: '# Hi' }))).status, 200);
  assert(!String(emails(s.calls)[0].text).includes('Approve by'));
});

Deno.test('owner-brief: bad bodies are 400 and write nothing', async () => {
  const s = setup();
  const o = await seed(s.db);
  const notPdf = b64(new TextEncoder().encode('<html>not a pdf</html>'));
  for (const body of [
    {}, { orderId: o.id, expectedVersion: 0 },
    { orderId: o.id, expectedVersion: 0, markdown: '# a', pdfBase64: b64(new TextEncoder().encode('%PDF-1.7')) },
    { orderId: o.id, expectedVersion: 0, markdown: '' },
    { orderId: o.id, expectedVersion: 0, markdown: 'x'.repeat(60_001) },
    { orderId: o.id, expectedVersion: 0, pdfBase64: notPdf },
    { orderId: o.id, expectedVersion: 0, pdfBase64: '%%% not base64' },
    { orderId: o.id, expectedVersion: -1, markdown: '# a' },
    { orderId: o.id, expectedVersion: 1.5, markdown: '# a' },
    { orderId: 'not-a-uuid', expectedVersion: 0, markdown: '# a' },
    { orderId: o.id, expectedVersion: 0, markdown: '# a', force: 'yes' },
  ]) {
    const r = await s.handler(req(body));
    assertEquals(r.status, 400, JSON.stringify(body).slice(0, 80));
  }
  assertEquals(s.db.briefObjects.size, 0);
  assertEquals(s.db.briefs.length, 0);
  assertEquals(emails(s.calls).length, 0);
});

Deno.test('owner-brief: a PDF over 8 MB is 400', async () => {
  const s = setup();
  const o = await seed(s.db);
  const big = new Uint8Array(8 * 1024 * 1024 + 1);
  big.set(new TextEncoder().encode('%PDF-1.7'));
  let bin = '';
  for (let i = 0; i < big.length; i += 0x8000) bin += String.fromCharCode(...big.subarray(i, i + 0x8000));
  assertEquals((await s.handler(req({ orderId: o.id, expectedVersion: 0, pdfBase64: btoa(bin) }))).status, 400);
  assertEquals(s.db.briefObjects.size, 0);
});

Deno.test('owner-brief: unknown order 404; not paid and wrong stage are 409 with nothing sent', async () => {
  const s = setup();
  assertEquals((await s.handler(req({ orderId: crypto.randomUUID(), expectedVersion: 0, markdown: '# a' }))).status, 404);
  const unpaid = await seed(s.db, { payment_state: 'fee_paid' });
  const r1 = await s.handler(req({ orderId: unpaid.id, expectedVersion: 0, markdown: '# a' }));
  assertEquals([r1.status, await r1.json()], [409, { error: 'not_paid' }]);
  const done = await seed(s.db, { stage: 'approved', payment_state: 'captured' });
  const r2 = await s.handler(req({ orderId: done.id, expectedVersion: 0, markdown: '# a' }));
  assertEquals([r2.status, await r2.json()], [409, { error: 'wrong_stage' }]);
  assertEquals(emails(s.calls).length + texts(s.calls).length, 0);
  assertEquals(s.db.briefObjects.size, 0, 'refused before anything is uploaded');
});

// ---------- Plan 3a-3 Task 6: send with the draft and the build plan; the preview ----------

const DECK = {
  headline: 'Water your plants on time', pitch: 'A calm phone app that tells you which plant is thirsty today.',
  why: 'You forget to water and plants suffer.', success: ['You never miss a watering', 'Every plant looks healthy', 'Checking takes seconds'],
  goals: ['See what to water today', 'Mark a plant as watered'], notNow: ['Sharing with friends'],
  failure: ['You still forget', 'The list is confusing'], steps: [{ title: 'Add plants', text: 'Add each plant once.' },
    { title: 'See today', text: 'The home screen shows what is thirsty.' }, { title: 'Water', text: 'Tap a plant when you water it.' }],
  screens: ['Today', 'Plants'],
};
const DRAFT = {
  brief: '# Plant pal', buildPlan: '## Screens', fit: 'fits' as 'fits' | 'trimmed', fitNote: '', title: 'Plant pal', model: 'claude-opus-5-5',
  estimateHours: 8, suggestions: ['**Streaks**: a flame for each day you water', '**Photos**: see each plant grow'],
  deck: DECK,
};
async function readyDraft(db: ReturnType<typeof createFakeDb>, orderId: string, over: Partial<typeof DRAFT> = {}) {
  const { draftId } = await db.queueBriefDraft(orderId, null);
  await db.claimBriefDraft(draftId!);
  await db.finishBriefDraft(draftId!, { ...DRAFT, ...over });
  return draftId!;
}

Deno.test('owner-brief (R4): send records the draft it came from and saves the build plan in the same request', async () => {
  const s = setup();
  const o = await seed(s.db);
  const draftId = await readyDraft(s.db, o.id);
  const res = await s.handler(req({ orderId: o.id, expectedVersion: 0, markdown: '# Plant pal, edited', draftId, buildPlan: '## Screens\n1. Today' }));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { outcome: 'sent', version: 1, changes: 0, emailed: true, texted: true, planSaved: true });
  assertEquals(s.db.briefs.map((b) => b.draft_id), [draftId]);
  assertEquals(o.build_plan, '## Screens\n1. Today');
  assertEquals(s.db.orderEvents.filter((e) => e.kind === 'build_plan_saved').length, 1);
});

Deno.test('owner-brief: without draftId or buildPlan, nothing changes (no draft recorded, the plan untouched)', async () => {
  const s = setup();
  const o = await seed(s.db, { build_plan: 'Typed by hand' });
  const res = await s.handler(req({ orderId: o.id, expectedVersion: 0, markdown: '# Pasted' }));
  assertEquals(await res.json(), { outcome: 'sent', version: 1, changes: 0, emailed: true, texted: true });
  assertEquals([s.db.briefs[0].draft_id, o.build_plan], [null, 'Typed by hand']);
});

Deno.test('owner-brief: a refused send saves no build plan', async () => {
  const s = setup();
  const o = await seed(s.db, { brief_version: 1 });
  const res = await s.handler(req({ orderId: o.id, expectedVersion: 0, markdown: '# a', buildPlan: 'New plan' }));
  assertEquals(res.status, 409);
  assertEquals(o.build_plan ?? null, null);
});

Deno.test('owner-brief: sending dismisses the order\'s draft_ready and draft_failed alerts', async () => {
  const s = setup();
  const o = await seed(s.db);
  await s.db.addOwnerAlert({ orderId: o.id, kind: 'draft_ready', dedupeKey: 'draft_ready:1', priority: 0, title: 't' });
  await s.db.addOwnerAlert({ orderId: o.id, kind: 'draft_failed', dedupeKey: 'draft_failed:2', priority: 0, title: 't' });
  await s.db.addOwnerAlert({ orderId: null, kind: 'draft_ready', dedupeKey: 'other', priority: 0, title: 't' });
  assertEquals((await s.handler(req({ orderId: o.id, expectedVersion: 0, markdown: '# a' }))).status, 200);
  assertEquals(s.db.ownerAlerts.filter((a) => !a.dismissed_at).map((a) => a.dedupe_key), ['other']);
});

Deno.test('owner-brief: a preview order with no sketch is 409 no_preview unless withoutPreview; nothing is uploaded or sent', async () => {
  const s = setup();
  const o = await seed(s.db, { add_preview: true, preview_refund: null });
  for (const extra of [{}, { withoutPreview: false }]) {
    const res = await s.handler(req({ orderId: o.id, expectedVersion: 0, markdown: '# a', ...extra }));
    assertEquals([res.status, await res.json()], [409, { error: 'no_preview' }]);
  }
  assertEquals([s.db.briefObjects.size, s.db.briefs.length, emails(s.calls).length], [0, 0, 0]);
});

Deno.test('owner-brief: withoutPreview sends, sets the $20 owed and raises "Refund the $20 in Stripe: #<n>" once', async () => {
  const s = setup();
  const o = await seed(s.db, { add_preview: true, preview_refund: null });
  const res = await s.handler(req({ orderId: o.id, expectedVersion: 0, markdown: '# a', withoutPreview: true }));
  assertEquals(res.status, 200);
  assertEquals((await res.json()).outcome, 'sent');
  assertEquals(o.preview_refund, 'owed');
  const alerts = s.db.ownerAlerts.filter((a) => a.kind === 'preview_refund');
  assertEquals(alerts.map((a) => [a.order_id, a.title, a.dedupe_key]), [[o.id, 'Refund the $20 in Stripe: #1001', `preview_refund:${o.id}`]]);
  assert(!emails(s.calls)[0].text.includes('Tap through your preview'));
  // an update later: the owner already chose, so no second ask and no second alert
  const upd = await s.handler(req({ orderId: o.id, expectedVersion: 1, markdown: '# b' }));
  assertEquals(upd.status, 200);
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'preview_refund').length, 1);
});

Deno.test('owner-brief: with an ok sketch the email carries "Tap through your preview"; no refund is owed', async () => {
  const s = setup();
  const o = await seed(s.db, { add_preview: true, sketch_url: 'https://sketch.nw-abcdefghij.pages.dev' });
  const res = await s.handler(req({ orderId: o.id, expectedVersion: 0, markdown: '# a', withoutPreview: true }));
  assertEquals(res.status, 200);
  const [mail] = emails(s.calls);
  assert(mail.text.includes('Tap through your preview: https://sketch.nw-abcdefghij.pages.dev'), mail.text);
  assert(mail.html.includes('href="https://sketch.nw-abcdefghij.pages.dev"'));
  assertEquals(o.preview_refund ?? null, null);
  assertEquals(s.db.ownerAlerts.filter((a) => a.kind === 'preview_refund').length, 0);
  // an order without the add-on never gets the link
  const t = setup();
  const p = await seed(t.db, { sketch_url: null });
  await t.handler(req({ orderId: p.id, expectedVersion: 0, markdown: '# a' }));
  assert(!emails(t.calls)[0].text.includes('Tap through your preview'));
});

Deno.test('owner-brief: bad draftId, buildPlan or withoutPreview are 400', async () => {
  const s = setup();
  const o = await seed(s.db);
  for (const extra of [{ draftId: 0 }, { draftId: 1.5 }, { draftId: '1' }, { buildPlan: 5 }, { buildPlan: 'x'.repeat(20_001) }, { withoutPreview: 'yes' }]) {
    const r = await s.handler(req({ orderId: o.id, expectedVersion: 0, markdown: '# a', ...extra }));
    assertEquals(r.status, 400, JSON.stringify(extra).slice(0, 60));
  }
  assertEquals(s.db.briefs.length, 0);
});

// Plan 4a Task 6: Send brief freezes the Path 2 quote
const QUOTE = { hours: 6, claudeCents: 1500, hostingCents: 0 };
const send = (s: ReturnType<typeof setup>, o: OrderRow, extra: Record<string, unknown> = {}, v = 0) =>
  s.handler(req({ orderId: o.id, expectedVersion: v, markdown: '# Plant pal', ...extra }));

Deno.test('owner-brief: with a quote: the full version base and hours frozen on the job row (17600), the full version card in the email', async () => {
  const s = setup();
  const o = await seed(s.db, { plan: 'basic' });
  const draftId = await readyDraft(s.db, o.id, { fit: 'trimmed', brief: '# P\n\n## Later, if you want it\n\n- Sharing', suggestions: [] });
  const res = await send(s, o, { draftId, quote: { ...QUOTE, items: ['Sign-in on every phone', 'Lists shared with your group'] } });
  assertEquals(res.status, 200);
  const job = (await s.db.path2Job(o.id))!;
  assertEquals(job.state, 'offered');
  // $150 covers 5 hours, 1 more at $25, $15 AI use: (15000 + 2500 + 1500) x 1.05 - 2400 = 17550 -> $176, half $88
  assertEquals([job.quote.totalCents, job.quote.halfCents, job.quote.rateCents, job.quote.marginPct, job.quote.creditCents, job.quote.hours,
    job.quote.baseCents, job.quote.baseHours], [17600, 8800, 2500, 5, 2400, 6, 15000, 5]);
  assertEquals([job.quote.kind, job.quote.items], ['full', ['Sign-in on every phone', 'Lists shared with your group']]);
  // 6 hours at 15 a week, nothing ahead: 3 days after Sun 6 Dec (ET)
  assertEquals(job.eta, '2026-12-09');
  assertEquals(s.db.path2Jobs[0]!.brief_id, s.db.briefs[0]!.id);
  const [mail] = emails(s.calls);
  for (const part of [mail.text, mail.html]) {
    for (const want of ['The full version', 'Sign-in on every phone', 'Total: $176.00', 'Build, first 5 hours: $150.00', 'Estimated finish: Wed 9 Dec 2026']) {
      assert(String(part).includes(want), want);
    }
  }
});

Deno.test('owner-brief: an idea that fits gives the recommended version with the draft suggestions by default', async () => {
  const s = setup();
  const o = await seed(s.db, { plan: 'basic' });
  const draftId = await readyDraft(s.db, o.id);
  assertEquals((await send(s, o, { draftId, quote: { ...QUOTE, hours: 8 } })).status, 200);
  const job = (await s.db.path2Job(o.id))!;
  assertEquals([job.quote.kind, job.quote.items], ['recommended', DRAFT.suggestions]);
  assert(emails(s.calls)[0].text.includes('The recommended version'));
  // the owner may set the kind and items
  const t = setup();
  const p = await seed(t.db, { plan: 'basic' });
  const d2 = await readyDraft(t.db, p.id);
  await send(t, p, { draftId: d2, quote: { ...QUOTE, kind: 'full', items: ['Everything you asked for'] } });
  const j2 = (await t.db.path2Job(p.id))!;
  assertEquals([j2.quote.kind, j2.quote.items], ['full', ['Everything you asked for']]);
  // no draft: the full version, no items
  const u = setup();
  const q = await seed(u.db, { plan: 'basic' });
  await send(u, q, { quote: QUOTE });
  assertEquals([(await u.db.path2Job(q.id))!.quote.kind, (await u.db.path2Job(q.id))!.quote.items], ['full', []]);
});

Deno.test("owner-brief (2026-12-18): an update without draftId follows the last brief's draft (recorded; its fit and suggestions)", async () => {
  const s = setup();
  const o = await seed(s.db, { plan: 'basic' });
  const draftId = await readyDraft(s.db, o.id);
  assertEquals((await send(s, o, { draftId, quote: QUOTE })).status, 200);
  // the hours changed: the phone sent the same words again without the draft
  assertEquals((await send(s, o, { quote: { ...QUOTE, hours: 8 } }, 1)).status, 200);
  assertEquals(s.db.briefs.map((b) => b.draft_id), [draftId, draftId]);
  const job = (await s.db.path2Job(o.id))!;
  assertEquals([job.quote.kind, job.quote.items, job.quote.hours], ['recommended', DRAFT.suggestions, 8]);
  // an uploaded PDF names no draft and follows none
  const pdf = await PDFDocument.create();
  pdf.addPage();
  assertEquals((await s.handler(req({ orderId: o.id, expectedVersion: 2, pdfBase64: b64(await pdf.save()) }))).status, 200);
  assertEquals(s.db.briefs.map((b) => b.draft_id), [draftId, draftId, null]);
  // and after it, a text send has no draft to follow
  assertEquals((await send(s, o, {}, 3)).status, 200);
  assertEquals(s.db.briefs.map((b) => b.draft_id), [draftId, draftId, null, null]);
});

Deno.test('owner-brief: the queue ahead pushes the finish date out', async () => {
  const s = setup();
  const ahead = await seed(s.db, { plan: 'basic', number: 1002 });
  const q24 = priceQuote({ claudeCents: 1500, hostingCents: 0, hours: 24, baseCents: 15000, baseHours: 5, rateCents: 2500, marginPct: 5, creditCents: 2400 });
  await s.db.offerPath2(ahead.id, 1, { ...q24, kind: 'full', items: [] }, '2026-12-20');
  s.db.path2Jobs[0]!.state = 'in_progress';
  const o = await seed(s.db, { plan: 'basic' });
  await send(s, o, { quote: QUOTE });
  // (24 + 6) / 15 weeks = 14 days after 6 Dec
  assertEquals((await s.db.path2Job(o.id))!.eta, '2026-12-20');
});

Deno.test('owner-brief: an update replaces an offered quote at the new rate; a job past offered keeps its quote (Review Focus 3)', async () => {
  const s = setup();
  const o = await seed(s.db, { plan: 'basic' });
  await send(s, o, { quote: QUOTE });
  s.db.ownerSettings.path2.rateCents = 5000;
  assertEquals((await send(s, o, { quote: QUOTE }, 1)).status, 200);
  // (15000 + 5000 + 1500) x 1.05 - 2400 = 20175 -> $202
  assertEquals((await s.db.path2Job(o.id))!.quote.totalCents, 20200, 'offered: replaced at $50/h');
  // the client chose already (the row is queued): a later send leaves it alone
  s.db.path2Jobs[0]!.state = 'queued';
  s.db.ownerSettings.path2.rateCents = 9000;
  assertEquals((await send(s, o, { quote: QUOTE }, 2)).status, 200);
  const job = (await s.db.path2Job(o.id))!;
  assertEquals([job.state, job.quote.totalCents, job.quote.rateCents], ['queued', 20200, 5000]);
  assert(emails(s.calls)[2].text.includes('Total: $202.00'), 'the email shows the frozen quote');
  // and a send without a quote never cancels it
  assertEquals((await send(s, o, {}, 3)).status, 200);
  assertEquals((await s.db.path2Job(o.id))!.state, 'queued');
});

Deno.test('owner-brief: past our line at 40 hours is 400 past_line; a total under $2 is 400 bad_quote; nothing sent', async () => {
  const s = setup();
  const o = await seed(s.db, { plan: 'basic' });
  const r = await send(s, o, { quote: { ...QUOTE, hours: 40 } });
  assertEquals(r.status, 400);
  assertEquals(await r.json(), { error: 'past_line' });
  Object.assign(s.db.ownerSettings.path2, { baseCents: 0, baseHours: 0 });
  const z = await send(s, o, { quote: { hours: 0.1, claudeCents: 0, hostingCents: 0 } });
  assertEquals(z.status, 400);
  assertEquals(await z.json(), { error: 'bad_quote' });
  assertEquals([s.db.briefs.length, s.db.briefObjects.size, s.db.path2Jobs.length, emails(s.calls).length], [0, 0, 0, 0]);
});

Deno.test('owner-brief: bad quote bodies are 400 bad_request', async () => {
  const s = setup();
  const o = await seed(s.db, { plan: 'basic' });
  for (const quote of [5, { ...QUOTE, hours: 0 }, { ...QUOTE, hours: 61 }, { ...QUOTE, hours: '6' }, { ...QUOTE, claudeCents: -1 },
    { ...QUOTE, claudeCents: 1.5 }, { ...QUOTE, hostingCents: undefined }, { ...QUOTE, kind: 'gold' }, { ...QUOTE, items: 'x' },
    { ...QUOTE, items: ['x'.repeat(121)] }, { ...QUOTE, items: Array(11).fill('x') }, { ...QUOTE, items: [5] }]) {
    const r = await send(s, o, { quote });
    assertEquals(r.status, 400, JSON.stringify(quote).slice(0, 80));
    assertEquals(await r.json(), { error: 'bad_request' });
  }
  assertEquals(s.db.briefs.length, 0);
});

Deno.test('owner-brief: paused, or no quote: no card in the email and an offered row is cancelled', async () => {
  const s = setup();
  const o = await seed(s.db, { plan: 'basic' });
  await send(s, o, { quote: QUOTE });
  s.db.ownerSettings.path2.paused = true;
  assertEquals((await send(s, o, { quote: QUOTE }, 1)).status, 200);
  assertEquals((await s.db.path2Job(o.id))!.state, 'cancelled');
  const mail = emails(s.calls)[1];
  for (const part of [mail.text, mail.html]) assert(!/full version|Total:|Estimated finish/.test(String(part)), 'no card');
  // unpaused, with a quote again: offered again; then an update without one cancels it
  s.db.ownerSettings.path2.paused = false;
  await send(s, o, { quote: QUOTE }, 2);
  assertEquals((await s.db.path2Job(o.id))!.state, 'offered');
  await send(s, o, {}, 3);
  assertEquals((await s.db.path2Job(o.id))!.state, 'cancelled');
  assert(!emails(s.calls)[3].text.includes('Total:'));
});

Deno.test('owner-brief: quote items never carry a newline: internal whitespace collapses to single spaces (then the 120 limit)', async () => {
  const s = setup();
  const o = await seed(s.db, { plan: 'basic' });
  const res = await send(s, o, { quote: { ...QUOTE, items: ['Sign-in\non every\r\n  phone', '\tLists  shared ', '   '] } });
  assertEquals(res.status, 200);
  assertEquals((await s.db.path2Job(o.id))!.quote.items, ['Sign-in on every phone', 'Lists shared']);
  // 121 characters only because of a run of spaces is within the limit once collapsed
  const t = setup();
  const p = await seed(t.db, { plan: 'basic' });
  assertEquals((await send(t, p, { quote: { ...QUOTE, items: [`${'x'.repeat(60)}   ${'y'.repeat(58)}`] } })).status, 200);
});

// Preview PDF (owner 2026-12-18): preview: true answers the PDF a send would make, and saves or sends nothing.
Deno.test('owner-brief preview: the PDF as base64 and designed:false with plainWhy; nothing saved, sent or counted', async () => {
  const s = setup();
  const o = await seed(s.db, { stage: 'brief', brief_version: 1, brief_changes: 2, brief_path: 'old.pdf', add_preview: true, preview_refund: null, plan: 'basic' });
  const before = JSON.stringify(o);
  // a stale expectedVersion is no failure, and the Clickable preview question is the send's, not the preview's
  for (const extra of [{ expectedVersion: 0 }, {}]) {
    const res = await s.handler(req({ orderId: o.id, markdown: '# Plant tracker\n\nWaters.', preview: true, ...extra }));
    assertEquals(res.status, 200);
    const body = await res.json();
    assertEquals([body.designed, body.plainWhy], [false, 'no_draft']);
    const pdf = fromB64(body.pdfBase64);
    assertEquals(new TextDecoder().decode(pdf.slice(0, 5)), '%PDF-');
    assertEquals((await PDFDocument.load(pdf)).getPageCount(), 1);
  }
  assertEquals(JSON.stringify(o), before, 'no version, no change used, no refund owed');
  assertEquals([s.db.briefObjects.size, s.db.briefs.length, s.db.path2Jobs.length, s.db.ownerAlerts.length], [0, 0, 0, 0]);
  assertEquals(s.calls.filter((c) => !c.url.endsWith('/auth/v1/user')).length, 0, 'no email, no text');
});

Deno.test('owner-brief preview: the same refusals as a send (404, not_paid, wrong_stage, past_line), and bad bodies 400', async () => {
  const s = setup();
  assertEquals((await s.handler(req({ orderId: crypto.randomUUID(), markdown: '# a', preview: true }))).status, 404);
  const unpaid = await seed(s.db, { payment_state: 'fee_paid' });
  const r1 = await s.handler(req({ orderId: unpaid.id, markdown: '# a', preview: true }));
  assertEquals([r1.status, await r1.json()], [409, { error: 'not_paid' }]);
  const done = await seed(s.db, { stage: 'approved', payment_state: 'captured' });
  const r2 = await s.handler(req({ orderId: done.id, markdown: '# a', preview: true }));
  assertEquals([r2.status, await r2.json()], [409, { error: 'wrong_stage' }]);
  const o = await seed(s.db, { plan: 'basic' });
  const r3 = await s.handler(req({ orderId: o.id, markdown: '# a', preview: true, quote: { ...QUOTE, hours: 40 } }));
  assertEquals([r3.status, await r3.json()], [400, { error: 'past_line' }]);
  for (const body of [
    { orderId: o.id, markdown: '# a', preview: 'yes' },
    { orderId: o.id, pdfBase64: b64(new TextEncoder().encode('%PDF-1.7')), preview: true },
    { orderId: o.id, markdown: 'x'.repeat(60_001), preview: true },
    { orderId: o.id, markdown: '# a' },
    { orderId: o.id, expectedVersion: -1, markdown: '# a', preview: true },
  ]) {
    assertEquals((await s.handler(req(body))).status, 400, JSON.stringify(body).slice(0, 80));
  }
  assertEquals([s.db.briefObjects.size, s.db.briefs.length, emails(s.calls).length], [0, 0, 0]);
});

Deno.test('owner-brief preview: a quote is drawn on the plain PDF as the send would, and not frozen', async () => {
  const s = setup();
  const o = await seed(s.db, { plan: 'basic' });
  const res = await s.handler(req({ orderId: o.id, expectedVersion: 0, markdown: '# a', preview: true, quote: QUOTE }));
  assertEquals(res.status, 200);
  const preview = await PDFDocument.load(fromB64((await res.json()).pdfBase64));
  assertEquals(s.db.path2Jobs.length, 0);
  assertEquals((await send(s, o, { quote: QUOTE })).status, 200);
  const sent = await PDFDocument.load(s.db.briefObjects.get(o.brief_path!)!);
  assertEquals(preview.getPageCount(), sent.getPageCount());
});
