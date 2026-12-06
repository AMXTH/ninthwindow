import type { Note } from './store.ts';
import { METRICS, type Rating } from './ratings.ts';

export const REPO = 'AMXTH/ninthwindow';

export function issueBody(n: Note): string {
  return [
    n.text,
    '',
    `— ${n.tag} · ${new Date(n.at).toISOString()}`,
    '',
    '```json',
    JSON.stringify(n.context, null, 2),
    '```',
  ].join('\n');
}

const titleOf = (n: Note) => (n.text.split('\n')[0] ?? '').trim().slice(0, 60) || `${n.tag} note`;

async function gh<T = unknown>(path: string, method: string, token: string, body: unknown, fetchImpl: typeof fetch): Promise<T> {
  if (!token) throw new Error('No GitHub token set');
  const res = await fetchImpl(`https://api.github.com/repos/${REPO}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`GitHub ${res.status}`);
  return (await res.json()) as T;
}

export async function sendNote(n: Note, token: string, fetchImpl: typeof fetch = fetch): Promise<{ issue: number }> {
  const labels = ['dev-note', n.tag, ...(n.priority ? ['high-priority'] : [])];
  const data = await gh<{ number: number }>('/issues', 'POST', token, { title: titleOf(n), body: issueBody(n), labels }, fetchImpl);
  return { issue: data.number };
}

export const needsUpdate = (n: Note) => !!n.sent && (n.updatedAt ?? 0) > (n.sent.at ?? 0);

export async function updateNoteIssue(n: Note, token: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  if (!n.sent) throw new Error('Note was never sent');
  await gh(`/issues/${n.sent.issue}`, 'PATCH', token, { title: titleOf(n), body: issueBody(n) }, fetchImpl);
  if (n.priority) await gh(`/issues/${n.sent.issue}/labels`, 'POST', token, { labels: ['high-priority'] }, fetchImpl);
}

/** "Nailed it": close the issue as done. */
export async function nailIssue(issue: number, token: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  await gh(`/issues/${issue}/labels`, 'POST', token, { labels: ['nailed'] }, fetchImpl);
  await gh(`/issues/${issue}`, 'PATCH', token, { state: 'closed', state_reason: 'completed' }, fetchImpl);
}

/** "More edits": comment with what to change, keep it open. */
export async function reviseIssue(issue: number, text: string, token: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  await gh(`/issues/${issue}/comments`, 'POST', token, { body: `**More edits requested**\n\n${text}` }, fetchImpl);
  await gh(`/issues/${issue}/labels`, 'POST', token, { labels: ['revise'] }, fetchImpl);
}

export async function sendRating(r: Rating, gadgetName: string, token: string, fetchImpl: typeof fetch = fetch): Promise<{ issue: number }> {
  const rows = METRICS.filter((m) => r.scores[m.key] !== undefined).map((m) => `| ${m.label} | ${r.scores[m.key]} |`);
  const body = [`Rating for **${gadgetName}** (\`${r.gadget}\`) by ${r.by || 'anonymous'}`, '', '| Metric | 1-5 |', '|---|---|', ...rows, '', r.comment].join('\n');
  const data = await gh<{ number: number }>('/issues', 'POST', token, { title: `Rating: ${gadgetName}`, body, labels: ['rating'] }, fetchImpl);
  return { issue: data.number };
}

export async function sendQueued(notes: Note[], token: string, mark: (id: string, issue: number) => void, fetchImpl: typeof fetch = fetch): Promise<{ sent: number; failed?: string }> {
  let sent = 0;
  for (const n of notes.filter((x) => !x.sent || needsUpdate(x)).sort((a, b) => a.at - b.at)) {
    try {
      if (n.sent) {
        await updateNoteIssue(n, token, fetchImpl);
        mark(n.id, n.sent.issue);
      } else {
        const r = await sendNote(n, token, fetchImpl);
        mark(n.id, r.issue);
      }
      sent++;
    } catch {
      return { sent, failed: n.id };
    }
  }
  return { sent };
}

export function notesAsText(notes: Note[]): string {
  return notes.map((n) => `## ${n.tag}: ${(n.text.split('\n')[0] ?? '').slice(0, 60)}\n\n${issueBody(n)}`).join('\n\n---\n\n');
}
