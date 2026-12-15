import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Stage } from '../api.ts';
import { StageFilter } from './StageFilter.tsx';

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
const render = (value: Stage | null, counts: Partial<Record<Stage, number>> | undefined, onPick: (s: Stage | null) => void) =>
  act(() => root.render(<StageFilter value={value} counts={counts} onPick={onPick} />));
const press = (el: Element) => act(() => (el as HTMLElement).click());
/** Buttons a person can reach: not in a folded fan. */
const reachable = () => [...host.querySelectorAll('button')].filter((b) => b.tabIndex !== -1);
const toggle = () => host.querySelector('button[aria-expanded]') as HTMLButtonElement;
const choiceFor = (word: string) => [...host.querySelectorAll('[aria-pressed]')].find((c) => c.textContent?.includes(word)) as HTMLButtonElement;

describe('StageFilter', () => {
  it('closed by default: one reachable button showing All', () => {
    render(null, {}, vi.fn());
    expect(reachable()).toHaveLength(1);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(toggle().textContent).toContain('All');
  });

  it('tap opens all ten choices (All and the nine stages, Full build among them)', () => {
    render(null, {}, vi.fn());
    press(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(reachable()).toHaveLength(11);
    expect(host.querySelectorAll('[aria-pressed]')).toHaveLength(10);
    expect(choiceFor('Full build')).toBeTruthy();
  });

  it('folded choices are out of the tab order', () => {
    render(null, {}, vi.fn());
    const choices = [...host.querySelectorAll('[aria-pressed]')] as HTMLButtonElement[];
    expect(choices).toHaveLength(10);
    expect(choices.every((c) => c.tabIndex === -1)).toBe(true);
  });

  it('each choice shows its stage word and count; the chosen one is pressed', () => {
    render('brief', { brief: 4, submitted: 2 }, vi.fn());
    press(toggle());
    const brief = [...host.querySelectorAll('[aria-pressed]')].find((c) => c.textContent?.includes('Brief'))!;
    expect(brief.getAttribute('aria-pressed')).toBe('true');
    expect(brief.textContent).toContain('4');
    expect(host.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1);
  });

  it('picking Brief calls onPick("brief") and folds back', () => {
    const onPick = vi.fn();
    render(null, {}, onPick);
    press(toggle());
    press([...host.querySelectorAll('[aria-pressed]')].find((c) => c.textContent?.includes('Brief'))!);
    expect(onPick).toHaveBeenCalledWith('brief');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('picking All calls onPick(null)', () => {
    const onPick = vi.fn();
    render('brief', {}, onPick);
    press(toggle());
    press([...host.querySelectorAll('[aria-pressed]')].find((c) => c.textContent?.startsWith('All'))!);
    expect(onPick).toHaveBeenCalledWith(null);
  });

  it('closed with a value shows that stage word', () => {
    render('brief', {}, vi.fn());
    expect(toggle().textContent).toContain('Brief');
    expect(toggle().textContent).not.toContain('All');
  });

  it('after a pick, keyboard focus returns to the toggle (not the body)', () => {
    const onPick = vi.fn();
    render(null, {}, onPick);
    press(toggle());
    const brief = choiceFor('Brief');
    brief.focus();
    expect(document.activeElement).toBe(brief);
    press(brief);
    expect(onPick).toHaveBeenCalledWith('brief');
    expect(document.activeElement).toBe(toggle());
  });

  it('Escape folds the fan and returns focus to the toggle', () => {
    const onPick = vi.fn();
    render(null, {}, onPick);
    press(toggle());
    const brief = choiceFor('Brief');
    brief.focus();
    act(() => {
      brief.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle());
    expect(onPick).not.toHaveBeenCalled();
  });

  it('a press alone does not pick: choices act on click, so a scroll that starts on them is safe', () => {
    const onPick = vi.fn();
    render(null, {}, onPick);
    press(toggle());
    act(() => {
      choiceFor('Brief').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    expect(onPick).not.toHaveBeenCalled();
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
  });

  it('the toggle controls the fan by id', () => {
    render(null, {}, vi.fn());
    const fan = host.querySelector('.fl-fan') as HTMLElement;
    expect(fan.id).not.toBe('');
    expect(toggle().getAttribute('aria-controls')).toBe(fan.id);
  });

  it('a missing count (list not loaded) renders a dash, not 0', () => {
    render(null, undefined, vi.fn());
    press(toggle());
    expect(choiceFor('All').textContent).toContain('–');
    expect(choiceFor('New').textContent).toContain('–');
    expect(choiceFor('Brief').textContent).toContain('–');
    expect(host.textContent).not.toContain('0');
  });

  it('a loaded list shows 0 for a stage with no orders', () => {
    render(null, { brief: 2 }, vi.fn());
    press(toggle());
    expect(choiceFor('New').textContent).toContain('0');
    expect(choiceFor('Brief').textContent).toContain('2');
    expect(choiceFor('All').textContent).toContain('2');
  });
});
