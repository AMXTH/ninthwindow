import { create } from 'zustand';

/**
 * Extra context a screen can report (question id, order stage, …); dev notes attach it automatically so a note
 * can be reproduced. Update it from an effect, not during render. Never put tokens, emails or names in here:
 * notes are sent to a public GitHub repo.
 */
export type ProbeCtx = { screen?: string; question?: string; stage?: string; phase?: string };

export const useProbe = create<{ ctx: ProbeCtx; set(c: ProbeCtx): void }>((set) => ({
  ctx: {},
  set: (c) => set({ ctx: c }),
}));
