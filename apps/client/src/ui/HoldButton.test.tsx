import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { HoldButton } from './HoldButton.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function mount(onHold: () => void, ms?: number): HTMLButtonElement {
  act(() => root.render(<HoldButton label="Hold to approve" onHold={onHold} ms={ms} />));
  return host.querySelector('button')!;
}
const pointer = (el: Element, type: string) =>
  act(() => { el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, isPrimary: true, button: 0 })); });
const key = (el: Element, type: 'keydown' | 'keyup', k: string, repeat = false) =>
  act(() => { el.dispatchEvent(new KeyboardEvent(type, { bubbles: true, key: k, repeat })); });
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('HoldButton', () => {
  it('never fires when released early', () => {
    const onHold = vi.fn();
    const b = mount(onHold);
    pointer(b, 'pointerdown');
    wait(850);
    pointer(b, 'pointerup');
    wait(2000);
    expect(onHold).not.toHaveBeenCalled();
  });

  it('fires exactly once after 900 ms held', () => {
    const onHold = vi.fn();
    const b = mount(onHold);
    pointer(b, 'pointerdown');
    wait(899);
    expect(onHold).not.toHaveBeenCalled();
    wait(1);
    expect(onHold).toHaveBeenCalledTimes(1);
    wait(3000);
    pointer(b, 'pointerup');
    b.click(); // the ghost click after release must not fire it again
    wait(1000);
    expect(onHold).toHaveBeenCalledTimes(1);
  });

  it('cancels when the pointer is cancelled (scroll, palm)', () => {
    const onHold = vi.fn();
    const b = mount(onHold);
    pointer(b, 'pointerdown');
    wait(500);
    pointer(b, 'pointercancel');
    wait(1000);
    expect(onHold).not.toHaveBeenCalled();
  });

  it('can be held with Space or Enter, ignoring key repeat', () => {
    const onHold = vi.fn();
    const b = mount(onHold);
    key(b, 'keydown', ' ');
    wait(400);
    key(b, 'keydown', ' ', true);
    wait(400);
    key(b, 'keyup', ' ');
    wait(1000);
    expect(onHold).not.toHaveBeenCalled();

    key(b, 'keydown', 'Enter');
    wait(400);
    key(b, 'keydown', 'Enter', true);
    wait(500);
    expect(onHold).toHaveBeenCalledTimes(1);
    key(b, 'keyup', 'Enter');
    expect(onHold).toHaveBeenCalledTimes(1);
  });

  it('honours a custom duration and exposes progress to assistive tech', () => {
    const onHold = vi.fn();
    const b = mount(onHold, 300);
    expect(b.getAttribute('aria-label')).toMatch(/hold to approve/i);
    pointer(b, 'pointerdown');
    expect(b.getAttribute('data-holding')).toBe('true');
    wait(300);
    expect(onHold).toHaveBeenCalledTimes(1);
  });
});
