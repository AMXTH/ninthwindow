import {
  type Color, PDFDocument, type PDFFont, type PDFPage, popGraphicsState, pushGraphicsState, rgb, setCharacterSpacing,
  StandardFonts,
} from 'npm:pdf-lib@1.17.1';
import { pdfSafe } from './briefPdf.ts';
import { drawLogo, logoWidth } from './logoPdf.ts';
import type { MockupTheme } from './mockup.ts';
import { type OfferCard, START_CREDIT_CENTS } from './offer.ts';

/**
 * Page 6 of the designed brief, "Your options" (plan 2026-12-16-brief-mockups, Task M5): added at send time from the
 * live quote and joined onto the robot's pages 1-5 (designedPdf). It is drawn to belong with them: the theme's
 * background, the NinthWindow logo top-left (as on the cover) with the numbered page header "06 Your options" in the
 * accent colour, the options as cards on the theme's surface, and the robot's footer ("Design brief", 6).
 *
 * The options and their words are the order page's (apps/client/src/screens/OrderPaths.tsx, BriefPaths), in its
 * order: a full-version quote first, then the $39 version; otherwise the $39 version, then a recommended quote with
 * "Our pick"; then No thanks. The quoted card's words come from offerCard (its title, items and lines: the money lines,
 * the do-it-yourself box and the estimated finish). Every text goes through pdfSafe (Helvetica draws WinAnsi only).
 */

const W = 612; // Letter, as the robot's pages
const H = 792;
const SIDE = 42; // the robot's 56 CSS px
const CARD_W = W - 2 * SIDE;
const FOOT_Y = 26; // footer text baseline
const FOOT_RULE = 41;
const CARDS_FLOOR = FOOT_RULE + 16;
/** The quoted card shows at most this many items; the rest are counted on a last line ("+N more on your order page"). */
export const PAGE_ITEMS = 8;

type Fonts = { regular: PDFFont; bold: PDFFont };
type Palette = { bg: Color; surface: Color; text: Color; muted: Color; accent: Color; onAccent: Color; line: Color; tag: Color; box: Color };

/** #rrggbb as channels 0..1. */
const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
const toRgb = (c: [number, number, number]) => rgb(c[0], c[1], c[2]);
/** a mixed toward b by t (0: a, 1: b), as CSS color-mix in srgb. */
const mix = (a: string, b: string, t: number) => {
  const x = channels(a);
  const y = channels(b);
  return toRgb([0, 1, 2].map((i) => x[i]! * (1 - t) + y[i]! * t) as [number, number, number]);
};
function lum(hex: string): number {
  const ch = channels(hex).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}
const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
};
/** Ink on a colour: near-black or white, whichever reads better (the robot's inkOn). */
const inkOn = (hex: string) => (contrast(hex, '#141518') >= contrast(hex, '#ffffff') ? '#141518' : '#ffffff');

function palette(t: MockupTheme): Palette {
  return {
    bg: toRgb(channels(t.bg)), surface: toRgb(channels(t.surface)), text: toRgb(channels(t.text)), muted: toRgb(channels(t.muted)),
    accent: toRgb(channels(t.accent)), onAccent: toRgb(channels(inkOn(t.accent))),
    line: mix(t.surface, t.text, 0.12), tag: mix(t.surface, t.text, 0.1), box: mix(t.surface, t.bg, 0.7),
  };
}

/** A rounded rectangle, bottom-left (x, y). */
function roundRect(page: PDFPage, x: number, y: number, w: number, h: number, r: number,
  o: { color?: Color; opacity?: number; borderColor?: Color; borderWidth?: number }) {
  const k = r * 0.5523;
  // drawn in SVG coordinates (y down) from the top-left corner
  const d = `M${r} 0H${w - r}C${w - r + k} 0 ${w} ${r - k} ${w} ${r}V${h - r}C${w} ${h - r + k} ${w - r + k} ${h} ${w - r} ${h}`
    + `H${r}C${r - k} ${h} 0 ${h - r + k} 0 ${h - r}V${r}C0 ${r - k} ${r - k} 0 ${r} 0Z`;
  page.drawSvgPath(d, { x, y: y + h, ...o });
}

/** A card on the surface with the robot's soft shadow. */
function cardShape(page: PDFPage, p: Palette, x: number, y: number, w: number, h: number, r: number, border?: Color) {
  const black = rgb(0, 0, 0);
  roundRect(page, x, y - 4, w, h, r, { color: black, opacity: 0.025 });
  roundRect(page, x, y - 2, w, h, r, { color: black, opacity: 0.035 });
  roundRect(page, x, y - 0.75, w, h, r, { color: black, opacity: 0.05 });
  roundRect(page, x, y, w, h, r, { color: p.surface, ...(border ? { borderColor: border, borderWidth: 1.5 } : {}) });
}

