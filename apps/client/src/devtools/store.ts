import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { safeStorage } from '../lib/storage.ts';
import type { ProbeCtx } from './probe.ts';
import type { NoteFile } from './attachments.ts';

export type NoteTag = 'bug' | 'idea' | 'question';
export type Note = {
  id: string;
  text: string;
  tag: NoteTag;
  at: number;
  /** `route` is always redacted (no order or resume token): notes go to a public repo. */
  context: ProbeCtx & { route: string; ua: string; viewport: string };
  sent?: { issue: number; at?: number };
  priority?: boolean;
  updatedAt?: number;
  /** Photos and documents (attachments.ts). The files themselves wait on the device until uploaded. */
  files?: NoteFile[];
};

type NotesState = {
  notes: Note[];
  add(n: Note): void;
  markSent(id: string, issue: number): void;
  remove(id: string): void;
  edit(id: string, patch: Partial<Pick<Note, 'text' | 'tag' | 'priority'>>): void;
  /** Adds files to a note (an edit: a sent note is sent again with them). */
  attach(id: string, files: NoteFile[]): void;
  /** Drops a file that was never uploaded. */
  detach(id: string, fileId: string): void;
  /** Records where a file was uploaded (not an edit). */
  markFile(id: string, fileId: string, path: string): void;
};

/**
 * Where an app's Dev tools keep their notes, ratings and reviewed marks. The client site's /dev/ build keeps the
 * original keys (no namespace), so what is already on the owner's phone survives; another app on the same origin (the
 * Floor, namespace 'floor') gets its own, so "Send to GitHub" in one never sends the other's notes. The GitHub token
 * stays shared: one owner, one repo, typed once.
 */
export type DevKeys = { notes: string; ratings: string; reviews: string };
export const devKeys = (namespace?: string): DevKeys => {
  const p = namespace ? `nw.${namespace}.` : 'nw.';
  return { notes: `${p}notes.v1`, ratings: `${p}ratings.v1`, reviews: `${p}reviews.v1` };
};

const makeNotes = (name: string) => create<NotesState>()(
  persist(
    (set) => ({
      notes: [],
      add: (n) => set((s) => ({ notes: [n, ...s.notes].slice(0, 500) })),
      markSent: (id, issue) => set((s) => ({ notes: s.notes.map((n) => (n.id === id ? { ...n, sent: { issue, at: Date.now() } } : n)) })),
      edit: (id, patch) => set((s) => ({ notes: s.notes.map((n) => (n.id === id ? { ...n, ...patch, updatedAt: Date.now() } : n)) })),
      remove: (id) => set((s) => ({ notes: s.notes.filter((n) => n.id !== id) })),
      attach: (id, files) => set((s) => ({ notes: s.notes.map((n) => (n.id === id ? { ...n, files: [...(n.files ?? []), ...files], updatedAt: Date.now() } : n)) })),
      detach: (id, fileId) => set((s) => ({ notes: s.notes.map((n) => (n.id === id ? { ...n, files: (n.files ?? []).filter((f) => f.id !== fileId || !!f.path) } : n)) })),
      markFile: (id, fileId, path) => set((s) => ({ notes: s.notes.map((n) => (n.id === id ? { ...n, files: (n.files ?? []).map((f) => (f.id === fileId ? { ...f, path } : f)) } : n)) })),
    }),
    { name, storage: createJSONStorage(safeStorage) },
  ),
);
const notesStores = new Map<string, ReturnType<typeof makeNotes>>();
/** The notes store kept under `key` (one per key, made on first use). */
export function notesStore(key: string): ReturnType<typeof makeNotes> {
  let s = notesStores.get(key);
  if (!s) notesStores.set(key, (s = makeNotes(key)));
  return s;
}

/** The owner's GitHub token: typed into the panel, kept on this device only, never bundled. */
export const useGhToken = create<{ token: string; setToken(t: string): void }>()(
  persist((set) => ({ token: '', setToken: (token) => set({ token: token.trim() }) }), {
    name: 'nw.devtools.token',
    storage: createJSONStorage(safeStorage),
  }),
);
