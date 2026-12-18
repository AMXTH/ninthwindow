import { assert, assertEquals } from 'jsr:@std/assert@1';
import { PDFArray, PDFDocument, PDFRawStream, type PDFRef, StandardFonts } from 'npm:pdf-lib@1.17.1';
import { type BriefDraftRow, createFakeDb } from './db.ts';
import { captureLogs, seedOrder, T0 } from './orderTestKit.ts';
import { previewBrief, sendBrief } from './sendBrief.ts';

// Brief mockups (Task M5): the designed PDF for an unedited draft whose mockup is ready; the plain one otherwise.

const OWNER_EMAIL = 'owner@ninthwindow.app';
const ENV: Record<string, string> = {
  ORDER_TOKEN_SECRET: 'x'.repeat(32), RESEND_API_KEY: 're_1', EMAIL_FROM: 'NinthWindow <team@ninthwindow.app>',
  PUSHOVER_APP_TOKEN: 'tok', PUSHOVER_USER_KEY: 'usr', OWNER_EMAIL,
};

function setup() {
  const db = createFakeDb(() => T0);
  const mails: { to: string; attachments: number }[] = [];
  const f = ((url: string, init: RequestInit = {}) => {
    if (url === 'https://api.resend.com/emails') {
      const b = JSON.parse(String(init.body));
      mails.push({ to: b.to, attachments: (b.attachments ?? []).length });
      return Promise.resolve(Response.json({ id: 'em_1' }));
    }
    if (url === 'https://api.pushover.net/1/messages.json') return Promise.resolve(Response.json({ status: 1 }));
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch;
  const deps = { db, fetch: f, now: () => T0, env: (k: string) => ENV[k] };
  return { db, deps, mails };
}
type Setup = ReturnType<typeof setup>;
const seed = (s: Setup, plan = 'basic') => seedOrder(s.db, { stage: 'submitted', brief_version: 0, brief_changes: 0, plan });
const client = (s: Setup) => s.mails.filter((m) => m.to !== OWNER_EMAIL);

const DRAFT_MD = '# Plant pal\n\nIt reminds you to water.';
const THEME = { bg: '#f3efe6', surface: '#ffffff', text: '#1f2a22', muted: '#6b756d', accent: '#2f8f5b', font: 'system-rounded' as const };
const QUOTE = { hours: 4, claudeCents: 1500, hostingCents: 0 };

/** A stand-in for the robot's PDF: n Letter pages, each drawing "Robot page <i>". */
async function robotPdf(n = 5): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= n; i++) doc.addPage([612, 792]).drawText(`Robot page ${i}`, { x: 50, y: 700, size: 12, font });
  return await doc.save();
}

/** A draft of this order with its mockup (ready unless `over` says otherwise) and, unless pages is 0, the robot's PDF
 * of that many pages in `brief-mockups`. */
async function mockupDraft(s: Setup, orderId: string, over: Partial<BriefDraftRow> = {}, pages = 5): Promise<BriefDraftRow> {
  const id = s.db.briefDrafts.length + 1;
  const prefix = `${orderId}/d${id}-b7`;
  const d: BriefDraftRow = {
    id, order_id: orderId, n: 1, status: 'ready', brief_md: DRAFT_MD, build_plan: 'Look: calm', fit: 'fits', fit_note: '', title: 'Plant pal',
    owner_note: null, model: 'claude-opus-5-5', error_code: null, attempts: 1, created_at: T0.toISOString(), started_at: T0.toISOString(),
    finished_at: T0.toISOString(), estimate_hours: 4, suggestions: ['**Streaks**: keeps you going'], deck: null,
    mockup_status: 'ready', mockup_build_id: 7, mockup_pdf_path: `${prefix}/brief.pdf`,
    mockup_shots: [`${prefix}/shot-1.png`, `${prefix}/shot-2.png`], mockup_theme: THEME, ...over,
  };
  s.db.briefDrafts.push(d);
  if (pages > 0) s.db.mockupObjects.set(`${prefix}/brief.pdf`, await robotPdf(pages));
  return d;
}

