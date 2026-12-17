import { assert, assertEquals, assertRejects, assertStringIncludes } from 'jsr:@std/assert@1';
import { PDFArray, PDFDocument, PDFRawStream, type PDFRef } from 'npm:pdf-lib@1.17.1';
import { designedPdf, optionsPage, PAGE_ITEMS } from './optionsPage.ts';
import { offerCard } from './offer.ts';
import { priceQuote } from './quote.ts';
import type { MockupTheme } from './mockup.ts';

const THEME: MockupTheme = { bg: '#f3efe6', surface: '#ffffff', text: '#1f2a22', muted: '#6b756d', accent: '#2f8f5b', font: 'system-rounded' };
const QUOTE = priceQuote({ claudeCents: 1500, hostingCents: 0, hours: 6, baseCents: 6000, baseHours: 3, rateCents: 2500, marginPct: 5, creditCents: 2400 });

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const out = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(out).arrayBuffer());
}

/** The text a page draws (pdf-lib writes each run as a hex string before Tj), decoded from WinAnsi, the runs joined by spaces
 * (a wrapped sentence reads whole). */
async function pageText(pdf: Uint8Array, i = 0): Promise<string> {
  const doc = await PDFDocument.load(pdf);
  const c = doc.getPage(i).node.Contents();
  const streams = c instanceof PDFArray ? c.asArray().map((r) => doc.context.lookup(r as PDFRef)) : [c];
  let ops = '';
  for (const s of streams) {
    if (!(s instanceof PDFRawStream)) continue;
    const raw = s.getContents();
    ops += new TextDecoder('latin1').decode(s.dict.toString().includes('FlateDecode') ? await inflate(raw) : raw);
  }
  const winAnsi = new TextDecoder('windows-1252');
  return [...ops.matchAll(/<([0-9A-Fa-f]*)> Tj/g)].map((m) =>
    winAnsi.decode(new Uint8Array((m[1]!.match(/../g) ?? []).map((h) => parseInt(h, 16))))).join(' ');
}

/** A one-page Letter PDF. */
async function letter(pdf: Uint8Array): Promise<void> {
  const doc = await PDFDocument.load(pdf);
  assertEquals(doc.getPageCount(), 1);
  const { width, height } = doc.getPage(0).getSize();
  assertEquals([width, height], [612, 792]);
}

/** A blank PDF of n Letter pages, standing in for the robot's. */
async function blank(n: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < n; i++) doc.addPage([612, 792]);
  return await doc.save();
}

Deno.test('optionsPage shows Our pick for a recommended quote', async () => {
  const card = offerCard({ ...QUOTE, kind: 'recommended', items: ['**Streaks**: keeps you going', '**Photos**: see it grow'] }, '2026-12-22');
  const pdf = await optionsPage(card, THEME, 2400);
  await letter(pdf);
  const t = await pageText(pdf);
  for (
    const s of [
      '06', 'YOUR OPTIONS', 'Your options', 'DESIGN BRIEF',
      'READY IN DAYS', 'The $39 version', 'Everything in your brief, working on your phone.', 'Phone only, one person', '$24',
      'more, held on your card',
      'OUR PICK', 'YOUR APP, PLUS OUR IDEAS', 'The recommended version', 'Your brief, plus two things we think would make it great:',
      'Streaks', ': keeps you going', '$134', 'after your $24 credit', 'Half to start, half at the halfway check', 'Estimated finish Tue 22 Dec 2026',
      'Build, first 3 hours', '$60.00', 'Margin (5%)', 'Total', 'Doing it yourself', 'AI plan: about $20 a month',
      "No thanks, I'll keep my brief", 'Your $24 hold is released. The brief is yours either way.', '$0',
    ]
  ) assertStringIncludes(t, s);
  assert(!t.includes('**'), 'the bold marks are not drawn');
  // the order page's order for a recommended quote: the $39 version, then the recommended one, then No thanks
  assert(t.indexOf('The $39 version') < t.indexOf('The recommended version'));
  assert(t.indexOf('The recommended version') < t.indexOf('No thanks'));
});

Deno.test('optionsPage: a full-version quote comes first, with no Our pick', async () => {
  const card = offerCard({ ...QUOTE, kind: 'full', items: ['Sync across phones'] }, '2026-12-22');
  const t = await pageText(await optionsPage(card, THEME, 2400));
  assert(!t.includes('OUR PICK'));
  for (const s of ['EVERYTHING YOU ASKED FOR', 'The full version', 'Your whole idea, finished by us.', 'Sync across phones']) assertStringIncludes(t, s);
  assertStringIncludes(t, 'The main job, working on your phone.');
  assert(t.indexOf('The full version') < t.indexOf('The $39 version'));
});

