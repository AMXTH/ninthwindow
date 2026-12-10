import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRecognizer, FLOOR_AUTH_KEY, keptWords, ownerToken, saveWords, tidyTalk, WORDS_KEY } from './talk.ts';
import { FakeRecognition } from './fakeSpeech.ts';

const win = (ctor?: unknown) => ({ SpeechRecognition: ctor }) as unknown as Window;

describe('createRecognizer', () => {
  beforeEach(() => FakeRecognition.reset());

  it('is not supported without SpeechRecognition', () => {
    const r = createRecognizer({ lang: 'en', onWords: vi.fn(), onState: vi.fn() }, {} as Window);
    expect(r.supported).toBe(false);
    expect(() => r.start()).not.toThrow();
  });

  it('uses webkitSpeechRecognition when that is all there is', () => {
    const r = createRecognizer({ lang: 'en', onWords: vi.fn(), onState: vi.fn() }, { webkitSpeechRecognition: FakeRecognition } as unknown as Window);
    expect(r.supported).toBe(true);
  });

  it('listens continuously with interim results and reports words', () => {
    const onWords = vi.fn();
    const onState = vi.fn();
    const r = createRecognizer({ lang: 'en-GB', onWords, onState }, win(FakeRecognition));
    r.start();
    const rec = FakeRecognition.last;
    expect([rec.continuous, rec.interimResults, rec.lang, rec.starts]).toEqual([true, true, 'en-GB', 1]);
    expect(onState).toHaveBeenLastCalledWith('listening');
    rec.say(['make the header', true], [' blue', false]);
    expect(onWords).toHaveBeenLastCalledWith('make the header blue');
  });

  it('restarts after end until stop(), keeping the words from before the pause', async () => {
    const onWords = vi.fn();
    const onState = vi.fn();
    const r = createRecognizer({ lang: 'en', onWords, onState }, win(FakeRecognition));
    r.start();
    const rec = FakeRecognition.last;
    rec.say(['make it blue', true]);
    rec.end(); // a pause
    expect(rec.starts).toBe(2);
    rec.say(['and bigger', true]);
    expect(onWords).toHaveBeenLastCalledWith('make it blue and bigger');
    rec.end();
    expect(rec.starts).toBe(3);
    r.stop();
    await Promise.resolve();
    expect(rec.starts).toBe(3);
    expect(onState).toHaveBeenLastCalledWith('idle');
  });

  it('not-allowed stops for good and reports denied', () => {
    const onState = vi.fn();
    const r = createRecognizer({ lang: 'en', onWords: vi.fn(), onState }, win(FakeRecognition));
    r.start();
    const rec = FakeRecognition.last;
    rec.fail('not-allowed');
    rec.end();
    expect(rec.starts).toBe(1);
    expect(onState).toHaveBeenLastCalledWith('denied');
  });

  it('service-not-allowed is denied too', () => {
    const onState = vi.fn();
    const r = createRecognizer({ lang: 'en', onWords: vi.fn(), onState }, win(FakeRecognition));
    r.start();
    FakeRecognition.last.fail('service-not-allowed');
    FakeRecognition.last.end();
    expect(FakeRecognition.last.starts).toBe(1);
    expect(onState).toHaveBeenLastCalledWith('denied');
  });

  it('a lost connection mid-talk stops with error and keeps the words', () => {
    const onWords = vi.fn();
    const onState = vi.fn();
    const r = createRecognizer({ lang: 'en', onWords, onState }, win(FakeRecognition));
    r.start();
    const rec = FakeRecognition.last;
    rec.say(['add a dark mode', true]);
    rec.fail('network');
    rec.end();
    expect(rec.starts).toBe(1);
    expect(onState).toHaveBeenLastCalledWith('error');
    expect(onWords).toHaveBeenLastCalledWith('add a dark mode');
  });

  it('no-speech is a pause, not a failure', () => {
    const onState = vi.fn();
    const r = createRecognizer({ lang: 'en', onWords: vi.fn(), onState }, win(FakeRecognition));
    r.start();
    FakeRecognition.last.fail('no-speech');
    FakeRecognition.last.end();
    expect(FakeRecognition.last.starts).toBe(2);
    expect(onState).toHaveBeenLastCalledWith('listening');
  });

  it('if start() throws while the client wants to listen, it ends in error instead of a silent Listening', () => {
    const onState = vi.fn();
    const r = createRecognizer({ lang: 'en', onWords: vi.fn(), onState }, win(FakeRecognition));
    FakeRecognition.failStart = true;
    r.start();
    expect(onState).toHaveBeenLastCalledWith('error');
    r.stop(); // already finished: nothing more happens
    expect(onState).toHaveBeenCalledTimes(2);
  });
});

describe('words kept on the phone', () => {
  beforeEach(() => localStorage.clear());
  it('saves as they come and clears when emptied', () => {
    saveWords('make it blue');
    expect(localStorage.getItem(WORDS_KEY)).toBe('make it blue');
    expect(keptWords()).toBe('make it blue');
    saveWords('');
    expect(localStorage.getItem(WORDS_KEY)).toBeNull();
  });
});

describe('ownerToken', () => {
  beforeEach(() => localStorage.clear());
  const put = (v: unknown) => localStorage.setItem(FLOOR_AUTH_KEY, JSON.stringify(v));
  it('reads the access token from the Floor session', () => {
    put({ access_token: 'tok', expires_at: 4_000_000_000 });
    expect(ownerToken()).toBe('tok');
  });
  it('is null with no session, odd data, or an expired token', () => {
    expect(ownerToken()).toBeNull();
    localStorage.setItem(FLOOR_AUTH_KEY, '{not json');
    expect(ownerToken()).toBeNull();
    put({ access_token: 5 });
    expect(ownerToken()).toBeNull();
    put({ access_token: 'tok', expires_at: 1 });
    expect(ownerToken()).toBeNull();
  });
});

describe('tidyTalk', () => {
  const answer = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  afterEach(() => vi.restoreAllMocks());
  it('posts the words and the list so far with the owner token', async () => {
    const f = answer(200, { items: [{ text: ' Make it blue ', kind: 'change' }, { text: 'Which blue?', kind: 'question' }, { text: '  ' }] });
    const r = await tidyTalk('https://fn.test/functions/v1/', 'tok', 'make it blue', [{ text: 'Add logo', kind: 'change' }], f);
    expect(r).toEqual({ ok: true, items: [{ text: 'Make it blue', kind: 'change' }, { text: 'Which blue?', kind: 'question' }] });
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://fn.test/functions/v1/owner-tidy');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer tok');
    expect(JSON.parse(init.body as string)).toEqual({ words: 'make it blue', current: [{ text: 'Add logo', kind: 'change' }] });
  });
  it('names each way it can fail, and never throws', async () => {
    expect(await tidyTalk('u', 't', 'w', [], answer(401, {}))).toEqual({ ok: false, reason: 'signed_out' });
    expect(await tidyTalk('u', 't', 'w', [], answer(403, {}))).toEqual({ ok: false, reason: 'signed_out' });
    expect(await tidyTalk('u', 't', 'w', [], answer(429, {}))).toEqual({ ok: false, reason: 'limit' });
    expect(await tidyTalk('u', 't', 'w', [], answer(422, {}))).toEqual({ ok: false, reason: 'nothing' });
    expect(await tidyTalk('u', 't', 'w', [], answer(502, {}))).toEqual({ ok: false, reason: 'failed' });
    expect(await tidyTalk('u', 't', 'w', [], vi.fn(async () => { throw new Error('offline'); }) as unknown as typeof fetch)).toEqual({ ok: false, reason: 'failed' });
  });
});
