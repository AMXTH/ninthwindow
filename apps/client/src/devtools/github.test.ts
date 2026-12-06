import { describe, expect, it, vi } from 'vitest';
import { REPO, sendNote, sendQueued } from './github.ts';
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
