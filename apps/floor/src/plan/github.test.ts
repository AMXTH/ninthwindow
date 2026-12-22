import { describe, expect, it } from 'vitest';
import { noteFile, notePath, pullPlan, pushProgress, sendNote } from './github.ts';
import type { Note, PlanData } from './model.ts';

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
/** A tiny GitHub: files by path; `repo` is what it says about the repo itself. */
function hub(files: Record<string, string> = {}, repo = 200) {
  const puts: { path: string; body: { sha?: string; content: string } }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    const path = url.split('/contents/')[1];
    if (path === undefined) return new Response('{}', { status: repo });
    if (init?.method === 'PUT') { puts.push({ path, body: JSON.parse(init.body as string) }); return new Response('{}', { status: 201 }); }
    return path in files && repo === 200 ? Response.json({ content: b64(files[path]!).replace(/(.{20})/g, '$1\n'), sha: `sha-${path}` }) : new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  return { f, puts };
}
const note: Note = { id: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', win: 'a', pri: 0, raw: 'um, ask the bank — fees?', title: 'Bank', points: ['Ask about fees'], asks: ['Which bank?'], sentAt: null, createdAt: '2026-12-21T10:00:00Z' };

describe('plan on GitHub', () => {
  it('reads the plan, letters and dashes intact; null when there is none', async () => {
    expect(await pullPlan('tok', hub({ 'plan/plan.json': '{"asOf":"it’s — here"}' }).f)).toEqual({ asOf: 'it’s — here' });
    expect(await pullPlan('tok', hub().f)).toBeNull();
  });

  it('says what is wrong: a token that cannot see the repo, a broken file', async () => {
    await expect(pullPlan('tok', hub({}, 404).f)).rejects.toThrow('Contents: Read and write');
    await expect(pullPlan('tok', hub({ 'plan/plan.json': '{' }).f)).rejects.toThrow('mistake');
  });

  it('a note goes to its own file with the tidy version and his words; an edited one replaces it; the same one writes nothing', async () => {
    const path = notePath(note);
    expect(path).toBe('plan/notes/2026-12-21-aaaaaaaa.md');
    const first = hub();
    await sendNote(note, 'Company', 'tok', first.f);
    expect(first.puts[0]).toMatchObject({ path });
    expect(first.puts[0]!.body.sha).toBeUndefined();
    const text = noteFile(note, 'Company');
    expect(first.puts[0]!.body.content).toBe(b64(text));
    for (const t of ['# Bank', 'Window: Company', 'When: Now', note.id, '- Ask about fees', '- Which bank?', note.raw]) expect(text).toContain(t);
    const again = hub({ [path]: 'older' });
    await sendNote(note, 'Company', 'tok', again.f);
    expect(again.puts[0]!.body.sha).toBe(`sha-${path}`);
    const same = hub({ [path]: text });
    await sendNote(note, 'Company', 'tok', same.f);
    expect(same.puts).toEqual([]);
  });

  it('progress carries the ticks and dates, never the notes', async () => {
    const d: PlanData = { plan: { asOf: 'then', windows: [] }, updatedAt: null, ticks: { b: 'd', a: 'p' }, notes: [note], dates: [{ id: 'x', title: 'T', on: '2027-01-01' }] };
    const h = hub();
    await pushProgress(d, 'tok', h.f);
    expect(JSON.parse(atob(h.puts[0]!.body.content))).toEqual({ planAsOf: 'then', ticks: { a: 'p', b: 'd' }, dates: d.dates });
  });
});