/** Text with letter spacing (the robot's uppercase labels). Returns its width. */
function spaced(page: PDFPage, s: string, x: number, y: number, size: number, font: PDFFont, color: Color, tracking: number): number {
  page.pushOperators(pushGraphicsState(), setCharacterSpacing(tracking));
  page.drawText(s, { x, y, size, font, color });
  page.pushOperators(setCharacterSpacing(0), popGraphicsState());
  return spacedWidth(s, size, font, tracking);
}
const spacedWidth = (s: string, size: number, font: PDFFont, tracking: number) => font.widthOfTextAtSize(s, size) + tracking * [...s].length;

type Run = { text: string; font: PDFFont };
type Line = { text: string; font: PDFFont; x: number }[];

/** Word wrap of runs to a width; a word wider than the width is cut by characters. At most maxLines lines (the last
 * ends with an ellipsis when text was left over). */
function wrap(runs: Run[], size: number, width: number, maxLines = Infinity): Line[] {
  const lines: Line[] = [];
  let line: Line = [];
  let x = 0;
  let cut = false;
  const push = (text: string, font: PDFFont, gap: boolean) => {
    const sp = gap && line.length ? font.widthOfTextAtSize(' ', size) : 0;
    const last = line[line.length - 1];
    if (last && last.font === font) last.text += (sp ? ' ' : '') + text;
    else line.push({ text: (sp ? ' ' : '') + text, font, x });
    x += sp + font.widthOfTextAtSize(text, size);
  };
  const flush = () => {
    if (lines.length >= maxLines) {
      cut = true;
      return;
    }
    lines.push(line);
    line = [];
    x = 0;
  };
  // a space joins two words only where the text has one (a bold name then ": reason" stays joined)
  const words: { word: string; font: PDFFont; gap: boolean }[] = [];
  let gap = false;
  for (const r of runs) {
    for (const part of pdfSafe(r.text).split(/( +)/)) {
      if (part === '') continue;
      if (part.trim() === '') gap = true;
      else {
        words.push({ word: part, font: r.font, gap });
        gap = false;
      }
    }
  }
  for (const { word, font, gap: spaceBefore } of words) {
    if (cut) break;
    const w = font.widthOfTextAtSize(word, size);
    const sp = line.length && spaceBefore ? font.widthOfTextAtSize(' ', size) : 0;
    if (x + sp + w <= width) {
      push(word, font, spaceBefore);
      continue;
    }
    if (line.length) flush();
    if (cut) break;
    if (w <= width) {
      push(word, font, false);
      continue;
    }
    let chunk = '';
    for (const ch of word) {
      if (font.widthOfTextAtSize(chunk + ch, size) > width && chunk) {
        push(chunk, font, false);
        flush();
        if (cut) break;
        chunk = '';
      }
      chunk += ch;
    }
    if (chunk && !cut) push(chunk, font, false);
  }
  if (line.length && !cut) flush();
  if (cut && lines.length) {
    // the last line kept ends with an ellipsis, fitted to the width
    const last = lines[lines.length - 1]!;
    const tail = last[last.length - 1]!;
    const lineW = () => tail.x + tail.font.widthOfTextAtSize(tail.text, size);
    tail.text = tail.text.replace(/ +$/, '');
    while (tail.text.length > 1 && lineW() + tail.font.widthOfTextAtSize('...', size) > width) tail.text = tail.text.slice(0, -1);
    tail.text += '...';
  }
  return lines;
}

/** "**bold**" in an item (the draft's suggestions use it), as runs. */
function rich(s: string, f: Fonts): Run[] {
  return s.split(/\*\*(.+?)\*\*/g).map((t, i) => ({ text: t, font: i % 2 ? f.bold : f.regular })).filter((r) => r.text !== '');
}

/** Whole dollars, as the order page's buttons say them ($269). */
const whole = (cents: number) => `$${Math.round(cents / 100)}`;
/** "$149.00" -> "$149"; "$12.50" stays. */
const wholeIfRound = (amount: string) => amount.replace(/\.00$/, '');
/** A quote line "Label: $x.xx" as its label and amount (split at the last ": "), as the order page does. */
function splitLine(line: string): [string, string] {
  const at = line.lastIndexOf(': ');
  return at < 0 ? [line, ''] : [line.slice(0, at), line.slice(at + 2)];
}
const WORDS = ['no', 'one', 'two', 'three', 'four', 'five'];