/** The text a page draws (pdf-lib writes each run as a hex string before Tj), the runs joined by spaces. */
async function pageText(doc: PDFDocument, i: number): Promise<string> {
  const c = doc.getPage(i).node.Contents();
  const streams = c instanceof PDFArray ? c.asArray().map((r) => doc.context.lookup(r as PDFRef)) : [c];
  let ops = '';
  for (const st of streams) {
    if (!(st instanceof PDFRawStream)) continue;
    const raw = st.getContents();
    const bytes = st.dict.toString().includes('FlateDecode')
      ? new Uint8Array(await new Response(new Blob([new Uint8Array(raw)]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer())
      : raw;
    ops += new TextDecoder('latin1').decode(bytes);
  }
  const winAnsi = new TextDecoder('windows-1252');
  return [...ops.matchAll(/<([0-9A-Fa-f]*)> Tj/g)].map((m) =>
    winAnsi.decode(new Uint8Array((m[1]!.match(/../g) ?? []).map((h) => parseInt(h, 16))))).join(' ');
}

/** The PDF the send uploaded for the order's newest brief: the brief row, its page count, its first and last page's text. */
async function sentPdf(s: Setup) {
  const brief = s.db.briefs[s.db.briefs.length - 1]!;
  const doc = await PDFDocument.load(s.db.briefObjects.get(brief.pdf_path)!);
  return { brief, pages: doc.getPageCount(), first: await pageText(doc, 0), last: await pageText(doc, doc.getPageCount() - 1) };
}

Deno.test('sendBrief uses the designed PDF for an unedited draft', async () => {
  const s = setup();
  const o = await seed(s);
  const d = await mockupDraft(s, o.id);
  // the composer may send the draft's text with other line endings and trimmed ends: still unedited
  const markdown = `\n${DRAFT_MD.replace(/\n/g, '\r\n')}  \n`;
  const r = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown, draftId: d.id, quote: QUOTE });
  assert(r.ok);
  assertEquals([r.designed, r.offered, r.kind], [true, true, 'recommended']);
  const { brief, pages, first, last } = await sentPdf(s);
  assertEquals(pages, 6, "the robot's 5 pages and the options page");
  assert(first.includes('Robot page 1'), "the robot's pages come first");
  // page 6: the same card as the email (the recommended version, Our pick, its total), the $39 version and No thanks
  for (const t of ['Your options', 'The $39 version', 'OUR PICK', 'The recommended version', 'Streaks', "No thanks, I'll keep my brief", 'Doing it yourself']) {
    assert(last.includes(t), t);
  }
  const job = (await s.db.path2Job(o.id))!;
  assert(last.includes(`$${job.quote.totalCents / 100}`), 'the quoted total');
  assertEquals([brief.designed, brief.mockup_shots, brief.draft_id, brief.markdown], [true, d.mockup_shots, d.id, markdown]);
  assertEquals((await s.db.listBriefs(o.id)).map((x) => [x.designed, x.mockup_shots]), [[true, d.mockup_shots]]);
  assertEquals(client(s).map((m) => m.attachments), [1], 'the client email went with the PDF attached');
});

Deno.test('sendBrief goes plain when the text was edited', async () => {
  const s = setup();
  const o = await seed(s);
  const d = await mockupDraft(s, o.id);
  const r = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: `${DRAFT_MD}\n\nOne more line.`, draftId: d.id, quote: QUOTE });
  assert(r.ok);
  assertEquals([r.designed, r.offered], [false, true]);
  const { brief, pages, last } = await sentPdf(s);
  assertEquals(pages, 1, 'the plain PDF');
  assert(last.includes('One more line.') && !last.includes('Your options'));
  assertEquals((await s.db.listBriefs(o.id)).map((x) => [x.designed, x.mockup_shots]), [[false, null]]);
  assertEquals(brief.draft_id, d.id, 'still recorded as from the draft');
});

Deno.test('sendBrief goes plain when the mockup is still running', async () => {
  const s = setup();
  const o = await seed(s);
  const d = await mockupDraft(s, o.id, { mockup_status: 'running', mockup_pdf_path: null, mockup_shots: null, mockup_theme: null }, 0);
  const logs = await captureLogs(async () => {
    const r = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: DRAFT_MD, draftId: d.id });
    assert(r.ok);
    assertEquals(r.designed, false);
  });
  assertEquals((await sentPdf(s)).pages, 1);
  assert(!logs.includes('designed_pdf_failed'), 'not a failure: there is no mockup yet');
  assertEquals(d.mockup_status, 'running', 'the run is left alone');

  // a failed mockup, or a send that names no draft, is plain too
  const s2 = setup();
  const o2 = await seed(s2);
  const d2 = await mockupDraft(s2, o2.id, { mockup_status: 'failed' });
  const r2 = await sendBrief(s2.deps, { orderId: o2.id, expectedVersion: 0, markdown: DRAFT_MD, draftId: d2.id });
  assert(r2.ok && !r2.designed);
  const s3 = setup();
  const o3 = await seed(s3);
  await mockupDraft(s3, o3.id);
  const r3 = await sendBrief(s3.deps, { orderId: o3.id, expectedVersion: 0, markdown: DRAFT_MD });
  assert(r3.ok && !r3.designed);
});

