// Variable specifier: resolved at runtime only, so root-level `deno test` needs no npm install.
const SUPABASE_SPEC = 'npm:@supabase/supabase-js@2';

export interface DraftRow {
  id: string;
  resume_hash: string;
  email: string | null;
  answers: unknown;
  uploads: unknown;
  summary: unknown;
  plan: string | null;
  source: string | null;
  expires_at: string; // ISO
}

export type DraftPatch = Partial<Omit<DraftRow, 'id'>>;
export type VisitKind = 'open' | 'start' | 'save' | 'summary' | 'checkout' | 'paid';

/** The operations edge functions need. Real impl: supabase-js service role; tests use fakes. */
export interface Db {
  /** Atomically increments and returns the counter for (key, windowStart). */
  hitRate(key: string, windowStart: Date): Promise<number>;
  findDraftByHash(hash: string): Promise<DraftRow | null>;
  insertDraft(row: Omit<DraftRow, 'id'>): Promise<void>;
  updateDraft(hash: string, patch: DraftPatch): Promise<void>;
  insertVisit(kind: VisitKind, source: string | null): Promise<void>;
}

function must<T>(r: { data: T; error: unknown }): T {
  if (r.error) throw new Error('db_error');
  return r.data;
}

export function createDb(url: string, serviceRoleKey: string): Db {
  // Lazy import keeps tests (which use fakes) free of the npm dependency.
  let client: Promise<any> | undefined;
  const get = () => client ??= import(SUPABASE_SPEC).then((m) =>
    m.createClient(url, serviceRoleKey, { auth: { persistSession: false } }));
  return {
    async hitRate(key, windowStart) {
      return must(await (await get()).rpc('hit_rate', { p_key: key, p_window: windowStart.toISOString() })) as number;
    },
    async findDraftByHash(hash) {
      const r = await (await get()).from('drafts').select('id,resume_hash,email,answers,uploads,summary,plan,source,expires_at')
        .eq('resume_hash', hash).maybeSingle();
      return must(r) as DraftRow | null;
    },
    async insertDraft(row) {
      must(await (await get()).from('drafts').insert(row));
    },
    async updateDraft(hash, patch) {
      must(await (await get()).from('drafts').update({ ...patch, updated_at: new Date().toISOString() }).eq('resume_hash', hash));
    },
    async insertVisit(kind, source) {
      must(await (await get()).from('visits').insert({ kind, source }));
    },
  };
}

/** Wires the real Db from function secrets. */
export function dbFromEnv(env: (k: string) => string | undefined = (k) => Deno.env.get(k)): Db {
  return createDb(env('SUPABASE_URL')!, env('SUPABASE_SERVICE_ROLE_KEY')!);
}

/** In-memory Db for tests (also usable by later functions' tests). */
export function createFakeDb(): Db & { drafts: DraftRow[]; visits: { kind: VisitKind; source: string | null }[]; hits: Map<string, number> } {
  const drafts: DraftRow[] = [];
  const visits: { kind: VisitKind; source: string | null }[] = [];
  const hits = new Map<string, number>();
  return {
    drafts, visits, hits,
    hitRate(key, w) {
      const k = `${key}|${w.toISOString()}`;
      const n = (hits.get(k) ?? 0) + 1;
      hits.set(k, n);
      return Promise.resolve(n);
    },
    findDraftByHash: (h) => Promise.resolve(drafts.find((d) => d.resume_hash === h) ?? null),
    insertDraft(row) {
      drafts.push({ id: crypto.randomUUID(), ...row });
      return Promise.resolve();
    },
    updateDraft(h, patch) {
      const d = drafts.find((x) => x.resume_hash === h);
      if (d) Object.assign(d, patch);
      return Promise.resolve();
    },
    insertVisit(kind, source) {
      visits.push({ kind, source });
      return Promise.resolve();
    },
  };
}