/** The quoted card's parts, read back from offerCard's lines (quote lines, "Doing it yourself:", the do-it-yourself
 * lines, "Estimated finish: ..."). */
type Quoted = {
  kind: 'full' | 'recommended'; title: string; items: string[]; money: [string, string][]; total: string | null; diy: string[];
  finish: string | null;
};
function quoted(c: OfferCard): Quoted {
  const at = c.lines.indexOf('Doing it yourself:');
  const money = at < 0 ? c.lines : c.lines.slice(0, at);
  const rest = at < 0 ? [] : c.lines.slice(at + 1);
  const finishLine = rest.find((l) => l.startsWith('Estimated finish: '));
  const totalLine = money.find((l) => l.startsWith('Total:'));
  const total = totalLine?.match(/\$[\d,]+(?:\.\d\d)?/)?.[0];
  return {
    kind: c.title === 'The recommended version' ? 'recommended' : 'full', title: c.title, items: c.items,
    money: money.filter((l) => !l.startsWith('Total:')).map(splitLine),
    total: total ? wholeIfRound(total) : null,
    diy: rest.filter((l) => l !== finishLine), finish: finishLine ? finishLine.slice('Estimated finish: '.length) : null,
  };
}

/** One option card: its height for a layout scale, and a draw at a top edge. */
type Block = { height: number; draw: (top: number) => void };

