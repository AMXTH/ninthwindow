import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { safeStorage } from '../lib/storage.ts';

export const METRICS = [
  { key: 'creativity', label: 'Creativity', hint: 'Fresh idea?' },
  { key: 'fun', label: 'Fun', hint: 'Pleasant to use?' },
  { key: 'difficulty', label: 'Difficulty', hint: '1 too easy · 3 just right · 5 too hard' },
  { key: 'effectiveness', label: 'Effectiveness', hint: 'Did it do its job?' },
  { key: 'clarity', label: 'Clarity', hint: 'Got it without words?' },
  { key: 'looks', label: 'Looks', hint: 'Eye candy?' },
] as const;
export type MetricKey = (typeof METRICS)[number]['key'];

export type Rating = { id: string; gadget: string; by: string; at: number; scores: Partial<Record<MetricKey, number>>; comment: string; sent?: number };

/** Screens and gadgets offered in the Rate tab. */
export const GADGETS = [
  { id: 'home', name: 'Home' },
  { id: 'question', name: 'Questions' },
  { id: 'refs', name: 'References' },
  { id: 'summary', name: 'Summary review' },
  { id: 'plan', name: 'Plan and pay' },
  { id: 'paid', name: 'Thank-you page' },
  { id: 'order', name: 'Order page' },
  { id: 'belt', name: 'Belt' },
  { id: 'hold', name: 'Hold to approve' },
  { id: 'cube', name: 'Cube and wordmark' },
] as const;

export function averages(all: Rating[], gadget: string): { count: number; scores: Partial<Record<MetricKey, number>> } {
  const mine = all.filter((r) => r.gadget === gadget);
  const scores: Partial<Record<MetricKey, number>> = {};
  for (const m of METRICS) {
    const vals = mine.map((r) => r.scores[m.key]).filter((v): v is number => typeof v === 'number');
    if (vals.length) scores[m.key] = Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
  }
  return { count: mine.length, scores };
}

type RatingsState = { ratings: Rating[]; rater: string; add(r: Rating): void; markSent(id: string, issue: number): void; setRater(n: string): void; remove(id: string): void };

const makeRatings = (name: string) => create<RatingsState>()(
  persist(
    (set) => ({
      ratings: [],
      rater: '',
      add: (r) => set((s) => ({ ratings: [r, ...s.ratings].slice(0, 1000) })),
      markSent: (id, issue) => set((s) => ({ ratings: s.ratings.map((r) => (r.id === id ? { ...r, sent: issue } : r)) })),
      setRater: (rater) => set({ rater }),
      remove: (id) => set((s) => ({ ratings: s.ratings.filter((r) => r.id !== id) })),
    }),
    { name, storage: createJSONStorage(safeStorage) },
  ),
);
const ratingsStores = new Map<string, ReturnType<typeof makeRatings>>();
/** The ratings store kept under `key` (store.ts `devKeys`; one per key, made on first use). */
export function ratingsStore(key: string): ReturnType<typeof makeRatings> {
  let s = ratingsStores.get(key);
  if (!s) ratingsStores.set(key, (s = makeRatings(key)));
  return s;
}