Deno.test('sendBrief goes plain when the robot PDF cannot be read', async () => {
  for (const pages of [0, 4]) { // missing from the bucket; not 5 pages
    const s = setup();
    const o = await seed(s);
    const d = await mockupDraft(s, o.id, {}, pages);
    let r: Awaited<ReturnType<typeof sendBrief>> | null = null;
    const logs = await captureLogs(async () => {
      r = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: DRAFT_MD, draftId: d.id, quote: QUOTE });
    });
    const res = r as Awaited<ReturnType<typeof sendBrief>> | null;
    assert(res?.ok, `the send never fails because of the mockup (${pages})`);
    assertEquals([res.designed, res.offered], [false, true]);
    assert(logs.includes('designed_pdf_failed'), `logged (${pages})`);
    const sent = await sentPdf(s);
    assertEquals([sent.pages, sent.brief.designed ?? false], [1, false]);
    assertEquals(client(s).length, 1);
  }
});

Deno.test('sendBrief goes plain unless the hold is active (page 6 says "held on your card")', async () => {
  for (const payment_state of ['hold_failed', 'hold_expired']) {
    const s = setup();
    const o = await seedOrder(s.db, { stage: 'submitted', brief_version: 0, brief_changes: 0, plan: 'basic', payment_state });
    const d = await mockupDraft(s, o.id);
    const logs = await captureLogs(async () => {
      const r = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: DRAFT_MD, draftId: d.id, quote: QUOTE });
      assert(r.ok && !r.designed, payment_state);
    });
    assertEquals((await sentPdf(s)).pages, 1, payment_state);
    assert(!logs.includes('designed_pdf_failed') && !logs.includes('designed_pdf_ms'), 'not tried');
  }
});

Deno.test('sendBrief logs the designed PDF time as a number only', async () => {
  const s = setup();
  const o = await seed(s);
  const d = await mockupDraft(s, o.id);
  const logs = await captureLogs(async () => {
    const r = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: DRAFT_MD, draftId: d.id, quote: QUOTE });
    assert(r.ok && r.designed);
  });
  assert(/^designed_pdf_ms \d+$/m.test(logs), logs);
});

Deno.test('sendBrief: a failed draft read logs designed_draft_read_failed and goes plain', async () => {
  const s = setup();
  const o = await seed(s);
  const d = await mockupDraft(s, o.id);
  s.db.getBriefDraft = () => Promise.reject(new Error('db_error'));
  const logs = await captureLogs(async () => {
    const r = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: DRAFT_MD, draftId: d.id });
    assert(r.ok && !r.designed);
  });
  assert(logs.includes('designed_draft_read_failed'));
  assertEquals((await sentPdf(s)).pages, 1);
});

Deno.test('sendBrief: an order on an old plan goes plain (page 6 offers the $39 version), and an uploaded PDF goes as given', async () => {
  const s = setup();
  const o = await seed(s, 'starter');
  const d = await mockupDraft(s, o.id);
  const r = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: DRAFT_MD, draftId: d.id });
  assert(r.ok && !r.designed);
  assertEquals((await sentPdf(s)).pages, 1);

  const s2 = setup();
  const o2 = await seed(s2);
  const d2 = await mockupDraft(s2, o2.id);
  const r2 = await sendBrief(s2.deps, { orderId: o2.id, expectedVersion: 0, markdown: null, uploaded: await robotPdf(2), draftId: d2.id });
  assert(r2.ok && !r2.designed);
  assertEquals((await sentPdf(s2)).pages, 2);
});

// The quoted bigger version's page and pictures (owner 2026-12-17)
const withFull = (orderId: string, id: number) => {
  const prefix = `${orderId}/d${id}-b7`;
  return [`${prefix}/shot-1.png`, `${prefix}/shot-2.png`, `${prefix}/full-1.png`, `${prefix}/full-2.png`];
};

