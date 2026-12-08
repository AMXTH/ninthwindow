import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { safeStorage } from '../lib/storage.ts';
import type { ProbeCtx } from './probe.ts';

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
};

type NotesState = {
  notes: Note[];
  add(n: Note): void;
  markSent(id: string, issue: number): void;
  remove(id: string): void;
  edit(id: string, patch: Partial<Pick<Note, 'text' | 'tag' | 'priority'>>): void;
};

export const useNotes = create<NotesState>()(
  persist(
    (set) => ({
      notes: [],
      add: (n) => set((s) => ({ notes: [n, ...s.notes].slice(0, 500) })),
      markSent: (id, issue) => set((s) => ({ notes: s.notes.map((n) => (n.id === id ? { ...n, sent: { issue, at: Date.now() } } : n)) })),
      edit: (id, patch) => set((s) => ({ notes: s.notes.map((n) => (n.id === id ? { ...n, ...patch, updatedAt: Date.now() } : n)) })),
      remove: (id) => set((s) => ({ notes: s.notes.filter((n) => n.id !== id) })),
    }),
    { name: 'nw.notes.v1', storage: createJSONStorage(safeStorage) },
  ),
);

/** The owner's GitHub token: typed into the panel, kept on this device only, never bundled. */
export const useGhToken = create<{ token: string; setToken(t: string): void }>()(
  persist((set) => ({ token: '', setToken: (token) => set({ token: token.trim() }) }), {
    name: 'nw.devtools.token',
    storage: createJSONStorage(safeStorage),
  }),
);
