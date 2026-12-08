import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseMarkdown } from '@ninthwindow/shared';
import { Markdown } from './Markdown.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const render = (src: string) => act(() => root.render(<Markdown blocks={parseMarkdown(src)} />));

describe('Markdown', () => {
  it('keeps <b> and <script> as text, never as elements', () => {
    render('Hi <b>there</b> <script>alert(1)</script>');
    expect(host.querySelector('b, script')).toBeNull();
    expect(host.querySelector('p')!.textContent).toBe('Hi <b>there</b> <script>alert(1)</script>');
  });

  it('renders headings as h3/h4/h5, emphasis, lists and a rule', () => {
    render('# One\n\n## Two\n\n### Three\n\nSome **bold** and *italic*\n\n- a\n- b\n\n1. x\n2. y\n\n---');
    expect([...host.querySelectorAll('h3, h4, h5')].map((h) => h.tagName + h.textContent)).toEqual(['H3One', 'H4Two', 'H5Three']);
    expect(host.querySelector('strong')!.textContent).toBe('bold');
    expect(host.querySelector('em')!.textContent).toBe('italic');
    expect([...host.querySelectorAll('ul li')].map((l) => l.textContent)).toEqual(['a', 'b']);
    expect([...host.querySelectorAll('ol li')].map((l) => l.textContent)).toEqual(['x', 'y']);
    expect(host.querySelector('hr')).not.toBeNull();
  });
});