function layout(page: PDFPage, f: Fonts, p: Palette, c: Quoted | null, hold: string, s: number, itemLines: number): Block[] {
  const pad = 16 * s;
  const inner = CARD_W - 2 * pad;
  const gutter = 20 * s;
  const rightW = Math.round(inner * 0.42);
  const leftW = inner - rightW - gutter;
  const radius = 15;

  type Piece = { h: number; draw: (x: number, top: number) => void };
  const gap = (h: number): Piece => ({ h, draw: () => {} });
  const para = (runs: Run[], size: number, width: number, color: Color, lead = 1.38, max = Infinity): Piece => {
    const lines = wrap(runs, size, width, max);
    const lh = size * lead;
    return {
      h: lines.length * lh,
      draw: (x, top) => lines.forEach((ln, i) => {
        const y = top - size * 0.95 - i * lh;
        for (const r of ln) page.drawText(r.text, { x: x + r.x, y, size, font: r.font, color });
      }),
    };
  };
  const tags = (list: { text: string; fill: Color; ink: Color }[]): Piece => {
    const size = 7.5 * s;
    const h = size + 7 * s;
    return {
      h,
      draw: (x, top) => {
        let at = x;
        for (const t of list) {
          const label = pdfSafe(t.text.toUpperCase());
          const w = spacedWidth(label, size, f.bold, 0.75 * s) + 12 * s;
          roundRect(page, at, top - h, w, h, h / 2, { color: t.fill });
          spaced(page, label, at + 6 * s, top - h + 3.6 * s, size, f.bold, t.ink, 0.75 * s);
          at += w + 6 * s;
        }
      },
    };
  };
  const bullets = (items: string[], size: number, width: number): Piece => {
    const lead = size * 1.4;
    const rows = items.map((i) => wrap(rich(i, f), size, width - 14 * s, itemLines));
    const each = 3 * s;
    return {
      h: rows.reduce((a, r) => a + r.length * lead + each, 0) - (rows.length ? each : 0),
      draw: (x, top) => {
        let y = top;
        for (const r of rows) {
          page.drawCircle({ x: x + 3.5 * s, y: y - size * 0.62, size: 2.6 * s, color: p.accent });
          r.forEach((ln, i) => {
            for (const run of ln) page.drawText(run.text, { x: x + 14 * s + run.x, y: y - size * 0.95 - i * lead, size, font: run.font, color: p.text });
          });
          y -= r.length * lead + each;
        }
      },
    };
  };
  /** The big price and its words beside it (wrapped under it when they do not fit). */
  const price = (amount: string, words: string, width: number, color: Color): Piece => {
    const size = 24 * s;
    const a = pdfSafe(amount);
    const aw = f.bold.widthOfTextAtSize(a, size);
    const small = 9.5 * s;
    const rest = wrap([{ text: words, font: f.regular }], small, Math.max(40, width - aw - 8 * s));
    const h = Math.max(size * 0.95, rest.length * small * 1.3 + 4 * s);
    return {
      h,
      draw: (x, top) => {
        page.drawText(a, { x, y: top - size * 0.78, size, font: f.bold, color });
        rest.forEach((ln, i) => {
          for (const r of ln) page.drawText(r.text, { x: x + aw + 8 * s + r.x, y: top - size * 0.78 - i * small * 1.3, size: small, font: r.font, color: p.muted });
        });
      },
    };
  };
  const label = (text: string): Piece => ({
    h: 8 * s,
    draw: (x, top) => void spaced(page, pdfSafe(text.toUpperCase()).slice(0, 60), x, top - 7 * s, 7 * s, f.bold, p.muted, 0.9 * s),
  });
  const money = (rows: [string, string][], total: string | null, width: number): Piece => {
    const size = 8.5 * s;
    const lead = size * 1.32;
    const all: { label: Line[]; amount: string; bold: boolean }[] = [...rows, ...(total ? [['Total', total] as [string, string]] : [])]
      .map(([l, a], i, arr) => {
        const bold = !!total && i === arr.length - 1;
        const font = bold ? f.bold : f.regular;
        const am = pdfSafe(a);
        return { label: wrap([{ text: l, font }], size, width - font.widthOfTextAtSize(am, size) - 8 * s), amount: am, bold };
      });
    const rowPad = 3.2 * s;
    return {
      h: all.reduce((a, r) => a + r.label.length * lead + 2 * rowPad, 0),
      draw: (x, top) => {
        let y = top;
        all.forEach((r, i) => {
          if (i > 0) page.drawLine({ start: { x, y }, end: { x: x + width, y }, thickness: r.bold ? 0.9 : 0.5, color: r.bold ? p.text : p.line });
          const font = r.bold ? f.bold : f.regular;
          r.label.forEach((ln, j) => {
            for (const run of ln) page.drawText(run.text, { x: x + run.x, y: y - rowPad - size * 0.95 - j * lead, size, font: run.font, color: p.text });
          });
          page.drawText(r.amount, { x: x + width - font.widthOfTextAtSize(r.amount, size), y: y - rowPad - size * 0.95, size, font, color: p.text });
          y -= r.label.length * lead + 2 * rowPad;
        });
      },
    };
  };
  const diyBox = (lines: string[], width: number): Piece => {
    const bp = 9 * s;
    const head = para([{ text: 'Doing it yourself', font: f.bold }], 8.5 * s, width - 2 * bp, p.text);
    const rows = lines.map((l) => para([{ text: l, font: f.regular }], 8 * s, width - 2 * bp, p.text, 1.32));
    const each = 2.5 * s;
    const h = 2 * bp + head.h + 4 * s + rows.reduce((a, r) => a + r.h + each, 0) - (rows.length ? each : 0);
    return {
      h,
      draw: (x, top) => {
        roundRect(page, x, top - h, width, h, 9, { color: p.box, borderColor: p.line, borderWidth: 0.6 });
        head.draw(x + bp, top - bp);
        let y = top - bp - head.h - 4 * s;
        for (const r of rows) {
          r.draw(x + bp, y);
          y -= r.h + each;
        }
      },
    };
  };
  const stack = (pieces: Piece[]): Piece => ({
    h: pieces.reduce((a, q) => a + q.h, 0),
    draw: (x, top) => {
      let y = top;
      for (const q of pieces) {
        q.draw(x, y);
        y -= q.h;
      }
    },
  });
  const twoCol = (left: Piece, right: Piece, border?: Color): Block => {
    const height = Math.max(left.h, right.h) + 2 * pad;
    return {
      height,
      draw: (top) => {
        cardShape(page, p, SIDE, top - height, CARD_W, height, radius, border);
        left.draw(SIDE + pad, top - pad);
        right.draw(SIDE + pad + leftW + gutter, top - pad);
      },
    };
  };
  const titleSize = 15 * s;
  const lede = 10 * s;

  const basic = twoCol(
    stack([
      tags([{ text: 'Ready in days', fill: p.tag, ink: p.text }]), gap(8 * s),
      para([{ text: 'The $39 version', font: f.bold }], titleSize, leftW, p.text, 1.2), gap(4 * s),
      para([{ text: c?.kind === 'recommended' ? 'Everything in your brief, working on your phone.'
        : 'The main job, working on your phone. You keep improving it with your own AI.', font: f.regular }], lede, leftW, p.muted), gap(7 * s),
      bullets(['Phone only, one person', 'Notes you can speak, ready to send to your AI', "We fix it once if something's broken"], 9.5 * s, leftW),
    ]),
    stack([price(hold, 'more, held on your card', rightW, p.text)]),
  );

  const blocks: Block[] = [];
  let quotedBlock: Block | null = null;
  if (c) {
    const n = c.items.length;
    const lines = [
      'Half to start, half at the halfway check',
      ...(c.finish ? [`Estimated finish ${c.finish}`] : []),
    ];
    quotedBlock = twoCol(
      stack([
        tags([
          ...(c.kind === 'recommended' ? [{ text: 'Our pick', fill: p.accent, ink: p.onAccent }] : []),
          { text: c.kind === 'recommended' ? 'Your app, plus our ideas' : 'Everything you asked for', fill: p.tag, ink: p.text },
        ]), gap(8 * s),
        para([{ text: c.title, font: f.bold }], titleSize, leftW, p.text, 1.2), gap(4 * s),
        para([{
          text: c.kind === 'recommended'
            ? `Your brief, plus ${WORDS[n] ?? n} ${n === 1 ? 'thing' : 'things'} we think would make it great:`
            : 'Your whole idea, finished by us.', font: f.regular,
        }], lede, leftW, p.muted), gap(7 * s),
        ...(n ? [bullets(c.items.slice(0, PAGE_ITEMS), 9.5 * s, leftW)] : []),
        ...(n > PAGE_ITEMS
          ? [gap(4 * s), para([{ text: `+${n - PAGE_ITEMS} more on your order page`, font: f.regular }], 9 * s, leftW, p.muted)]
          : []),
      ]),
      stack([
        ...(c.total ? [price(c.total, `after your ${hold} credit`, rightW, p.text), gap(5 * s)] : []),
        para(lines.map((l, i) => ({ text: (i ? ' · ' : '') + l, font: f.regular })), 8.5 * s, rightW, p.muted, 1.32), gap(10 * s),
        label('Where the money goes'), gap(4 * s),
        money(c.money, c.total, rightW), gap(9 * s),
        ...(c.diy.length ? [diyBox(c.diy, rightW)] : []),
      ]),
      c.kind === 'recommended' ? p.accent : undefined,
    );
  }
  if (quotedBlock && c?.kind === 'full') blocks.push(quotedBlock, basic);
  else blocks.push(basic, ...(quotedBlock ? [quotedBlock] : []));
  blocks.push(twoCol(
    stack([
      para([{ text: "No thanks, I'll keep my brief", font: f.bold }], 12.5 * s, leftW, p.text, 1.2), gap(4 * s),
      para([{ text: `Your ${hold} hold is released. The brief is yours either way.`, font: f.regular }], lede, leftW, p.muted),
    ]),
    stack([price('$0', 'more', rightW, p.text)]),
  ));
  return blocks;
}

