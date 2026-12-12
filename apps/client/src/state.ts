import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { Answers, PlanId, SummaryCard } from '@ninthwindow/shared';
import { safeStorage } from './lib/storage.ts';

/**
 * A reference photo the server issued a slot for (`drafts/<id>/<n>.jpg`). The server owns the real list;
 * `api.resumeDraft` adapts its paths to this shape. Thumbnails stay in memory, not here.
 */
export type Upload = { path: string };
/**
 * The summary as this phone last saw it. `answersKey` fingerprints the answers it was made from (Summary asks the
 * server again only when they change, so edits to a fallback summary are not lost); `ticked` are the cards the client
 * marked right (✓), which only this screen needs.
 */
export type Summary = { cards: SummaryCard[]; fallback: boolean; answersKey?: string; ticked?: string[] };

export const MAX_ROUNDS = 10;

type FlowData = {
  resumeToken: string | null;
  answers: Answers;
  uploads: Upload[];
  summary: Summary | null;
  roundsLeft: number;
  plan: PlanId | null;
  email: string;
  firstName: string;
  /** Which widget app sent the client here (`#start-<app>`), for the owner's funnel numbers. */
  source: string | null;
  /**
   * The Checkout Session this phone came back from (`#paid-<id>`) while its order is not yet confirmed. Plan refuses a
   * second checkout until the client checks that order or chooses to pay for another brief (a slow webhook must not
   * lead to a second, unnoticed payment). Cleared by reset() once the order link arrives.
   */
  paidSession: string | null;
  /** The Clickable preview tick on Plan: kept so a reload or a trip back to the summary does not lose it. */
  preview: boolean;
};

type FlowActions = {
  setResumeToken(t: string | null): void;
  setAnswer(id: string, value: Answers[string]): void;
  setAnswers(a: Answers): void;
  setUploads(u: Upload[]): void;
  setSummary(s: Summary | null): void;
  setRoundsLeft(n: number): void;
  setPlan(p: PlanId | null): void;
  setEmail(e: string): void;
  setFirstName(n: string): void;
  setSource(s: string | null): void;
  setPaidSession(id: string | null): void;
  setPreview(on: boolean): void;
  /** Forget the whole draft on this device (after payment, or "start over"). */
  reset(): void;
};

export type Flow = FlowData & FlowActions;

const EMPTY: FlowData = {
  resumeToken: null,
  answers: {},
  uploads: [],
  summary: null,
  roundsLeft: MAX_ROUNDS,
  plan: null,
  email: '',
  firstName: '',
  source: null,
  paidSession: null,
  preview: false,
};

/** The card-update cap before 2026-12-07 (3 batch rewrites); phones saved then are on persist version 1. */
const OLD_MAX_ROUNDS = 3;

/** Saved state from an older version: version 1 counted against a cap of 3, so it gets the difference to 10. */
export function migrateFlow(saved: unknown, version: number): Partial<FlowData> {
  const s = (saved ?? {}) as Partial<FlowData>;
  if (version >= 2) return s;
  const left = typeof s.roundsLeft === 'number' ? s.roundsLeft : OLD_MAX_ROUNDS;
  return { ...s, roundsLeft: Math.min(MAX_ROUNDS, Math.max(0, left) + (MAX_ROUNDS - OLD_MAX_ROUNDS)) };
}

// Its own module, so the Dev tools (shared with the Floor) can use it without this app's stores.
export { safeStorage };

/**
 * The client's draft, kept on this phone so a lost tab or signal loses nothing. The order token is deliberately
 * NOT here: it lives only in the URL (`#order-<token>`), never in storage.
 */
export const useFlow = create<Flow>()(
  persist(
    (set) => ({
      ...EMPTY,
      setResumeToken: (resumeToken) => set({ resumeToken }),
      setAnswer: (id, value) => set((s) => ({ answers: { ...s.answers, [id]: value } })),
      setAnswers: (answers) => set({ answers }),
      setUploads: (uploads) => set({ uploads }),
      setSummary: (summary) => set({ summary }),
      setRoundsLeft: (roundsLeft) => set({ roundsLeft }),
      setPlan: (plan) => set({ plan }),
      setEmail: (email) => set({ email }),
      setFirstName: (firstName) => set({ firstName }),
      setSource: (source) => set({ source }),
      setPaidSession: (paidSession) => set({ paidSession }),
      setPreview: (preview) => set({ preview }),
      reset: () => set({ ...EMPTY }),
    }),
    {
      name: 'nw-flow',
      version: 2,
      migrate: (saved, version) => migrateFlow(saved, version) as Flow,
      storage: createJSONStorage(safeStorage),
      partialize: ({ resumeToken, answers, uploads, summary, roundsLeft, plan, email, firstName, source, paidSession, preview }): FlowData =>
        ({ resumeToken, answers, uploads, summary, roundsLeft, plan, email, firstName, source, paidSession, preview }),
    },
  ),
);
