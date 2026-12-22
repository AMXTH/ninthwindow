import { create } from 'zustand';
import { ownerFetch } from '../api.ts';
import { failWords } from '../screens/parts.tsx';
import type { MyDate, Note, PlanData, PlanDoc, State } from './model.ts';

/** A note as the screens write it; the server keeps its dates. */
export type NoteWords = Pick<Note, 'id' | 'win' | 'pri' | 'raw' | 'title' | 'points' | 'asks'>;

type PlanStore = {
  data: PlanData | null;
  error: string | null;
  load(): Promise<void>;
  tick(item: string, state: State): Promise<void>;
  saveNote(n: NoteWords): Promise<void>;
  markSent(id: string): Promise<void>;
  deleteNote(id: string): Promise<void>;
  addDate(d: MyDate): Promise<void>;
  deleteDate(id: string): Promise<void>;
  savePlan(doc: PlanDoc): Promise<void>;
  setError(e: string | null): void;
  reset(): void;
};
const post = <T = unknown>(body: unknown) => ownerFetch<T>('owner-plan', { body: JSON.stringify(body) });
/** The tidy step: the words, and the tidy version so far. Saves nothing. */
export const tidyNote = (words: string, current: Pick<Note, 'title' | 'points' | 'asks'> | null) =>
  ownerFetch<{ title: string; points: string[]; asks: string[] }>('owner-plan', { body: JSON.stringify({ tidy: { words, ...(current ? { current } : {}) } }), timeoutMs: 40_000 });

/**
 * The Plan tab's data, shared by its screens. A tick shows at once and goes back if the server didn't take it; everything
 * else is on screen once it is saved. A change that fails throws after saying so in `error`, so a sheet can stay open.
 */
export const usePlan = create<PlanStore>()((set, get) => {
  const patch = (f: (d: PlanData) => Partial<PlanData>) => set((s) => (s.data ? { data: { ...s.data, ...f(s.data) } } : {}));
  const change = async (body: unknown, after: () => void) => {
    set({ error: null });
    try { await post(body); } catch (e) { set({ error: failWords(e) }); throw e; }
    after();
  };
  return {
    data: null,
    error: null,
    async load() {
      try { set({ data: await ownerFetch<PlanData>('owner-plan', { method: 'GET' }), error: null }); } catch (e) { set({ error: failWords(e) }); }
    },
    async tick(item, state) {
      const was = get().data?.ticks[item];
      patch((d) => ({ ticks: { ...d.ticks, [item]: state } }));
      try {
        await change({ tick: { item, state } }, () => {});
      } catch {
        // only if this tap is still the last one on the step
        if (get().data?.ticks[item] === state) patch((d) => { const t = { ...d.ticks }; if (was) t[item] = was; else delete t[item]; return { ticks: t }; });
      }
    },
    saveNote: (n) => change({ note: n }, () => patch((d) => {
      const old = d.notes.find((x) => x.id === n.id);
      const now: Note = { ...n, sentAt: null, createdAt: old?.createdAt ?? new Date().toISOString() };
      return { notes: old ? d.notes.map((x) => (x.id === n.id ? now : x)) : [now, ...d.notes] };
    })),
    markSent: (id) => change({ sent: id }, () => patch((d) => ({ notes: d.notes.map((x) => (x.id === id ? { ...x, sentAt: new Date().toISOString() } : x)) }))),
    deleteNote: (id) => change({ deleteNote: id }, () => patch((d) => ({ notes: d.notes.filter((x) => x.id !== id) }))),
    addDate: (date) => change({ date }, () => patch((d) => ({ dates: [...d.dates, date] }))),
    deleteDate: (id) => change({ deleteDate: id }, () => patch((d) => ({ dates: d.dates.filter((x) => x.id !== id) }))),
    async savePlan(doc) {
      await change({ plan: doc }, () => {});
      await get().load(); // the server settled the ticks against the new plan
    },
    setError: (error) => set({ error }),
    reset: () => set({ data: null, error: null }),
  };
});