/**
 * Page 6, "Your options", as a one-page PDF (Letter) in the theme's colours: the $39 version, the quoted version
 * ("Our pick" when recommended) when the brief carries one, and No thanks, each with its price, and the quoted version's
 * do-it-yourself box. `holdCents` is the order's hold (the $39 version's "more, held on your card"); the $24 by default.
 * The cards shrink together (and long items are cut at a line) so the page is always one page; the quoted card shows at
 * most 8 items (PAGE_ITEMS), then "+N more on your order page". Throws options_page_overflow when even the smallest
 * level does not fit (the send then goes as the plain PDF).
 */
export async function optionsPage(card: OfferCard | null, theme: MockupTheme, holdCents: number = START_CREDIT_CENTS, pageNo = 6): Promise<Uint8Array> {
  const num = String(pageNo).padStart(2, '0');
  const doc = await PDFDocument.create();
  doc.setTitle('Your options');
  doc.setProducer('NinthWindow');
  doc.setCreator('NinthWindow');
  const f: Fonts = { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
  const p = palette(theme);
  const page = doc.addPage([W, H]);
  page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: p.bg });

  // Header: the logo chip top-left (as on the cover), the "06 YOUR OPTIONS" page number on the right, the accent rule
  const chipTop = H - 27;
  const logoH = 21;
  const chipH = logoH + 16;
  const chipW = logoWidth(logoH) + 26;
  cardShape(page, { ...p, surface: rgb(1, 1, 1) }, SIDE, chipTop - chipH, chipW, chipH, 12);
  drawLogo(page, SIDE + 13, chipTop - 8, logoH);
  const mid = chipTop - chipH / 2;
  const labelText = 'YOUR OPTIONS';
  const lw = spacedWidth(labelText, 9, f.bold, 1.26);
  spaced(page, labelText, W - SIDE - lw, mid - 3.2, 9, f.bold, p.muted, 1.26);
  const numW = f.bold.widthOfTextAtSize(num, 9.75) + 12;
  const numX = W - SIDE - lw - 9 - numW;
  roundRect(page, numX, mid - 8.5, numW, 17, 6, { color: p.accent });
  page.drawText(num, { x: numX + 6, y: mid - 3.4, size: 9.75, font: f.bold, color: p.onAccent });
  const rule = chipTop - chipH - 12;
  page.drawRectangle({ x: SIDE, y: rule - 1.5, width: CARD_W, height: 1.5, color: p.accent });

  // Title and intro
  const titleY = rule - 24 - 22;
  page.drawText('Your options', { x: SIDE, y: titleY, size: 30, font: f.bold, color: p.text });
  const intro = card ? "Pick how you'd like it built on your order page. The brief is yours either way."
    : 'Pick on your order page. The brief is yours either way.';
  page.drawText(pdfSafe(intro), { x: SIDE, y: titleY - 26, size: 11.5, font: f.regular, color: p.muted });
  const cardsTop = titleY - 26 - 22;

  // Footer, as the robot's pages: a hairline, "DESIGN BRIEF" and the page number
  page.drawLine({ start: { x: SIDE, y: FOOT_RULE }, end: { x: W - SIDE, y: FOOT_RULE }, thickness: 0.75, color: mix(theme.bg, theme.text, 0.14) });
  spaced(page, 'DESIGN BRIEF', SIDE, FOOT_Y, 8.25, f.bold, p.muted, 0.5);
  page.drawText(String(pageNo), { x: W - SIDE - f.bold.widthOfTextAtSize(String(pageNo), 8.25), y: FOOT_Y, size: 8.25, font: f.bold, color: p.muted });

  // The cards: the largest scale whose stack fits above the footer (long items cut to fewer lines at the end)
  const q = card ? quoted(card) : null;
  const hold = whole(holdCents);
  const room = cardsTop - CARDS_FLOOR;
  const levels: [number, number][] = [[1, 6], [0.94, 6], [0.88, 4], [0.82, 3], [0.76, 2], [0.72, 1]];
  // layout() only measures: nothing is drawn until a level fits (or the last level is reached)
  let blocks: Block[] = [];
  let gapH = 0;
  let fits = false;
  for (const [s, lines] of levels) {
    blocks = layout(page, f, p, q, hold, s, lines);
    gapH = 11 * s;
    const total = blocks.reduce((a, b) => a + b.height, 0) + gapH * (blocks.length - 1);
    if (total <= room) {
      fits = true;
      break;
    }
  }
  if (!fits) throw new Error('options_page_overflow');
  let top = cardsTop;
  for (const b of blocks) {
    b.draw(top);
    top -= b.height + gapH;
  }
  return await doc.save({ useObjectStreams: false });
}

