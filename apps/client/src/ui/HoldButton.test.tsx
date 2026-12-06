import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { HoldButton } from './HoldButton.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function mount(onHold: () => void, ms?: number, disabled?: boolean): HTMLButtonElement {
  act(() => root.render(<HoldButton label="Hold to approve" onHold={onHold} ms={ms} disabled={disabled} />));
  return host.querySelector('button')!;
}
/** Pointer event at an offset from the button's centre (default: the centre). */
const pointer = (el: Element, type: string, dx = 0, dy = 0) =>
  act(() => {
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent(type, {
      bubbles: true, pointerId: 1, isPrimary: true, button: 0,
      clientX: r.left + r.width / 2 + dx, clientY: r.top + r.height / 2 + dy,
    }));
  });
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

  it('cancels when the finger slides off the button', () => {
    const onHold = vi.fn();
    const b = mount(onHold);
    const r = b.getBoundingClientRect();
    pointer(b, 'pointerdown');
    wait(300);
    pointer(b, 'pointermove', 0, r.height); // well below the button
    wait(2000);
    pointer(b, 'pointerup', 0, r.height);
    expect(onHold).not.toHaveBeenCalled();
  });

  it('cancels when the finger travels more than about 10 px, even on the button', () => {
    const onHold = vi.fn();
    const b = mount(onHold);
    pointer(b, 'pointerdown');
    wait(300);
    pointer(b, 'pointermove', 14, 0);
    wait(2000);
    expect(onHold).not.toHaveBeenCalled();
  });

  it('tolerates a small wobble', () => {
    const onHold = vi.fn();
    const b = mount(onHold);
    pointer(b, 'pointerdown');
    wait(300);
    pointer(b, 'pointermove', 4, -3);
    wait(600);
    expect(onHold).toHaveBeenCalledTimes(1);
  });

  it('cancels a hold in progress when it becomes disabled, and does not start while disabled', () => {
    const onHold = vi.fn();
    const b = mount(onHold);
    pointer(b, 'pointerdown');
    wait(500);
    mount(onHold, undefined, true);
    wait(2000);
    expect(onHold).not.toHaveBeenCalled();
    pointer(b, 'pointerup');
    pointer(b, 'pointerdown');
    wait(2000);
    expect(onHold).not.toHaveBeenCalled();
  });

  it('tells assistive tech to press and hold, and honours a custom duration', () => {
    const onHold = vi.fn();
    const b = mount(onHold, 300);
    expect(b.getAttribute('aria-label')).toMatch(/hold to approve/i);
    const hint = document.getElementById(b.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toMatch(/press and hold/i);
    pointer(b, 'pointerdown');
    expect(b.getAttribute('data-holding')).toBe('true');
    wait(300);
    expect(onHold).toHaveBeenCalledTimes(1);
  });
});
