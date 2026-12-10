import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NotesTab, type DevApp } from './NotesTab.tsx';
import { FakeRecognition } from './fakeSpeech.ts';
import { devKeys, notesStore } from './store.ts';
import { FLOOR_AUTH_KEY, WORDS_KEY } from './talk.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const app: DevApp = {
  here: () => '#home', useCtx: () => ({}), reviews: [], gadgets: [{ id: 'home', name: 'Home' }], gadget: () => 'home',
  functionsUrl: 'https://fn.test/functions/v1',
};
const win = window as unknown as Record<string, unknown>;

let host: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  localStorage.clear();
  notesStore(devKeys().notes).setState({ notes: [] });
  FakeRecognition.reset();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete win.SpeechRecognition;
  vi.unstubAllGlobals();
});

const q = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const press = async (label: string) => {
  const el = q(label);
  if (!el) throw new Error(`no ${label}`);
  await act(async () => { el.click(); });
};
const open = async () => {
  act(() => root.render(<NotesTab app={app} />));
  await press('Dev tools');
};
const signIn = () => localStorage.setItem(FLOOR_AUTH_KEY, JSON.stringify({ access_token: 'owner-tok', expires_at: 4_000_000_000 }));
const talk = async (...words: string[]) => {
  win.SpeechRecognition = FakeRecognition;
  await open();
  await press('Talk it through');
  await act(async () => { FakeRecognition.last.say(...words.map((w) => [w, true] as [string, boolean])); });
};
const tidyReply = (items: unknown) => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ items }), { status: 200 }));
const setText = (label: string, v: string) => act(() => {
  const el = q(label) as HTMLTextAreaElement;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});

describe('talk-through in the Dev tools notes', () => {
  it('without SpeechRecognition there is no mic, and typing still works', async () => {
    vi.stubGlobal('SpeechRecognition', undefined);
    vi.stubGlobal('webkitSpeechRecognition', undefined); // headless Chromium has its own
    await open();
    expect(q('Talk it through')).toBeNull();
    expect(q('Note')).not.toBeNull();
    expect(q('Save note')).not.toBeNull();
  });

  it('a talk with a session calls owner-tidy and shows the editable list', async () => {
    signIn();
    tidyReply([{ text: 'Make it blue', kind: 'change' }, { text: 'Which font?', kind: 'question' }]);
    await talk('make it blue', ' and which font');
    expect(localStorage.getItem(WORDS_KEY)).toBe('make it blue and which font'); // saved as they come
    await press('Stop talking');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://fn.test/functions/v1/owner-tidy');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer owner-tok');
    expect(JSON.parse(init.body as string).words).toBe('make it blue and which font');
    expect((q('Line 1') as HTMLTextAreaElement).value).toBe('Make it blue');
    expect((q('Line 2') as HTMLTextAreaElement).value).toBe('Which font?');
    expect(document.body.textContent).not.toContain('Sign in to the Floor');
  });

  it('without a session the raw words become the note text, with the hint, and no call is made', async () => {
    await talk('make it blue');
    await press('Stop talking');
    expect(fetchMock).not.toHaveBeenCalled();
    expect((q('Note') as HTMLTextAreaElement).value).toBe('make it blue');
    expect(document.body.textContent).toContain('Sign in to the Floor to get an itemized list.');
  });

  it('a tidy that fails keeps the words as the note text', async () => {
    signIn();
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 502 }));
    await talk('make it blue');
    await press('Stop talking');
    expect((q('Note') as HTMLTextAreaElement).value).toBe('make it blue');
    expect(q('Line 1')).toBeNull();
  });

  it('Send offers One note and One note per line', async () => {
    signIn();
    tidyReply([{ text: 'Make it blue', kind: 'change' }, { text: 'Which font?', kind: 'question' }]);
    await talk('make it blue');
    await press('Stop talking');
    await setText('Line 1', 'Make the header blue');
    await press('One note per line');
    const notes = notesStore(devKeys().notes).getState().notes;
    expect(notes.map((n) => [n.text, n.tag]).sort()).toEqual([['Make the header blue', 'idea'], ['Which font?', 'question']]);
    expect(q('Line 1')).toBeNull();
    expect(localStorage.getItem(WORDS_KEY)).toBeNull();

    tidyReply([{ text: 'One', kind: 'change' }, { text: 'Two', kind: 'change' }]);
    await press('Talk it through');
    await act(async () => { FakeRecognition.last.say(['one two', true]); });
    await press('Stop talking');
    await press('Remove line 2');
    await press('One note');
    const after = notesStore(devKeys().notes).getState().notes;
    expect(after).toHaveLength(3);
    expect(after.some((n) => n.text === 'One')).toBe(true);
  });

  it('one note joins the lines', async () => {
    signIn();
    tidyReply([{ text: 'One', kind: 'change' }, { text: 'Two', kind: 'change' }]);
    await talk('one two');
    await press('Stop talking');
    await press('One note');
    expect(notesStore(devKeys().notes).getState().notes.map((n) => n.text)).toEqual(['One\nTwo']);
  });

  it('a denied mic says so, keeps the words and leaves typing', async () => {
    win.SpeechRecognition = FakeRecognition;
    await open();
    await press('Talk it through');
    await act(async () => { FakeRecognition.last.say(['add dark mode', true]); FakeRecognition.last.fail('not-allowed'); });
    expect(document.body.textContent).toContain('The mic is not allowed for this app.');
    expect((q('Note') as HTMLTextAreaElement).value).toBe('add dark mode');
    expect(q('Talk it through')).not.toBeNull();
  });

  it('words kept from a lost talk come back into the note', async () => {
    localStorage.setItem(WORDS_KEY, 'half a thought');
    await open();
    expect((q('Note') as HTMLTextAreaElement).value).toBe('half a thought');
  });
});
