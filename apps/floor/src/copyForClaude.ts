import { PLAN_NAME, type PlanId } from '@ninthwindow/shared';
import type { OwnerOrder } from './api.ts';

/**
 * The order as one Markdown block to paste into the Claude app: the plan, the summary cards with the client's notes,
 * the links with their notes, the photo count (photos are saved separately, never on the clipboard) and, once a
 * brief exists, its version and the changes used. No email or phone.
 */
export function copyForClaude(o: OwnerOrder): string {
  const { order } = o;
  const lines = [`# Order #${order.number} · ${PLAN_NAME[order.plan as PlanId] ?? order.plan}`, '## What they asked for'];
  for (const c of o.summary) {
    lines.push(`### ${c.title}`, c.text);
    if (c.note.trim()) lines.push(`> Client note: ${c.note.trim()}`);
  }
  if (o.refLinks.length) {
    lines.push('## Links', ...o.refLinks.map((l) => (l.note.trim() ? `- ${l.url} — ${l.note.trim()}` : `- ${l.url}`)));
  }
  lines.push('## Photos', `${o.photos.length} photo(s): saved separately.`);
  if (order.briefVersion > 0) lines.push(`Brief: version ${order.briefVersion}, ${order.briefChanges} of 3 changes used.`);
  return lines.join('\n');
}
