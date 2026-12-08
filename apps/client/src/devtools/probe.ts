import { create } from 'zustand';

/**
 * Extra context a screen can report (question id, order stage, …); dev notes attach it automatically so a note
 * can be reproduced. Update it from an effect, not during render. Never put tokens, emails or names in here:
 * notes are sent to a public GitHub repo. The client uses the named keys; another app (the Floor) reports its own.
 */
export type ProbeCtx = { screen?: string; question?: string; stage?: string; phase?: string; [key: string]: string | undefined };

/** The client site's probe. */
export const useProbe = create<{ ctx: ProbeCtx; set(c: ProbeCtx): void }>((set) => ({
  ctx: {},
  set: (c) => set({ ctx: c }),
}));
