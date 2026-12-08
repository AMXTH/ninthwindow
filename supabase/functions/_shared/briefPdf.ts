import { PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from 'npm:pdf-lib@1.17.1';
import { type MdInline, parseMarkdown } from './markdown.ts';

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
  for (const ch of s.replace(/\t/g, ' ').replace(INVISIBLE, '')) {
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

type Fonts = { regular: PDFFont; bold: PDFFont; italic: PDFFont; boldItalic: PDFFont };
type Token = { text: string; font: PDFFont; space: boolean };
type Run = { text: string; font: PDFFont; x: number };

/** A pasted brief as a simple PDF: header, headings, paragraphs, lists and rules, word-wrapped across pages. */
export async function briefPdf(md: string, meta: { number: number; firstName: string | null; date: string }): Promise<Uint8Array> {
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
    if (y - h < M) {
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

  // Header
  page.drawText(pdfSafe(`NinthWindow · Brief for order #${meta.number}`), { x: M, y: y - 12, size: 12, font: f.bold, color: INK });
  y -= 12;
  const sub = [meta.firstName ? `For ${meta.firstName}` : '', meta.date].filter(Boolean).join(' · ');
  if (sub) {
    page.drawText(pdfSafe(sub), { x: M, y: y - 14, size: 9, font: f.regular, color: MUTED });
    y -= 14;
  }
  gapBelow(6);
  rule();
  gapBelow(6);

  const SIZES = { 1: 18, 2: 15, 3: 13 } as const;
  for (const b of parseMarkdown(md)) {
    if (b.t === 'h') {
      gapBelow(6);
      paragraph(tokens(b.inl, true), SIZES[b.level]);
      gapBelow(4);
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
  return await doc.save();
}
