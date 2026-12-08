import type { StateStorage } from 'zustand/middleware';

/** localStorage, or memory when it is blocked (private mode, storage full, sandboxed iframe). */
export function safeStorage(): StateStorage {
  try {
    localStorage.setItem('nw.probe', '1');
    localStorage.removeItem('nw.probe');
    return localStorage;
  } catch {
    const m = new Map<string, string>();
    return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
  }
}
