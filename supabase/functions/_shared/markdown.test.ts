import { assertEquals } from 'jsr:@std/assert@1';
import { MAX_BRIEF_CHARS, parseInline, parseMarkdown } from './markdown.ts';
import * as shared from '../../../packages/shared/src/markdown.ts';

Deno.test('copy matches packages/shared markdown.ts', () => {
  assertEquals(parseMarkdown.toString(), shared.parseMarkdown.toString());
  assertEquals(parseInline.toString(), shared.parseInline.toString());
  assertEquals(MAX_BRIEF_CHARS, shared.MAX_BRIEF_CHARS);
});

Deno.test('copy parses like the shared one', () => {
  const src = '# T\n\nsome **bold** and _it_\n- a\n1. b\n---\n<script>x</script>';
  assertEquals(parseMarkdown(src), shared.parseMarkdown(src));
});
