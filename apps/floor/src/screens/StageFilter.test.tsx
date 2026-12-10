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
const render = (value: Stage | null, counts: Partial<Record<Stage, number>>, onPick: (s: Stage | null) => void) =>
  act(() => root.render(<StageFilter value={value} counts={counts} onPick={onPick} />));
const press = (el: Element) => act(() => (el as HTMLElement).click());
/** Buttons a person can reach: not in a folded fan. */
const reachable = () => [...host.querySelectorAll('button')].filter((b) => b.tabIndex !== -1);
const toggle = () => host.querySelector('button[aria-expanded]') as HTMLButtonElement;

describe('StageFilter', () => {
  it('closed by default: one reachable button showing All', () => {
    render(null, {}, vi.fn());
    expect(reachable()).toHaveLength(1);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(toggle().textContent).toContain('All');
  });

  it('tap opens all nine choices', () => {
    render(null, {}, vi.fn());
    press(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(reachable()).toHaveLength(10);
    expect(host.querySelectorAll('[aria-pressed]')).toHaveLength(9);
  });

  it('folded choices are out of the tab order', () => {
    render(null, {}, vi.fn());
    const choices = [...host.querySelectorAll('[aria-pressed]')] as HTMLButtonElement[];
    expect(choices).toHaveLength(9);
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
});
