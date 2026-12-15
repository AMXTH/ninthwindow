import { PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from 'npm:pdf-lib@1.17.1';
import { type MdInline, parseMarkdown } from './markdown.ts';
import type { OfferCard } from './offer.ts';

/** The characters of WinAnsiEncoding above ASCII that are not Latin-1 (its 0x80-0x9F range). */
const WIN_ANSI_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'.split('').map((c) => c.codePointAt(0)!));
/** Dropped, not replaced: they draw nothing (zero-width spaces and joiners, variation selectors, BOM). */
const INVISIBLE = /[​-‏⁠︀-️﻿]/g;

/**
 * Text the standard PDF fonts can draw (WinAnsiEncoding): a tab becomes a space, control and invisible characters go,
 * and any other character outside WinAnsi (emoji, CJK, ...) becomes `?`, one per code point. Only the PDF copy is
 * affected: the client's page shows the brief from the original text.
 */
export function pdfSafe(s: string): string {
  let out = '';
  // the quote's credit line uses a true minus sign, which WinAnsi lacks: a hyphen draws it
  for (const ch of s.replace(/\t/g, ' ').replace(/\u2212/g, '-').replace(INVISIBLE, '')) {
    const c = ch.codePointAt(0)!;
    if ((c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || WIN_ANSI_EXTRA.has(c)) out += ch;
    else if (c >= 0x20 && !(c >= 0x7f && c <= 0x9f)) out += '?';
  }
  return out;
}

const W = 612; // Letter
const H = 792;
const M = 54;
const COL = W - 2 * M;
const INK = rgb(0.08, 0.08, 0.09);
const MUTED = rgb(0.36, 0.38, 0.41);
/** The house mint (#3ccf9a) and the soft panel grey (#f4f5f7), as on the order page and in the emails. */
const MINT = rgb(0.235, 0.812, 0.604);
const PANEL = rgb(0.957, 0.961, 0.969);
const FOOT = 34; // footer band height

/** The NinthWindow cube (apps/client/public/icons/cube-line.svg), as paths in its 20..180 viewBox. */
const CUBE_FACE = 'M141.8 74.3 158.2 65v67.9l-16.4 9.4z';
const CUBE_LINES = ['M100 30 160 64v70l-60 34-60-34V64z', 'M40 64 100 98 160 64M100 98v70'];
const CUBE_FINS = 'M60 75.3 120 41.3M80 86.7 140 52.7M60 75.3v70M80 86.7v70M120 86.7v70M140 75.3v70';

/** Draws the cube with its top-left corner at (x, top), `size` points wide. */
function drawCube(page: PDFPage, x: number, top: number, size: number) {
  const scale = size / 160;
  const at = { x: x - 20 * scale, y: top + 20 * scale, scale };
  page.drawSvgPath(CUBE_FACE, { ...at, color: MINT });
  for (const d of CUBE_LINES) page.drawSvgPath(d, { ...at, borderColor: INK, borderWidth: 4.5 });
  page.drawSvgPath(CUBE_FINS, { ...at, borderColor: INK, borderWidth: 3.375 });
}

/** The wordmark: the cube, then "Ninth" bold and "Window" regular, baseline at y. Returns its width. */
function drawWordmark(page: PDFPage, f: { bold: PDFFont; regular: PDFFont }, x: number, y: number, size: number): number {
  const cube = size * 1.5;
  drawCube(page, x, y + size * 1.05, cube);
  const tx = x + cube + size * 0.4;
  page.drawText('Ninth', { x: tx, y, size, font: f.bold, color: INK });
  const nw = f.bold.widthOfTextAtSize('Ninth', size);
  page.drawText('Window', { x: tx + nw, y, size, font: f.regular, color: INK });
  return cube + size * 0.4 + nw + f.regular.widthOfTextAtSize('Window', size);
}

type Fonts = { regular: PDFFont; bold: PDFFont; italic: PDFFont; boldItalic: PDFFont };
type Token = { text: string; font: PDFFont; space: boolean };
type Run = { text: string; font: PDFFont; x: number };

/**
 * The client's brief as a PDF in the house look: the NinthWindow logo and a mint rule at the top, headings with a mint
 * mark, and a footer with the logo, the order number and the page count on every page. Word-wrapped across pages.
 * With an offer (Plan 4a), the Path 2 card follows the brief: its title, its items, then its lines.
 */
export async function briefPdf(
  md: string, meta: { number: number; firstName: string | null; date: string; offer?: OfferCard | null },
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`NinthWindow brief, order #${meta.number}`);
  doc.setProducer('NinthWindow');
  doc.setCreator('NinthWindow');
  const f: Fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    italic: await doc.embedFont(StandardFonts.HelveticaOblique),
    boldItalic: await doc.embedFont(StandardFonts.HelveticaBoldOblique),
  };

  let page: PDFPage = doc.addPage([W, H]);
  let y = H - M;
  const room = (h: number) => {
    if (y - h < M + FOOT) {
      page = doc.addPage([W, H]);
      y = H - M;
    }
  };
  const drawLine = (runs: Run[], size: number, lead: number, indent: number) => {
    room(lead);
    y -= lead;
    for (const r of runs) page.drawText(r.text, { x: M + indent + r.x, y, size, font: r.font, color: INK });
  };

  /** Word wrap; a word wider than the column is cut by characters. Neighbouring words in one font share a run. */
  const paragraph = (tokens: Token[], size: number, indent = 0, first?: { text: string; width: number }) => {
    const width = COL - indent;
    const lead = size * 1.4;
    const space = (font: PDFFont) => font.widthOfTextAtSize(' ', size);
    let runs: Run[] = first ? [{ text: first.text, font: f.regular, x: -first.width }] : [];
    let x = 0;
    let empty = true;
    const flush = () => {
      drawLine(runs, size, lead, indent);
      runs = [];
      x = 0;
      empty = true;
    };
    const put = (text: string, font: PDFFont, gap: boolean) => {
      const sp = gap && !empty ? space(font) : 0;
      const last = runs[runs.length - 1];
      if (last && last.font === font && !empty) last.text += (sp ? ' ' : '') + text;
      else runs.push({ text: (sp ? ' ' : '') + text, font, x });
      x += sp + font.widthOfTextAtSize(text, size);
      empty = false;
    };
    for (const t of tokens) {
      const w = t.font.widthOfTextAtSize(t.text, size);
      const sp = t.space && !empty ? space(t.font) : 0;
      if (x + sp + w <= width) {
        put(t.text, t.font, t.space);
        continue;
      }
      if (!empty) flush();
      if (w <= width) {
        put(t.text, t.font, false);
        continue;
      }
      let chunk = '';
      let cw = 0;
      for (const ch of t.text) {
        const chw = t.font.widthOfTextAtSize(ch, size);
        if (cw + chw > width && chunk) {
          put(chunk, t.font, false);
          flush();
          chunk = '';
          cw = 0;
        }
        chunk += ch;
        cw += chw;
      }
      if (chunk) put(chunk, t.font, false);
    }
    if (!empty || first) flush();
  };

  const tokens = (inl: MdInline[], bold = false): Token[] => {
    const out: Token[] = [];
    let gap = false;
    for (const r of inl) {
      const b = bold || !!r.bold;
      const font = b && r.italic ? f.boldItalic : b ? f.bold : r.italic ? f.italic : f.regular;
      for (const part of pdfSafe(r.text).split(/( +)/)) {
        if (!part) continue;
        if (part.trim() === '') gap = true;
        else {
          out.push({ text: part, font, space: gap });
          gap = false;
        }
      }
    }
    return out;
  };
  const gapBelow = (h: number) => {
    y -= h;
  };
  const rule = () => {
    room(12);
    y -= 6;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.5, color: MUTED });
    y -= 6;
  };

  // Header: the logo on the left, the order on the right, a mint rule under both
  const top = y - 16;
  drawWordmark(page, f, M, top, 16);
  const label = pdfSafe(`Brief · Order #${meta.number}`);
  page.drawText(label, { x: W - M - f.bold.widthOfTextAtSize(label, 11), y: top + 4, size: 11, font: f.bold, color: INK });
  const sub = pdfSafe([meta.firstName ? `For ${meta.firstName}` : '', meta.date].filter(Boolean).join(' · '));
  if (sub) page.drawText(sub, { x: W - M - f.regular.widthOfTextAtSize(sub, 9), y: top - 9, size: 9, font: f.regular, color: MUTED });
  y = top - 22;
  page.drawRectangle({ x: M, y, width: COL, height: 2.5, color: MINT });
  gapBelow(18);

  const SIZES = { 1: 18, 2: 15, 3: 13 } as const;
  for (const b of parseMarkdown(md)) {
    if (b.t === 'h') {
      gapBelow(b.level === 1 ? 6 : 10);
      room(SIZES[b.level] * 1.4 + 24); // a heading never sits alone at the foot of a page
      if (b.level === 2) {
        // a mint mark beside each section heading, like the cards' title bar
        page.drawRectangle({ x: M - 12, y: y - SIZES[2] * 1.4 - 2, width: 4, height: SIZES[2] * 0.95, color: MINT });
      }
      paragraph(tokens(b.inl, true), SIZES[b.level]);
      gapBelow(b.level === 1 ? 8 : 4);
    } else if (b.t === 'p') {
      paragraph(tokens(b.inl), 11);
      gapBelow(7);
    } else if (b.t === 'hr') {
      rule();
      gapBelow(4);
    } else {
      b.items.forEach((item, i) => {
        const mark = b.t === 'ul' ? '•' : `${i + 1}.`;
        paragraph(tokens(item), 11, 18, { text: mark, width: 14 });
        gapBelow(2);
      });
      gapBelow(5);
    }
  }
  if (meta.offer) {
    // The Path 2 card: a heading with the mint mark, the items as a list, then the quote lines
    const plain = (text: string, bold = false): Token[] => tokens([{ text, bold }]);
    gapBelow(10);
    rule();
    gapBelow(6);
    room(SIZES[2] * 1.4 + 24);
    page.drawRectangle({ x: M - 12, y: y - SIZES[2] * 1.4 - 2, width: 4, height: SIZES[2] * 0.95, color: MINT });
    paragraph(plain(meta.offer.title, true), SIZES[2]);
    gapBelow(4);
    for (const item of meta.offer.items) {
      const inl = parseMarkdown(item).flatMap((b) => (b.t === 'p' || b.t === 'h' ? b.inl : []));
      paragraph(tokens(inl.length ? inl : [{ text: item }]), 11, 18, { text: '•', width: 14 });
      gapBelow(2);
    }
    if (meta.offer.items.length) gapBelow(5);
    for (const line of meta.offer.lines) {
      paragraph(plain(line, line.startsWith('Total:')), 11);
      gapBelow(3);
    }
  }
  // Footer on every page: a small logo, the order number, and the page count
  const pages = doc.getPages();
  pages.forEach((pg, i) => {
    pg.drawRectangle({ x: 0, y: 0, width: W, height: FOOT, color: PANEL });
    drawCube(pg, M, 24, 14);
    pg.drawText(pdfSafe(`NinthWindow · Brief for order #${meta.number}`), { x: M + 20, y: 13, size: 8.5, font: f.regular, color: MUTED });
    const n = `Page ${i + 1} of ${pages.length}`;
    pg.drawText(n, { x: W - M - f.regular.widthOfTextAtSize(n, 8.5), y: 13, size: 8.5, font: f.regular, color: MUTED });
  });
  return await doc.save();
}
