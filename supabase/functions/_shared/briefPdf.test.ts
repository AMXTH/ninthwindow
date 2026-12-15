import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { PDFDocument, PDFRawStream, PDFArray, PDFRef, StandardFonts } from 'npm:pdf-lib@1.17.1';
import { briefPdf, pdfSafe } from './briefPdf.ts';
import { offerCard } from './offer.ts';
import { priceQuote } from './quote.ts';

const META = { number: 1001, firstName: 'Ann', date: 'Tue 8 Dec 2026' };

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const out = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(out).arrayBuffer());
}

/** The text a page draws (pdf-lib writes each run as a hex string before Tj), decoded from WinAnsi (windows-1252). */
async function pageText(pdf: Uint8Array, i: number): Promise<string> {
  const doc = await PDFDocument.load(pdf);
  const node = doc.getPage(i).node;
  const c = node.Contents();
  const streams = c instanceof PDFArray ? c.asArray().map((r) => doc.context.lookup(r as PDFRef)) : [c];
  let ops = '';
  for (const s of streams) {
    if (!(s instanceof PDFRawStream)) continue;
    const raw = s.getContents();
    const bytes = s.dict.toString().includes('FlateDecode') ? await inflate(raw) : raw;
    ops += new TextDecoder('latin1').decode(bytes);
  }
  const winAnsi = new TextDecoder('windows-1252');
  return [...ops.matchAll(/<([0-9A-Fa-f]*)> Tj/g)].map((m) =>
    winAnsi.decode(new Uint8Array((m[1]!.match(/../g) ?? []).map((h) => parseInt(h, 16))))).join('\n');
}

async function valid(pdf: Uint8Array): Promise<number> {
  assertEquals(new TextDecoder().decode(pdf.slice(0, 5)), '%PDF-');
  const n = (await PDFDocument.load(pdf)).getPageCount();
  assert(n >= 1);
  return n;
}

Deno.test('pdfSafe keeps WinAnsi (smart quotes, dashes, €, Latin-1) and replaces the rest with ?', async () => {
  assertEquals(pdfSafe('“Hi” ‘you’ – — … € é ñ ß ·'), '“Hi” ‘you’ – — … € é ñ ß ·');
  assertEquals(pdfSafe('Plants 🌱 植物'), 'Plants ? ??');
  assertEquals(pdfSafe('👍🏽 ❤️'), '?? ?', 'a skin tone is its own code point; the emoji variation selector is dropped');
  assertEquals(pdfSafe('a\tb\u0000c​d'), 'a bcd', 'a tab is a space; control and zero-width characters go');
  // everything pdfSafe lets through, Helvetica can encode
  const all = Array.from({ length: 0x2200 }, (_, i) => String.fromCodePoint(i)).join('');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  font.encodeText(pdfSafe(all));
});

Deno.test('briefPdf: the header and the Markdown blocks', async () => {
  const md = '# Plant tracker\n\nA **calm** app for *your* plants.\n\n## Screens\n\n- Today\n- Plants\n\n1. Add a plant\n2. Water it\n\n---\n\nThe end.';
  const pdf = await briefPdf(md, META);
  assertEquals(await valid(pdf), 1);
  const t = await pageText(pdf, 0);
  assertStringIncludes(t, 'NinthWindow · Brief for order #1001');
  assertStringIncludes(t, 'For Ann · Tue 8 Dec 2026');
  for (const s of ['Plant tracker', 'calm', 'plants.', 'Screens', 'Today', 'Add a plant', '1.', 'The end.']) assertStringIncludes(t, s);
  assert(!t.includes('**') && !t.includes('# '), 'Markdown marks are not drawn');
});

Deno.test('briefPdf: emoji, CJK and smart quotes still build (Review Focus 3)', async () => {
  const pdf = await briefPdf('# 🌱 Plant app 植物\n\nIt’s “calm” — 日本語のテキスト 😀👍🏽 and more.\n\n- 中文 item', { ...META, firstName: '李' });
  await valid(pdf);
  const t = await pageText(pdf, 0);
  assertStringIncludes(t, '? Plant app ??');
  assertStringIncludes(t, 'It’s “calm” —');
  assertStringIncludes(t, 'For ? ·');
});

