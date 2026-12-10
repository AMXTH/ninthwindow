import { create } from 'zustand';

/** The choices for "Sign out when idle", in minutes. The default is 5. */
export const IDLE_CHOICES = [1, 5, 10, 15, 30] as const;
export const DEFAULT_IDLE_MINUTES = 5;

/** settings.idle_minutes as this phone knows it: loaded after sign-in, updated when the owner changes it. */
export const useIdleMinutes = create<{ minutes: number; set: (m: number) => void }>((set) => ({
  minutes: DEFAULT_IDLE_MINUTES,
  set: (minutes) => set({ minutes }),
}));

export type IdleTimer = {
  /** Any touch, key or scroll: starts the clock again (and cancels a warning). */
  activity(): void;
  /** The phone came back to the screen; `hiddenSince` is when it was hidden (ms). Signs out at once if it was too long, else the clock starts again from now. */
  resume(hiddenSince: number): void;
  stop(): void;
};

/**
 * After `minutes` without `activity()`, calls `onWarn` once; `warnSeconds` later, if there was no activity, `onSignOut`.
 * Starts running when created.
 */
export function createIdleTimer({ minutes, warnSeconds, now, onWarn, onSignOut }: {
  minutes: number; warnSeconds: number; now: () => number; onWarn: () => void; onSignOut: () => void;
}): IdleTimer {
  let warn: ReturnType<typeof setTimeout> | undefined;
  let out: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  const clear = () => { clearTimeout(warn); clearTimeout(out); };
  const signOut = () => {
    if (done) return;
    done = true;
    clear();
    onSignOut();
  };
  const start = () => {
    clear();
    warn = setTimeout(() => {
      onWarn();
      out = setTimeout(signOut, warnSeconds * 1000);
    }, minutes * 60_000);
  };
  start();
  return {
    activity() { if (!done) start(); },
    resume(hiddenSince) {
      if (done) return;
      if (now() - hiddenSince > minutes * 60_000) signOut();
      else start(); // mobile browsers freeze timers while hidden: count from now
    },
    stop() { done = true; clear(); },
  };
}
