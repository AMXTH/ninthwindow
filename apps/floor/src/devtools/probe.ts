import { create } from 'zustand';
import type { ProbeCtx } from '@nw/devtools/probe.ts';

/**
 * The Floor's probe: the screen on show and, on an order, its id. Dev notes attach it. App.tsx keeps it current. Never
 * put names, emails or phones in here: notes are sent to a public GitHub repo.
 */
export type FloorProbe = ProbeCtx & { screen?: 'signin' | 'floor' | 'orders' | 'order' | 'clients' | 'plan' | 'settings'; orderId?: string };

export const useFloorProbe = create<{ ctx: FloorProbe; set(c: FloorProbe): void }>((set) => ({
  ctx: {},
  set: (c) => set({ ctx: c }),
}));