/**
 * The designed brief: the robot's pages (5, or 6 with "The full version" page) with the options page joined on (the robot's
 * document keeps its own title and metadata). `optionsFor(pageNo)` draws the options page for its number. With
 * `keepFull` false (no quote goes with this brief) a 6th robot page is taken out, so the brief never shows a version it
 * does not offer. Throws when the robot's PDF is not 5 or 6 pages or the options page is not one page. Returns the PDF
 * and whether the full-version page is in it.
 */
export async function designedPdf(robotPdf: Uint8Array, optionsFor: (pageNo: number) => Promise<Uint8Array>, keepFull = true):
  Promise<{ pdf: Uint8Array; full: boolean }> {
  // Edge CPU: no metadata rewrite on load, and no object streams on save (cheaper to write; the PDF is a little larger)
  const doc = await PDFDocument.load(robotPdf, { updateMetadata: false });
  const n = doc.getPageCount();
  if (n !== 5 && n !== 6) throw new Error('robot_pdf_pages');
  if (n === 6 && !keepFull) doc.removePage(5);
  const six = await PDFDocument.load(await optionsFor(doc.getPageCount() + 1), { updateMetadata: false });
  if (six.getPageCount() !== 1) throw new Error('options_page_pages');
  const [copied] = await doc.copyPages(six, [0]);
  doc.addPage(copied!);
  return { pdf: await doc.save({ useObjectStreams: false }), full: n === 6 && keepFull };
}
