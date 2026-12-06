import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { PlanId } from '@ninthwindow/shared';
import { PlanDial } from './PlanDial.tsx';
import '../theme.css';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let changes: PlanId[];

function Harness({ start }: { start: PlanId }) {
  const [plan, setPlan] = useState<PlanId>(start);
  return <PlanDial value={plan} onChange={(p) => { changes.push(p); setPlan(p); }} />;
}
let mounts = 0;
function mount(start: PlanId = 'starter'): HTMLElement {
  act(() => root.render(<Harness key={++mounts} start={start} />));
  return host.querySelector<HTMLElement>('[role="slider"]')!;
}
const now = (el: HTMLElement) => el.getAttribute('aria-valuenow');
const key = (el: HTMLElement, k: string) => act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: k })); });
/** A pointer event at an angle around the knob's centre (0° = straight up, clockwise), `r` px out. */
const at = (el: HTMLElement, type: string, deg: number, r = 60, pointerId = 1) => act(() => {
  const b = el.getBoundingClientRect();
  const a = (deg * Math.PI) / 180;
  el.dispatchEvent(new PointerEvent(type, {
    bubbles: true, pointerId, isPrimary: pointerId === 1, button: 0,
    clientX: b.left + b.width / 2 + r * Math.sin(a), clientY: b.top + b.height / 2 - r * Math.cos(a),
  }));
});

beforeEach(() => {
  changes = [];
  host = document.createElement('div');
  host.style.cssText = 'width:360px;padding:40px';
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('PlanDial', () => {
  it('is a slider over the three plans, named by plan', () => {
    const d = mount('two_weeks');
    expect(d.getAttribute('aria-valuemin')).toBe('0');
    expect(d.getAttribute('aria-valuemax')).toBe('2');
    expect(now(d)).toBe('1');
    expect(d.getAttribute('aria-valuetext')).toBe('2 weeks');
    expect(d.tabIndex).toBe(0);
  });

  it('steps 0 → 1 → 2 with ArrowRight, stops at the last detent, and back with ArrowLeft, Home and End', () => {
    const d = mount();
    expect(now(d)).toBe('0');
    key(d, 'ArrowRight');
    expect(now(d)).toBe('1');
    expect(d.getAttribute('aria-valuetext')).toBe('2 weeks');
    key(d, 'ArrowRight');
    expect(now(d)).toBe('2');
    expect(d.getAttribute('aria-valuetext')).toBe('30 days');
    key(d, 'ArrowRight');
    expect(now(d)).toBe('2');
    key(d, 'ArrowLeft');
    expect(now(d)).toBe('1');
    key(d, 'Home');
    expect(now(d)).toBe('0');
    key(d, 'End');
    expect(now(d)).toBe('2');
    expect(changes).toEqual(['two_weeks', 'thirty_days', 'two_weeks', 'starter', 'thirty_days']);
  });

  it('turns with a pointer drag and snaps to the nearest detent: 0 → 1 → 2', () => {
    const d = mount();
    const knob = host.querySelector<HTMLElement>('.nw-dial__knob')!;
    at(knob, 'pointerdown', -60);
    expect(now(d)).toBe('0'); // grabbing the knob does not turn it
    at(knob, 'pointermove', -20); // nearer the middle detent
    expect(now(d)).toBe('1');
    at(knob, 'pointermove', 10);
    expect(now(d)).toBe('1');
    at(knob, 'pointermove', 45);
    expect(now(d)).toBe('2');
    at(knob, 'pointermove', 140); // past the end stop
    expect(now(d)).toBe('2');
    at(knob, 'pointerup', 140);
    at(knob, 'pointermove', -60); // let go: moving no longer turns it
    expect(now(d)).toBe('2');
    expect(changes).toEqual(['two_weeks', 'thirty_days']);
  });

  it('PageUp and PageDown step one detent', () => {
    const d = mount();
    key(d, 'PageUp');
    expect(now(d)).toBe('1');
    key(d, 'PageUp');
    key(d, 'PageUp');
    expect(now(d)).toBe('2');
    key(d, 'PageDown');
    expect(now(d)).toBe('1');
  });

  it('pointing well below the knob (past ~120°) keeps the current plan instead of jumping across', () => {
    const d = mount('two_weeks');
    const knob = host.querySelector<HTMLElement>('.nw-dial__knob')!;
    at(knob, 'pointerdown', 0);
    for (const deg of [150, -150, 180, 125, -125]) {
      at(knob, 'pointermove', deg);
      expect(now(d), `${deg}°`).toBe('1');
    }
    at(knob, 'pointermove', 100); // just past the end stop still holds the nearer end
    expect(now(d)).toBe('2');
    at(knob, 'pointermove', -170); // the far side of the bottom: no jump to the other end
    expect(now(d)).toBe('2');
    at(knob, 'pointerup', 0);
  });

  it('halfway between two detents (±30°) keeps the plan it is on, the same on both sides', () => {
    for (const [start, deg, want] of [['two_weeks', 30, '1'], ['two_weeks', -30, '1'], ['starter', -30, '0'], ['thirty_days', 30, '2']] as const) {
      const d = mount(start);
      const knob = host.querySelector<HTMLElement>('.nw-dial__knob')!;
      at(knob, 'pointerdown', 0, 0);
      at(knob, 'pointermove', deg);
      expect(now(d), `${start} at ${deg}°`).toBe(want);
      at(knob, 'pointerup', deg);
    }
  });

  it('ignores a second finger while one is turning the knob', () => {
    const d = mount();
    const knob = host.querySelector<HTMLElement>('.nw-dial__knob')!;
    at(knob, 'pointerdown', -60, 60, 1);
    at(knob, 'pointerdown', 60, 60, 2);
    at(knob, 'pointermove', 60, 60, 2);
    expect(now(d)).toBe('0');
    at(knob, 'pointerup', 60, 60, 2); // the second finger lifting does not end the first one's drag
    at(knob, 'pointermove', 0, 60, 1);
    expect(now(d)).toBe('1');
  });

  it('jumps to a plan when its label is pressed (44 px targets)', () => {
    const d = mount();
    const label = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '30 days')!;
    const r = label.getBoundingClientRect();
    expect(r.height).toBeGreaterThanOrEqual(44);
    expect(r.width).toBeGreaterThanOrEqual(44);
    act(() => label.click());
    expect(now(d)).toBe('2');
  });
});
