import type { OwnerOrder } from '../api.ts';

/** The order screen's fold-out sections (plan 3a-3 §7). */
export type Section = 'asked' | 'brief' | 'preview' | 'path2' | 'build' | 'rounds' | 'handover' | 'money' | 'sent' | 'timeline';

/** The sections top to bottom as the order screen draws them. */
const SCREEN_ORDER: Section[] = ['asked', 'brief', 'preview', 'path2', 'build', 'handover', 'rounds', 'money', 'sent', 'timeline'];
const firstLit = (lit: Set<Section>) => SCREEN_ORDER.find((s) => lit.has(s));

const HOUR = 3_600_000;
const t = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN);
const briefStage = (v: OwnerOrder) => v.order.stage === 'submitted' || v.order.stage === 'brief';
/** When the latest brief went to the client, or -Infinity when none has. */
const lastSent = (v: OwnerOrder) => (v.briefs.length ? Math.max(...v.briefs.map((b) => t(b.createdAt))) : -Infinity);

/**
 * The sections that need the owner now, each lit amber on the order screen:
 * - brief (stage submitted or brief): the newest draft is ready or failed and came after the last brief sent; or, before
 *   any brief is sent (submitted), the brief is due within 24 h or overdue;
 * - preview (with the add-on, stage submitted or brief): no ok sketch yet, or an ok sketch newer than the last brief sent;
 * - build: a build to check (testing);
 * - rounds: a round queued or to check (testing), or a flagged line on an open round not yet ruled on;
 * - handover: ready and not sent;
 * - money: the $20 preview owed back, or a refund that did not finish (refunding);
 * - path2 (Plan 4a): a queued full build while a slot is free (the owner can start it), or a finishing one (the second
 *   half is paid: the owner delivers the finished app).
 */
export function attention(v: OwnerOrder, now = Date.now()): Set<Section> {
  const lit = new Set<Section>();
  const o = v.order;
  const sentAt = lastSent(v);
  if (briefStage(v)) {
    const newest = v.drafts?.[0];
    const draftWaits = !!newest && (newest.status === 'ready' || newest.status === 'failed') && t(newest.createdAt) > sentAt;
    const due = o.stage === 'submitted' && !!o.dueAt && t(o.dueAt) - now <= 24 * HOUR;
    if (draftWaits || due) lit.add('brief');
    if (v.addPreview) {
      const ok = (v.sketches ?? []).filter((s) => s.status === 'ok');
      if (ok.length === 0 || ok.some((s) => t(s.createdAt) > sentAt)) lit.add('preview');
    }
  }
  if (o.stage === 'testing') lit.add('build');
  const open = (v.rounds ?? []).filter((r) => r.status !== 'delivered' && r.status !== 'returned');
  if (open.some((r) => r.status === 'queued' || r.status === 'testing' || r.notes.some((n) => n.flagged && n.ruling === null))) lit.add('rounds');
  if (v.handover && !v.handover.sentAt) lit.add('handover');
  if (v.previewRefund === 'owed' || o.paymentState === 'refunding') lit.add('money');
  const s = v.path2Settings;
  if (v.path2?.state === 'queued' && s && s.busy < s.slots) lit.add('path2');
  if (v.path2?.state === 'finishing') lit.add('path2');
  return lit;
}

/**
 * What is open on arrival: the first lit section in screen order (the others keep their light but start closed); with
 * none lit, the stage's main section (The brief while the brief is
 * made, Build from approval to testing, Handover once it is ready). Rounds opens only when lit (#36).
 */
export function initialOpen(v: OwnerOrder, now = Date.now()): Set<Section> {
  const lit = attention(v, now);
  const first = firstLit(lit);
  if (first) return new Set([first]);
  switch (v.order.stage) {
    case 'submitted': case 'brief': return new Set(['brief']);
    case 'approved': case 'building': case 'testing': return new Set(['build']);
    case 'full_build': return new Set(['path2']);
    case 'delivered': return new Set(v.handover ? ['handover'] : []);
    default: return new Set();
  }
}

/** The open sections kept on the phone for one order: kept until the order's stage changes. */
export type Kept = { stage: string; open: Section[]; lit: Section[] };

/**
 * The sections to show open now. Nothing kept, or kept at another stage: `initialOpen`. Otherwise what the owner left
 * open, plus the first lit section if it has just lit (a draft that has just landed opens itself; one the owner closed while lit
 * stays closed; a later one in screen order stays closed with its light).
 */
export function nextOpen(v: OwnerOrder, kept: Kept | null, now = Date.now()): Set<Section> {
  if (!kept || kept.stage !== v.order.stage) return initialOpen(v, now);
  const open = new Set(kept.open);
  const lit = attention(v, now);
  const first = firstLit(lit);
  if (first && !kept.lit.includes(first)) open.add(first);
  return open;
}
