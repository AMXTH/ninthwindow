// In-tree copy of packages/shared/src/markdown.ts (edge functions bundle only this folder). markdown.test.ts checks for drift.
/** A run of text with optional emphasis. Always rendered as text, never as HTML. */
export type MdInline = { text: string; bold?: boolean; italic?: boolean };

export type MdBlock =
  | { t: 'h'; level: 1 | 2 | 3; inl: MdInline[] }
  | { t: 'p'; inl: MdInline[] }
  | { t: 'ul' | 'ol'; items: MdInline[][] }
  | { t: 'hr' };

export const MAX_BRIEF_CHARS = 60000;

/** Inline pass: **bold**, *italic*, _italic_. An opener with no closer stays as literal text. */
export function parseInline(s: string): MdInline[] {
  const out: MdInline[] = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push({ text: buf });
    buf = '';
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '*' && s[i + 1] === '*') {
      const end = s.indexOf('**', i + 2);
      if (end > i + 2) {
        flush();
        out.push({ text: s.slice(i + 2, end), bold: true });
        i = end + 2;
        continue;
      }
    } else if (c === '*' || (c === '_' && !/[A-Za-z0-9]/.test(s[i - 1] ?? ''))) {
      const end = s.indexOf(c, i + 1);
      if (end > i + 1 && s[end + 1] !== c) {
        flush();
        out.push({ text: s.slice(i + 1, end), italic: true });
        i = end + 1;
        continue;
      }
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}

/**
 * A safe Markdown subset as pure data: #..### headings, paragraphs, -/*, 1. lists, --- rules, bold and italic.
 * Everything else (raw HTML, links, images) stays literal text. Input is cut at MAX_BRIEF_CHARS.
 */
export function parseMarkdown(src: string): MdBlock[] {
  const lines = src.slice(0, MAX_BRIEF_CHARS).split(/\r\n|\r|\n/);
  const blocks: MdBlock[] = [];
  let para: string[] = [];
  const endPara = () => {
    if (para.length) blocks.push({ t: 'p', inl: parseInline(para.join(' ')) });
    para = [];
  };
  for (const raw of lines) {
    const line = raw.trim();
    let m: RegExpMatchArray | null;
    if (!line) {
      endPara();
    } else if ((m = line.match(/^(#{1,3})\s+(.+)$/))) {
      endPara();
      blocks.push({ t: 'h', level: (m[1] ?? '#').length as 1 | 2 | 3, inl: parseInline(m[2] ?? '') });
    } else if (/^---+$/.test(line)) {
      endPara();
      blocks.push({ t: 'hr' });
    } else if ((m = line.match(/^(?:([-*])|\d+\.)\s+(.+)$/))) {
      endPara();
      const t = m[1] ? 'ul' : 'ol';
      const last = blocks[blocks.length - 1];
      const item = parseInline(m[2] ?? '');
      if (last && last.t === t) last.items.push(item);
      else blocks.push({ t, items: [item] });
    } else {
      para.push(line);
    }
  }
  endPara();
  return blocks;
}
