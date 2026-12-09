/**
 * Photos and documents attached to a dev note. Notes go to a public repo, so the files go to a private one
 * (github.ts `NOTES_REPO`) and the issue carries only their names and links. Until a note is sent, each file waits on
 * this device in IndexedDB (localStorage is far too small for photos); once uploaded its copy here is deleted.
 */

/** What a note keeps about each attached file. `path` is set once it is in the private repo. */
export type NoteFile = { id: string; name: string; type: string; size: number; path?: string };

export const MAX_FILES = 5;
export const MAX_BYTES = 10 * 1024 * 1024;
/** What the file picker offers: photos (camera or gallery) and everyday documents. */
export const ACCEPT = 'image/*,application/pdf,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.md';

/** 'Screen shot 1 (final).PNG' -> 'screen-shot-1-final.png': safe in a repo path and a URL. */
export function safeName(raw: string): string {
  const name = raw.slice(Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\')) + 1);
  const dot = name.lastIndexOf('.');
  const base = (dot > 0 ? name.slice(0, dot) : name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) : '';
  return `${base || 'file'}${ext ? `.${ext}` : ''}`;
}

/** '850 KB', '2.4 MB' */
export const sizeWords = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/**
 * Which of `picked` may join a note that already has `have` files: in order, while there is room, each at most
 * MAX_BYTES. `refused` says in plain words what was left out (empty when nothing was).
 */
export function pickable(picked: readonly File[], have: number): { ok: File[]; refused: string } {
  const ok: File[] = [];
  const big: string[] = [];
  let full = 0;
  for (const f of picked) {
    if (f.size > MAX_BYTES) big.push(f.name);
    else if (have + ok.length >= MAX_FILES) full++;
    else ok.push(f);
  }
  const parts = [
    ...(big.length ? [`${big.join(', ')}: over ${sizeWords(MAX_BYTES)}`] : []),
    ...(full ? [`${full} more: ${MAX_FILES} files a note at most`] : []),
  ];
  return { ok, refused: parts.length ? `Left out ${parts.join('; ')}` : '' };
}

/** The repo path a file is uploaded to: one folder per day, the note and file ids keep every path unique. */
export const filePath = (noteId: string, f: NoteFile, at: number) =>
  `notes/${new Date(at).toISOString().slice(0, 10)}/${noteId}-${f.id}-${safeName(f.name)}`;

/** A file's content as base64 (what GitHub's contents API takes). */
export function base64Of(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).slice(String(r.result).indexOf(',') + 1));
    r.onerror = () => reject(r.error ?? new Error('read failed'));
    r.readAsDataURL(blob);
  });
}

// ---- the files waiting on this device (IndexedDB, or memory where IndexedDB is unavailable) ----

const DB = 'nw.devtools.files';
const STORE = 'files';
const memory = new Map<string, Blob>();
const key = (noteId: string, fileId: string) => `${noteId}/${fileId}`;

let opening: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  opening ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}

function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return db().then((d) => new Promise<T>((resolve, reject) => {
    if (!d) return reject(new Error('no IndexedDB'));
    const req = fn(d.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error);
  }));
}

/** Keeps a picked file on this device until it is uploaded. */
export async function keepFile(noteId: string, fileId: string, blob: Blob): Promise<void> {
  try { await run('readwrite', (s) => s.put(blob, key(noteId, fileId))); } catch { memory.set(key(noteId, fileId), blob); }
}

/** The kept copy of a file, or undefined when this device no longer has it. */
export async function keptFile(noteId: string, fileId: string): Promise<Blob | undefined> {
  try {
    const b = await run<Blob | undefined>('readonly', (s) => s.get(key(noteId, fileId)));
    return b ?? memory.get(key(noteId, fileId));
  } catch {
    return memory.get(key(noteId, fileId));
  }
}

/** Forgets the kept copy (after upload, or when the file or its note is removed). */
export async function dropFile(noteId: string, fileId: string): Promise<void> {
  memory.delete(key(noteId, fileId));
  try { await run('readwrite', (s) => s.delete(key(noteId, fileId))); } catch { /* memory only */ }
}