Deno.test('briefPdf: a 2 000-character line with no spaces wraps inside the page (Review Focus 3)', async () => {
  const pdf = await briefPdf(`Start ${'x'.repeat(2000)} end | a | b | c |`, META);
  await valid(pdf);
  const t = await pageText(pdf, 0);
  assertEquals((t.match(/x/g) ?? []).length, 2000, 'every character is drawn');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const line of t.split('\n')) assert(font.widthOfTextAtSize(line, 11) <= 504 + 0.01, 'no drawn run is wider than the text column');
});

Deno.test('briefPdf: a 40 000-character brief breaks across pages (Review Focus 3)', async () => {
  const para = 'Lorem ipsum dolor sit amet, **consectetur** adipiscing elit, sed do eiusmod tempor incididunt ut labore. ';
  let md = '';
  for (let i = 0; md.length < 40_000; i++) md += i % 10 === 0 ? `## Section ${i}\n\n` : `${para.repeat(3)}\n\n`;
  const pdf = await briefPdf(md, META);
  const pages = await valid(pdf);
  assert(pages >= 8, `expected many pages, got ${pages}`);
  assertStringIncludes(await pageText(pdf, pages - 1), 'Lorem');
});

Deno.test('briefPdf: an empty brief and no first name still give one page with the header', async () => {
  const pdf = await briefPdf('', { number: 7, firstName: null, date: 'Tue 8 Dec 2026' });
  assertEquals(await valid(pdf), 1);
  const t = await pageText(pdf, 0);
  assertStringIncludes(t, 'Brief for order #7');
  assert(!t.includes('For '));
});

Deno.test('briefPdf: the logo and order sit at the top, and every page has the footer with its page count', async () => {
  const para = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore. ';
  let md = '# Plant tracker\n\n';
  for (let i = 0; md.length < 12_000; i++) md += i % 6 === 0 ? `## Section ${i}\n\n` : `${para.repeat(3)}\n\n`;
  const pdf = await briefPdf(md, META);
  const pages = await valid(pdf);
  assert(pages >= 2);
  const first = await pageText(pdf, 0);
  for (const s of ['Ninth', 'Window', 'Brief · Order #1001']) assertStringIncludes(first, s);
  for (let i = 0; i < pages; i++) {
    const t = await pageText(pdf, i);
    assertStringIncludes(t, 'NinthWindow · Brief for order #1001');
    assertStringIncludes(t, `Page ${i + 1} of ${pages}`);
  }
});

const OFFER = offerCard({
  ...priceQuote({ claudeCents: 1500, hostingCents: 0, hours: 6, baseCents: 15000, baseHours: 5, rateCents: 2500, marginPct: 5, creditCents: 2400 }),
  kind: 'full', items: ['Sign-in on every phone', 'Lists shared with your group'],
}, '2026-12-18');

Deno.test('briefPdf: the Path 2 card after the brief, with its items, lines and finish date', async () => {
  const pdf = await briefPdf('# Plant tracker\n\nThe end.', { ...META, offer: OFFER });
  const t = await pageText(pdf, 0);
  for (const s of ['The full version', 'Sign-in on every phone', 'Lists shared with your group', 'Build, first 5 hours: $150.00',
    '1 extra hour at $25: $25.00', 'AI use: $15.00', 'Margin (5%): $9.50', 'Your $24 start, credited: -$24.00', 'Total: $176.00',
    'Doing it yourself', 'AI plan: about $20 a month', 'Estimated finish: Fri 18 Dec 2026']) assertStringIncludes(t, s);
  assert(t.indexOf('The end.') < t.indexOf('The full version'), 'the card comes after the brief');
  const none = await pageText(await briefPdf('# Plant tracker', META), 0);
  assert(!none.includes('The full version') && !none.includes('Total:'), 'no card without an offer');
});

Deno.test('pdfSafe draws the minus sign as a hyphen', () => {
  assertEquals(pdfSafe('−$24.00'), '-$24.00');
});
