import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Question, nextQuestionId } from './Question.tsx';
import { useFlow } from '../state.ts';
import { apiConfig } from '../api.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const saved = { ...apiConfig };

beforeEach(() => {
  apiConfig.functionsUrl = ''; // no server in unit tests: the save is skipped
  useFlow.getState().reset();
  location.hash = '';
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Object.assign(apiConfig, saved);
  useFlow.getState().reset();
});

const press = (el: Element) => act(() => {
  el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, isPrimary: true }));
});
const byText = (t: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === t)!;

describe('Question', () => {
  it('answering remembers: yes makes the next question remembers_what', () => {
    act(() => root.render(<Question id="remembers" />));
    expect(host.querySelector('h1')?.textContent).toBe('Should it remember things for you between visits?');
    act(() => byText('Yes').click());
    expect(useFlow.getState().answers.remembers).toBe('yes');
    expect(byText('Yes').getAttribute('aria-checked')).toBe('true');
    press(byText('Next'));
    expect(location.hash).toBe('#q-remembers_what');
  });

  it('answering remembers: no skips the memory questions', () => {
    act(() => root.render(<Question id="remembers" />));
    act(() => byText('No').click());
    press(byText('Next'));
    expect(location.hash).toBe('#q-reminders');
  });

  it('nextQuestionId follows the showIf branches and ends at references', () => {
    expect(nextQuestionId('remembers', { remembers: 'yes' })).toBe('remembers_what');
    expect(nextQuestionId('devices', { remembers: 'yes', devices: 'Just this phone' })).toBe('reminders');
    expect(nextQuestionId('devices', { remembers: 'yes', devices: 'More than one device' })).toBe('data_sync_detail');
    expect(nextQuestionId('anything_else', {})).toBeNull();
  });

  it('typing is kept on this phone after 400 ms, and at once on Next', async () => {
    act(() => root.render(<Question id="purpose" />));
    const ta = host.querySelector('textarea')!;
    expect(ta.getAttribute('aria-labelledby')).toBeTruthy();
    const type = (v: string) => act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      set.call(ta, v);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    type('A plant');
    expect(useFlow.getState().answers.purpose).toBeUndefined();
    await act(() => new Promise((r) => setTimeout(r, 450)));
    expect(useFlow.getState().answers.purpose).toBe('A plant');
    type('A plant tracker');
    press(byText('Next'));
    expect(useFlow.getState().answers.purpose).toBe('A plant tracker');
    expect(location.hash).toBe('#q-users');
  });
});
