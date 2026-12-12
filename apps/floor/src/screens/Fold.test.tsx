import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Fold } from './Fold.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

function Harness({ lit = false, start = false }: { lit?: boolean; start?: boolean }) {
  const [open, setOpen] = useState(start);
  return (
    <Fold id="brief" title="The brief" summary="Draft 2 ready" attention={lit} open={open} onToggle={() => setOpen((x) => !x)}>
      <p>Inside the brief</p>
    </Fold>
  );
}
const row = () => host.querySelector('button')!;
const body = () => host.querySelector('p')!.parentElement!;

describe('Fold', () => {
  it('shows the title and summary on its row, and toggles aria-expanded on tap', () => {
    act(() => root.render(<Harness />));
    expect(row().textContent).toContain('The brief');
    expect(row().textContent).toContain('Draft 2 ready');
    expect(row().getAttribute('aria-expanded')).toBe('false');
    act(() => row().click());
    expect(row().getAttribute('aria-expanded')).toBe('true');
    act(() => row().click());
    expect(row().getAttribute('aria-expanded')).toBe('false');
  });

  it('toggles once on Enter', () => {
    act(() => root.render(<Harness />));
    act(() => { row().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    expect(row().getAttribute('aria-expanded')).toBe('true');
  });

  it('hides its children when closed, and the row controls them', () => {
    act(() => root.render(<Harness />));
    expect(body().hidden).toBe(true);
    expect(row().getAttribute('aria-controls')).toBe(body().id);
    act(() => row().click());
    expect(body().hidden).toBe(false);
  });

  it('shows the amber light (and says so to a screen reader) only with attention', () => {
    act(() => root.render(<Harness />));
    expect(host.querySelector('.fl-fold__light')).toBeNull();
    expect(host.querySelector('.fl-fold--lit')).toBeNull();
    act(() => root.render(<Harness lit />));
    expect(host.querySelector('.fl-fold__light')).not.toBeNull();
    expect(host.querySelector('.fl-fold--lit')).not.toBeNull();
    expect(row().textContent).toContain('needs you');
  });
});