Deno.test('optionsPage without a quote shows two options', async () => {
  const pdf = await optionsPage(null, THEME, 2400);
  await letter(pdf);
  const t = await pageText(pdf);
  for (const s of ['The $39 version', "No thanks, I'll keep my brief", '$24', '$0']) assertStringIncludes(t, s);
  for (const s of ['recommended version', 'full version', 'Doing it yourself', 'Total', 'OUR PICK']) assert(!t.includes(s), s);
});

Deno.test('optionsPage: hostile items (emoji, long words, ten of them) stay on one page', async () => {
  const items = Array.from({ length: 10 }, (_, i) => `**Idea ${i}** 🌱 ${'x'.repeat(110)}`);
  const card = offerCard({ ...QUOTE, kind: 'recommended', items }, '2026-12-22');
  const pdf = await optionsPage(card, { ...THEME, bg: '#000000', surface: '#111111', text: '#ffffff', accent: '#ffff00' }, 2400);
  await letter(pdf);
  const t = await pageText(pdf);
  assertStringIncludes(t, 'Idea 0');
  assertStringIncludes(t, "No thanks, I'll keep my brief");
  assert(!t.includes('🌱'));
});

Deno.test('optionsPage: 14 items show the first 8 and "+6 more on your order page", on one page', async () => {
  assertEquals(PAGE_ITEMS, 8);
  for (const kind of ['recommended', 'full'] as const) {
    const items = Array.from({ length: 14 }, (_, i) => `**Idea ${i + 1}** ${'word '.repeat(20)}`);
    const pdf = await optionsPage(offerCard({ ...QUOTE, kind, items }, '2026-12-22'), THEME, 2400);
    await letter(pdf);
    const t = await pageText(pdf);
    for (let i = 1; i <= 8; i++) assertStringIncludes(t, `Idea ${i}`);
    for (let i = 9; i <= 14; i++) assert(!t.includes(`Idea ${i}`), `Idea ${i} (${kind})`);
    assertStringIncludes(t, '+6 more on your order page');
    assertStringIncludes(t, "No thanks, I'll keep my brief");
  }
  // exactly 8: no "more" line
  const t8 = await pageText(await optionsPage(offerCard({ ...QUOTE, kind: 'full', items: Array.from({ length: 8 }, (_, i) => `Idea ${i + 1}`) }, '2026-12-22'), THEME));
  assert(t8.includes('Idea 8') && !t8.includes('more on your order page'));
});

Deno.test('optionsPage throws options_page_overflow when even the smallest level does not fit', async () => {
  const card = offerCard({ ...QUOTE, kind: 'full', items: ['One'] }, '2026-12-22');
  const huge = { ...card, lines: [...Array.from({ length: 80 }, (_, i) => `Line ${i}: $1.00`), ...card.lines] };
  await assertRejects(() => optionsPage(huge, THEME, 2400), Error, 'options_page_overflow');
});

Deno.test('designedPdf: 5 robot pages make 6, the options page numbered 6', async () => {
  const asked: number[] = [];
  const opts = (n: number) => { asked.push(n); return optionsPage(null, THEME, 2400, n); };
  const joined = await designedPdf(await blank(5), opts);
  assertEquals(joined.full, false);
  assertEquals((await PDFDocument.load(joined.pdf)).getPageCount(), 6);
  assertEquals(asked, [6]);
  const t = await pageText(joined.pdf, 5);
  assertStringIncludes(t, 'Your options');
  assertStringIncludes(t, '06');
  await assertRejects(async () => designedPdf(await blank(4), opts), Error, 'robot_pdf_pages');
  await assertRejects(async () => designedPdf(await blank(7), opts), Error, 'robot_pdf_pages');
  await assertRejects(async () => designedPdf(new TextEncoder().encode('not a pdf'), opts));
});

Deno.test('designedPdf: 6 robot pages (the full version) make 7 with options numbered 7; without a quote the 6th is taken out', async () => {
  const asked: number[] = [];
  const opts = (n: number) => { asked.push(n); return optionsPage(null, THEME, 2400, n); };
  const kept = await designedPdf(await blank(6), opts, true);
  assertEquals([kept.full, (await PDFDocument.load(kept.pdf)).getPageCount()], [true, 7]);
  assertStringIncludes(await pageText(kept.pdf, 6), '07');
  const dropped = await designedPdf(await blank(6), opts, false);
  assertEquals([dropped.full, (await PDFDocument.load(dropped.pdf)).getPageCount()], [false, 6]);
  assertEquals(asked, [7, 6]);
});
