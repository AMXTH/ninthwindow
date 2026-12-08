import { expect, test } from 'vitest';
import { MAX_BRIEF_CHARS, parseMarkdown } from './markdown.ts';

const plain = (text: string) => [{ text }];

test('empty input gives no blocks', () => {
  expect(parseMarkdown('')).toEqual([]);
  expect(parseMarkdown('  \n\n ')).toEqual([]);
});

test('headings level 1 to 3; four hashes stay a paragraph', () => {
  expect(parseMarkdown('# A\n## B\n### C')).toEqual([
    { t: 'h', level: 1, inl: plain('A') },
    { t: 'h', level: 2, inl: plain('B') },
    { t: 'h', level: 3, inl: plain('C') },
  ]);
  expect(parseMarkdown('#### D')).toEqual([{ t: 'p', inl: plain('#### D') }]);
});

test('paragraphs split on blank lines; lines in one paragraph are joined', () => {
  expect(parseMarkdown('one\ntwo\n\nthree')).toEqual([
    { t: 'p', inl: plain('one two') },
    { t: 'p', inl: plain('three') },
  ]);
});

test('unordered and ordered lists', () => {
  expect(parseMarkdown('- a\n* b\n\n1. c\n2. d')).toEqual([
    { t: 'ul', items: [plain('a'), plain('b')] },
    { t: 'ol', items: [plain('c'), plain('d')] },
  ]);
});

test('horizontal rule', () => {
  expect(parseMarkdown('a\n---\nb')).toEqual([
    { t: 'p', inl: plain('a') },
    { t: 'hr' },
    { t: 'p', inl: plain('b') },
  ]);
});

test('bold, italic with * and _', () => {
  expect(parseMarkdown('x **b** *i* _j_ y')).toEqual([
    {
      t: 'p',
      inl: [
        { text: 'x ' },
        { text: 'b', bold: true },
        { text: ' ' },
        { text: 'i', italic: true },
        { text: ' ' },
        { text: 'j', italic: true },
        { text: ' y' },
      ],
    },
  ]);
});

test('raw HTML and links stay literal text', () => {
  expect(parseMarkdown('<script>alert(1)</script>')).toEqual([{ t: 'p', inl: plain('<script>alert(1)</script>') }]);
  expect(parseMarkdown('[x](javascript:alert(1)) <img src=x onerror=y>')).toEqual([
    { t: 'p', inl: plain('[x](javascript:alert(1)) <img src=x onerror=y>') },
  ]);
});

test('an unclosed ** or * stays as text', () => {
  expect(parseMarkdown('a **b')).toEqual([{ t: 'p', inl: plain('a **b') }]);
  expect(parseMarkdown('a *b')).toEqual([{ t: 'p', inl: plain('a *b') }]);
  expect(parseMarkdown('snake_case_name')).toEqual([{ t: 'p', inl: plain('snake_case_name') }]);
});

test('CRLF and CR line endings', () => {
  expect(parseMarkdown('# A\r\n\r\n- x\r\n- y\r\n')).toEqual([
    { t: 'h', level: 1, inl: plain('A') },
    { t: 'ul', items: [plain('x'), plain('y')] },
  ]);
});

test('input is cut at 60 000 characters', () => {
  expect(MAX_BRIEF_CHARS).toBe(60000);
  const out = parseMarkdown('a'.repeat(60001));
  expect(out).toEqual([{ t: 'p', inl: plain('a'.repeat(60000)) }]);
});
