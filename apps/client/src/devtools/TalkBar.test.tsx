import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { TalkBar } from './TalkBar.tsx';
import { FakeRecognition } from './fakeSpeech.ts';
import { FLOOR_AUTH_KEY } from './talk.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const win = window as unknown as Record<string, unknown>;

let host: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  localStorage.clear();
  FakeRecognition.reset();
  win.SpeechRecognition = FakeRecognition;
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  host.remove();
  delete win.SpeechRecognition;
  vi.unstubAllGlobals();
});

describe('TalkBar', () => {
  it('closing the bar while listening makes no tidy call and no raw-words call', async () => {
    localStorage.setItem(FLOOR_AUTH_KEY, JSON.stringify({ access_token: 'tok', expires_at: Math.floor(Date.now() / 1000) + 3600 }));
    const onRaw = vi.fn();
    const setMsg = vi.fn();
    act(() => root.render(<TalkBar functionsUrl="https://fn.test/functions/v1" onRaw={onRaw} onNotes={vi.fn()} setMsg={setMsg} />));
    await act(async () => { host.querySelector<HTMLElement>('[aria-label="Talk it through"]')!.click(); });
    act(() => { FakeRecognition.last.say(['make the title blue', true]); });
    act(() => root.unmount());
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onRaw).not.toHaveBeenCalled();
    expect(localStorage.getItem('nw-dev-words')).toBe('make the title blue'); // the words are still kept
  });
});