Deno.test('sendBrief: a 6-page robot PDF (the full version) goes with the quote as 7 pages, all 4 shots recorded', async () => {
  const s = setup();
  const o = await seed(s);
  const d = await mockupDraft(s, o.id, { mockup_shots: withFull(o.id, 1) }, 6);
  const r = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: DRAFT_MD, draftId: d.id, quote: QUOTE });
  assert(r.ok && r.designed);
  const { brief, pages, last } = await sentPdf(s);
  assertEquals(pages, 7);
  assert(last.includes('Your options') && last.includes('07'));
  assertEquals(brief.mockup_shots, withFull(o.id, 1));
});

Deno.test('sendBrief: with full-version offers paused, the full page and its 2 shots are left out (6 pages)', async () => {
  const s = setup();
  s.db.ownerSettings.path2.paused = true;
  const o = await seed(s);
  const d = await mockupDraft(s, o.id, { mockup_shots: withFull(o.id, 1) }, 6);
  const r = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: DRAFT_MD, draftId: d.id });
  assert(r.ok && r.designed);
  const { brief, pages, last } = await sentPdf(s);
  assertEquals(pages, 6);
  assert(last.includes('Your options') && last.includes('06'));
  assertEquals(brief.mockup_shots, withFull(o.id, 1).slice(0, 2));
});

// The brief is paramount (owner 2026-12-18): an update sent without a draftId follows the latest brief's draft.
Deno.test('sendBrief: an update with the same words and no draftId stays designed (a new quote), and records the draft', async () => {
  const s = setup();
  const o = await seed(s);
  const d = await mockupDraft(s, o.id);
  const r1 = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: DRAFT_MD, draftId: d.id, quote: QUOTE });
  assert(r1.ok && r1.designed);
  const r2 = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 1, markdown: DRAFT_MD, quote: { ...QUOTE, hours: 6 } });
  assert(r2.ok);
  assertEquals([r2.designed, r2.kind], [true, 'recommended'], "the draft's fit still picks the kind");
  const { brief, pages, last } = await sentPdf(s);
  assertEquals([pages, brief.designed, brief.draft_id], [6, true, d.id]);
  const job = (await s.db.path2Job(o.id))!;
  assert(last.includes(`$${job.quote.totalCents / 100}`), 'the options page shows the new quote');
  // and the one after that too (the chain holds through the recorded draft)
  const r3 = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 2, markdown: DRAFT_MD, quote: QUOTE });
  assert(r3.ok && r3.designed);
});

Deno.test('sendBrief: a following update still goes plain when its words changed, the hold is not active, or the last brief had no draft', async () => {
  const s = setup();
  const o = await seed(s);
  const d = await mockupDraft(s, o.id);
  assert((await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: DRAFT_MD, draftId: d.id })).ok);
  const r = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 1, markdown: `${DRAFT_MD}\n\nEdited.` });
  assert(r.ok && !r.designed);
  assertEquals([(await sentPdf(s)).pages, s.db.briefs[1]!.draft_id], [1, d.id]);
  o.payment_state = 'hold_failed';
  const r2 = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 2, markdown: DRAFT_MD });
  assert(r2.ok && !r2.designed);

  // the first brief was pasted (no draft): nothing to follow
  const t = setup();
  const p = await seed(t);
  await mockupDraft(t, p.id);
  assert((await sendBrief(t.deps, { orderId: p.id, expectedVersion: 0, markdown: DRAFT_MD })).ok);
  const r3 = await sendBrief(t.deps, { orderId: p.id, expectedVersion: 1, markdown: DRAFT_MD });
  assert(r3.ok && !r3.designed);
  assertEquals(t.db.briefs.map((b) => b.draft_id ?? null), [null, null]);
});

Deno.test('sendBrief: a failed read of the latest brief logs send_brief_last_draft_failed and the update goes plain', async () => {
  const s = setup();
  const o = await seed(s);
  const d = await mockupDraft(s, o.id);
  assert((await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: DRAFT_MD, draftId: d.id })).ok);
  const real = s.db.listBriefs;
  let calls = 0;
  s.db.listBriefs = (id) => (calls++ === 0 ? Promise.reject(new Error('db_error')) : real(id));
  const logs = await captureLogs(async () => {
    const r = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 1, markdown: DRAFT_MD });
    assert(r.ok && !r.designed);
  });
  assert(/^send_brief_last_draft_failed$/m.test(logs), logs);
  assertEquals(s.db.briefs[1]!.draft_id ?? null, null);
});

