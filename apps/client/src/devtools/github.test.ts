import { describe, expect, it, vi } from 'vitest';
import { NOTES_REPO, REPO, fileLink, issueBody, sendNote, sendQueued, type FileSource } from './github.ts';
import type { Note } from './store.ts';

const note = (id: string, at: number, extra: Partial<Note> = {}): Note => ({
  id, text: `Note ${id}\nmore`, tag: 'bug', at,
  context: { route: '#order-…', ua: 'test', viewport: '390x844' }, ...extra,
});
const ok = (n: number) => new Response(JSON.stringify({ number: n }), { status: 201 });

describe('dev notes to GitHub', () => {
  it('opens an issue on AMXTH/ninthwindow with the dev-note labels', async () => {
    const f = vi.fn(async () => ok(7));
    const r = await sendNote(note('a', 1, { priority: true }), 'tok', f as unknown as typeof fetch);
    expect(r).toEqual({ issue: 7 });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(REPO).toBe('AMXTH/ninthwindow');
    expect(url).toBe('https://api.github.com/repos/AMXTH/ninthwindow/issues');
    const body = JSON.parse(String(init.body));
    expect(body.labels).toEqual(['dev-note', 'bug', 'high-priority']);
    expect(body.title).toBe('Note a');
    expect(body.body).toContain('"route": "#order-…"');
  });

  it('sends the queue oldest first and stops at the first failure', async () => {
    const f = vi.fn().mockResolvedValueOnce(ok(1)).mockResolvedValueOnce(new Response('{}', { status: 401 }));
    const mark = vi.fn();
    const r = await sendQueued([note('new', 3), note('old', 1), note('mid', 2)], 'tok', mark, f as unknown as typeof fetch);
    expect(r).toEqual({ sent: 1, failed: 'mid' });
    expect(mark).toHaveBeenCalledWith('old', 1);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('refuses to send without a token', async () => {
    await expect(sendNote(note('a', 1), '', vi.fn() as unknown as typeof fetch)).rejects.toThrow(/token/i);
  });
});

describe('attachments: files go to the private notes repo, the public issue gets links only', () => {
  const photo = { id: 'f1', name: 'Screen 1.PNG', type: 'image/png', size: 2_500_000 };
  const doc = { id: 'f2', name: 'brief.pdf', type: 'application/pdf', size: 40_000 };
  const AT = Date.parse('2026-12-09T15:00:00Z');
  const source = (blobs: Record<string, Blob | undefined>) => {
    const uploaded: [string, string, string][] = [];
    const src: FileSource = {
      blob: async (_note, file) => blobs[file],
      uploaded: (note, file, path) => { uploaded.push([note, file, path]); },
    };
    return { src, uploaded };
  };
  const calls = (f: ReturnType<typeof vi.fn>) => (f.mock.calls as unknown as [string, RequestInit][]).map(([u, i]) => [i.method, u] as const);

  it('lists the files in the issue with links into the private repo, and names any that never uploaded', () => {
    const body = issueBody(note('a', AT, { files: [{ ...photo, path: 'notes/2026-12-09/a-f1-screen-1.png' }, doc] }));
    expect(NOTES_REPO).toBe('AMXTH/ninthwindow-notes');
    expect(body).toContain(`- [Screen 1.PNG](${fileLink('notes/2026-12-09/a-f1-screen-1.png')}) · 2.4 MB`);
    expect(fileLink('notes/x.png')).toBe('https://github.com/AMXTH/ninthwindow-notes/blob/main/notes/x.png');
    expect(body).toContain('- brief.pdf · 39 KB (not uploaded)');
    expect(body).toContain('private: AMXTH/ninthwindow-notes');
  });

  it('uploads each waiting file before opening the issue, then links them in it', async () => {
    const f = vi.fn(async (url: string) => (url.includes('/contents/') ? new Response('{}', { status: 201 }) : ok(9)));
    const { src, uploaded } = source({ f1: new Blob(['png-bytes'], { type: 'image/png' }), f2: new Blob(['%PDF']) });
    const mark = vi.fn();
    const r = await sendQueued([note('a', AT, { files: [photo, doc] })], 'tok', mark, f as unknown as typeof fetch, src);
    expect(r).toEqual({ sent: 1 });
    expect(calls(f)).toEqual([
      ['PUT', 'https://api.github.com/repos/AMXTH/ninthwindow-notes/contents/notes/2026-12-09/a-f1-screen-1.png'],
      ['PUT', 'https://api.github.com/repos/AMXTH/ninthwindow-notes/contents/notes/2026-12-09/a-f2-brief.pdf'],
      ['POST', 'https://api.github.com/repos/AMXTH/ninthwindow/issues'],
    ]);
    const put = JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(put.content).toBe(btoa('png-bytes'));
    expect(uploaded).toEqual([['a', 'f1', 'notes/2026-12-09/a-f1-screen-1.png'], ['a', 'f2', 'notes/2026-12-09/a-f2-brief.pdf']]);
    const issue = JSON.parse(String((f.mock.calls[2] as unknown as [string, RequestInit])[1].body));
    expect(issue.body).toContain(fileLink('notes/2026-12-09/a-f2-brief.pdf'));
    expect(mark).toHaveBeenCalledWith('a', 9);
  });

  it('treats a file already in the repo (a retry after a cut-off send) as uploaded', async () => {
    const f = vi.fn(async (url: string) => (url.includes('/contents/') ? new Response('{}', { status: 422 }) : ok(3)));
    const { src, uploaded } = source({ f1: new Blob(['x']) });
    expect(await sendQueued([note('a', AT, { files: [photo] })], 'tok', vi.fn(), f as unknown as typeof fetch, src)).toEqual({ sent: 1 });
    expect(uploaded).toHaveLength(1);
  });

  it('stops before the issue when an upload fails, so nothing is posted without its files', async () => {
    const f = vi.fn(async () => new Response('{}', { status: 403 }));
    const { src, uploaded } = source({ f1: new Blob(['x']) });
    const mark = vi.fn();
    expect(await sendQueued([note('a', AT, { files: [photo] })], 'tok', mark, f as unknown as typeof fetch, src)).toEqual({ sent: 0, failed: 'a' });
    expect(f).toHaveBeenCalledTimes(1);
    expect(uploaded).toEqual([]);
    expect(mark).not.toHaveBeenCalled();
  });

  it('sends the note anyway when a file is no longer on this device, and says so in the issue', async () => {
    const f = vi.fn(async () => ok(4));
    const { src } = source({});
    expect(await sendQueued([note('a', AT, { files: [doc] })], 'tok', vi.fn(), f as unknown as typeof fetch, src)).toEqual({ sent: 1 });
    expect(JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body)).body).toContain('brief.pdf · 39 KB (not uploaded)');
  });

  it('skips files already uploaded when a sent note is edited', async () => {
    const f = vi.fn(async () => new Response('{}', { status: 200 }));
    const { src } = source({ f1: new Blob(['x']) });
    const sent = note('a', AT, { files: [{ ...photo, path: 'notes/p.png' }], sent: { issue: 5, at: AT }, updatedAt: AT + 1 });
    expect(await sendQueued([sent], 'tok', vi.fn(), f as unknown as typeof fetch, src)).toEqual({ sent: 1 });
    expect(calls(f)).toEqual([['PATCH', 'https://api.github.com/repos/AMXTH/ninthwindow/issues/5']]);
  });
});
