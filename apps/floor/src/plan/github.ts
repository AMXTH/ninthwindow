import { NOTES_REPO } from '@nw/devtools/github.ts';
import { PRI, type Note, type PlanData, type PlanDoc } from './model.ts';

/** Where the plan and the notes for Claude live in the private notes repo. */
export const PLAN_PATH = 'plan/plan.json';
export const PROGRESS_PATH = 'plan/progress.json';
export const notePath = (n: Pick<Note, 'id' | 'createdAt'>) => `plan/notes/${n.createdAt.slice(0, 10)}-${n.id.slice(0, 8)}.md`;

const url = (path: string) => `https://api.github.com/repos/${NOTES_REPO}/contents/${path}`;
const headers = (token: string) => ({ Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' });
const encode = (s: string) => { let b = ''; for (const x of new TextEncoder().encode(s)) b += String.fromCharCode(x); return btoa(b); };
const decode = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), (c) => c.charCodeAt(0)));

/** GitHub said no: the words for the owner. */
export class GitHubError extends Error {}
function refuse(status: number): never {
  throw new GitHubError(status === 401 ? 'Your GitHub token has run out. Add a new one in Dev tools (the tab at the side).'
    : status === 403 || status === 404 ? `Your GitHub token can't open ${NOTES_REPO}. Give it Contents: Read and write on that repo.`
      : `GitHub didn't answer properly (${status}). Try again in a moment.`);
}

async function read(path: string, token: string, f: typeof fetch): Promise<{ text: string; sha: string } | null> {
  const res = await f(url(path), { headers: headers(token), cache: 'no-store' });
  if (res.status === 404) {
    // GitHub answers 404 for a missing file and for a repo the token can't see: ask for the repo itself to tell them apart
    const repo = await f(`https://api.github.com/repos/${NOTES_REPO}`, { headers: headers(token) });
    return repo.ok ? null : refuse(repo.status);
  }
  if (!res.ok) refuse(res.status);
  const b = (await res.json()) as { content: string; sha: string };
  return { text: decode(b.content), sha: b.sha };
}

/** Writes a file, over the one there if any; nothing when it already says the same. */
async function write(path: string, text: string, message: string, token: string, f: typeof fetch): Promise<void> {
  const old = await read(path, token, f);
  if (old?.text === text) return;
  const res = await f(url(path), {
    method: 'PUT', headers: { ...headers(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, content: encode(text), ...(old ? { sha: old.sha } : {}) }),
  });
  if (!res.ok) refuse(res.status);
}

/** The plan Claude last wrote, or null when there is none yet. */
export async function pullPlan(token: string, f: typeof fetch = fetch): Promise<PlanDoc | null> {
  const file = await read(PLAN_PATH, token, f);
  if (!file) return null;
  try { return JSON.parse(file.text) as PlanDoc; } catch { throw new GitHubError('The plan file has a mistake in it. Ask Claude to check plan/plan.json.'); }
}

/** The owner's ticks and dates, so Claude knows them before writing the next plan. */
export const pushProgress = (d: PlanData, token: string, f: typeof fetch = fetch) =>
  write(PROGRESS_PATH, JSON.stringify({ planAsOf: d.plan?.asOf ?? null, ticks: Object.fromEntries(Object.entries(d.ticks).sort()), dates: d.dates }, null, 2) + '\n',
    'Plan: progress from the Floor', token, f);

/** A note as Claude reads it: the tidy version, then the owner's own words. */
export function noteFile(n: Note, windowName: string | null): string {
  const list = (title: string, items: string[]) => (items.length ? [`## ${title}`, ...items.map((x) => `- ${x}`), ''] : []);
  return [
    `# ${n.title ?? 'Note'}`, '', `- Window: ${windowName ?? 'General'}`, `- When: ${PRI[n.pri] ?? PRI[1]}`, `- Written: ${n.createdAt}`, `- Note id: ${n.id}`, '',
    ...list('Points', n.points), ...list('Still open', n.asks), '## In his own words', '', n.raw, '',
  ].join('\n');
}
export const sendNote = (n: Note, windowName: string | null, token: string, f: typeof fetch = fetch) =>
  write(notePath(n), noteFile(n, windowName), `Plan note: ${n.title ?? n.id.slice(0, 8)}`, token, f);