// Preview PDF (owner 2026-12-18): the PDF a send would make, with nothing saved or sent.
Deno.test('previewBrief: the designed PDF the send would make, and nothing saved, uploaded or sent', async () => {
  const s = setup();
  const o = await seed(s);
  const d = await mockupDraft(s, o.id);
  const before = JSON.stringify(o);
  const logs = await captureLogs(async () => {
    const p = await previewBrief(s.deps, { orderId: o.id, markdown: DRAFT_MD, draftId: d.id, quote: QUOTE });
    assert(p.ok);
    assertEquals([p.designed, p.plainWhy], [true, null]);
    const doc = await PDFDocument.load(p.pdf);
    assertEquals(doc.getPageCount(), 6);
    const last = await pageText(doc, 5);
    assert(last.includes('Your options') && last.includes('The recommended version'), 'the options page with the quote');
  });
  assert(/^designed_pdf_ms \d+$/m.test(logs), 'the preview logs its time as a send does');
  assertEquals(JSON.stringify(o), before, 'the order is untouched');
  assertEquals([s.db.briefs.length, s.db.briefObjects.size, s.mails.length], [0, 0, 0]);
  assertEquals(await s.db.path2Job(o.id), null, 'no quote frozen');

  // then the send with the same body makes the same PDF
  const r = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: DRAFT_MD, draftId: d.id, quote: QUOTE });
  assert(r.ok && r.designed);
  assertEquals((await sentPdf(s)).pages, 6);
});

Deno.test('previewBrief: says why it goes plain (a code per reason), as the send would', async () => {
  const cases: [string, (s: Setup, orderId: string) => Promise<{ md?: string; draftId?: number | null }>, string][] = [
    ['edited', async (s, id) => ({ md: `${DRAFT_MD}\n\nMore.`, draftId: (await mockupDraft(s, id)).id }), 'edited'],
    ['running', async (s, id) => ({ draftId: (await mockupDraft(s, id, { mockup_status: 'running', mockup_pdf_path: null, mockup_theme: null }, 0)).id }), 'mockup_running'],
    ['failed mockup', async (s, id) => ({ draftId: (await mockupDraft(s, id, { mockup_status: 'failed' })).id }), 'mockup_failed'],
    ['no mockup', async (s, id) => ({ draftId: (await mockupDraft(s, id, { mockup_status: 'none', mockup_pdf_path: null, mockup_theme: null }, 0)).id }), 'no_mockup'],
    ['no draft', async (s, id) => (await mockupDraft(s, id), { draftId: null }), 'no_draft'],
    ['robot PDF missing', async (s, id) => ({ draftId: (await mockupDraft(s, id, {}, 0)).id }), 'failed'],
  ];
  for (const [name, make, why] of cases) {
    const s = setup();
    const o = await seed(s);
    const { md, draftId } = await make(s, o.id);
    const p = await previewBrief(s.deps, { orderId: o.id, markdown: md ?? DRAFT_MD, draftId });
    assert(p.ok, name);
    assertEquals([p.designed, p.plainWhy], [false, why], name);
    assertEquals((await PDFDocument.load(p.pdf)).getPageCount(), 1, name);
    // the send makes the same choice
    const r = await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: md ?? DRAFT_MD, draftId });
    assert(r.ok && !r.designed, name);
  }
  const s = setup();
  const o = await seed(s, 'starter');
  const d = await mockupDraft(s, o.id);
  const p = await previewBrief(s.deps, { orderId: o.id, markdown: DRAFT_MD, draftId: d.id });
  assert(p.ok && p.plainWhy === 'old_plan');
  o.plan = 'basic';
  o.payment_state = 'hold_failed';
  const p2 = await previewBrief(s.deps, { orderId: o.id, markdown: DRAFT_MD, draftId: d.id });
  assert(p2.ok && p2.plainWhy === 'hold');
});

Deno.test('previewBrief: an update with no draftId follows the latest brief\'s draft, as the send does', async () => {
  const s = setup();
  const o = await seed(s);
  const d = await mockupDraft(s, o.id);
  assert((await sendBrief(s.deps, { orderId: o.id, expectedVersion: 0, markdown: DRAFT_MD, draftId: d.id })).ok);
  const p = await previewBrief(s.deps, { orderId: o.id, markdown: DRAFT_MD, quote: QUOTE });
  assert(p.ok && p.designed);
  assertEquals([s.db.briefs.length, o.brief_version, o.brief_changes], [1, 1, 0], 'no version, no change used');
});
