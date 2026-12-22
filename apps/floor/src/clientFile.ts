import { PLAN_NAME, QUESTIONS, type PlanId } from '@ninthwindow/shared';
import type { ClientExport, ClientExportDraft, ClientExportOrder } from './api.ts';
import { dollars, stamp } from './screens/parts.tsx';
import { STAGE_WORDS } from './screens/stages.ts';

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const when = (iso: string | null | undefined) => (iso ? esc(stamp(iso)) : '');
const row = (k: string, v: string) => (v ? `<tr><th scope="row">${esc(k)}</th><td>${v}</td></tr>` : '');
const table = (rows: string[]) => (rows.join('') ? `<table>${rows.join('')}</table>` : '');
const part = (title: string, html: string) => (html ? `<h3>${esc(title)}</h3>${html}` : '');
const list = (items: string[]) => (items.length ? `<ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>` : '');
const words = (t: string | null | undefined) => (t?.trim() ? `<pre>${esc(t)}</pre>` : '');

/** The questionnaire's answers, under the questions as they were asked. */
function answers(a: unknown): string {
  if (!a || typeof a !== 'object') return '';
  const prompt = new Map(QUESTIONS.map((q) => [q.id, q.prompt]));
  return table(Object.entries(a).filter(([k]) => k !== 'ref_links').map(([k, v]) =>
    row(prompt.get(k) ?? k, esc(Array.isArray(v) ? v.join(', ') : v !== null && typeof v === 'object' ? JSON.stringify(v) : v))));
}

/** A signed link's file as a data: address, so the copy holds the file itself (the link dies in minutes). */
export async function embed(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(String(res.status));
  const blob = await res.blob();
  return new Promise((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => no(new Error('read'));
    r.readAsDataURL(blob);
  });
}

/**
 * The client's copy of everything we hold on them: one web page with their photos and brief PDFs inside it, which opens on
 * any phone or computer. `missing` counts the files that could not be put in; the page says so too.
 */
export async function clientFile(data: ClientExport, load: (url: string) => Promise<string> = embed): Promise<{ html: string; missing: number }> {
  let missing = 0;
  const file = async (url: string | null) => {
    if (!url) return null;
    try { return await load(url); } catch { missing++; return null; }
  };
  const photos = async (urls: string[]) => {
    const out: string[] = [];
    for (const u of urls) { const d = await file(u); if (d) out.push(`<img alt="Photo ${out.length + 1}" src="${esc(d)}">`); }
    return out.join('');
  };
  const asked = (o: ClientExportOrder | ClientExportDraft) =>
    part('Your answers', answers(o.answers))
    + part('Summary', o.summary.map((c) => `<p><b>${esc(c.title)}</b><br>${esc(c.text)}${c.note.trim() ? `<br><i>Your note: ${esc(c.note)}</i>` : ''}</p>`).join(''))
    + part('Your links', list(o.links.map((l) => esc(l.note.trim() ? `${l.url} (${l.note})` : l.url))));

  const order = async (o: ClientExportOrder) => {
    missing += o.missing;
    const briefs: string[] = [];
    for (const b of o.briefs) {
      const pdf = await file(b.pdfUrl);
      briefs.push(`<h4>Version ${b.version}, ${when(b.createdAt)}</h4>${pdf ? `<p><a download="brief-${o.number}-v${b.version}.pdf" href="${esc(pdf)}">Save the PDF</a></p>` : ''}${words(b.markdown)}`);
    }
    const rounds: string[] = [];
    for (const r of o.rounds) {
      const notes: string[] = [];
      for (const n of r.notes) notes.push(`${esc(n.text)}${n.photoUrl ? await photos([n.photoUrl]) : ''}`);
      rounds.push(`<h4>Round ${r.number}, ${when(r.sentAt)}</h4>${list(notes)}${r.rawWords ? `<p>As you said it:</p>${words(r.rawWords)}` : ''}`);
    }
    return `<section><h2>Order #${o.number}</h2>${table([
      row('First name', esc(o.firstName)), row('Email', esc(o.email)), row('Phone', esc(o.phone)), row('Agreed to texts', when(o.textsAgreedAt)),
      row('Plan', esc(PLAN_NAME[o.plan as PlanId] ?? o.plan)), row('Stage', esc(STAGE_WORDS[o.stage] ?? o.stage)),
      row('Brief fee', o.feeCents === null ? '' : dollars(o.feeCents)), row('Card hold', o.holdCents === null ? '' : dollars(o.holdCents)),
      row('Total', o.totalCents === null ? '' : dollars(o.totalCents)), row('Payment', esc((o.paymentState ?? '').replace(/_/g, ' '))),
      row('Ordered', when(o.createdAt)), row('Approved', when(o.approvedAt)), row('Delivered', when(o.deliveredAt)), row('Hosted until', when(o.hostedUntil)),
      row('App', esc(o.appUrl)), row('How you found us', esc(o.source)),
    ])}${asked(o)}${part('Your photos', await photos(o.photos))}${part('Your brief', briefs.join(''))}${
      part('Our drafts of your brief', o.drafts.map((d) => `<h4>Draft ${d.n}, ${when(d.createdAt)}</h4>${words(d.brief)}`).join(''))}${
      part('Build plan', words(o.buildPlan))}${
      part('Bigger version quoted', o.quote ? `${list(o.quote.items.map(esc))}<p>Total: ${dollars(o.quote.totalCents)}</p>` : '')}${
      part('Your notes', rounds.join(''))}${
      part('What we built', list(o.builds.map((b) => `${when(b.at)}: ${esc(b.summary)}`)))}</section>`;
  };
  const draft = async (d: ClientExportDraft) => {
    missing += d.missing;
    return `<section><h2>Saved answers, not ordered</h2>${table([row('Email', esc(d.email)), row('Phone', esc(d.phone)), row('Started', when(d.createdAt)),
      row('How you found us', esc(d.source))])}${asked(d)}${part('Your photos', await photos(d.photos))}</section>`;
  };

  const body: string[] = [];
  for (const o of data.orders) body.push(await order(o));
  for (const d of data.drafts) body.push(await draft(d));
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Your NinthWindow data</title><style>
body{font:16px/1.5 system-ui,sans-serif;color:#141518;background:#fff;max-width:760px;margin:0 auto;padding:24px 18px}
h2{margin-top:40px;border-top:2px solid #141518;padding-top:16px}h3{margin-top:28px}
table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:8px 6px;border-bottom:1px solid #d9dbdf;overflow-wrap:anywhere}th{width:40%}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;background:#f3f4f6;padding:12px;border-radius:8px}li,p{overflow-wrap:anywhere}
img{max-width:100%;height:auto;display:block;margin:10px 0;border-radius:8px}</style></head><body>
<h1>Your NinthWindow data</h1><p>This is what NinthWindow holds about you, saved ${when(new Date().toISOString())}. Stripe holds your card and payment details; we never see your full card number. We also keep a dated log of each order's steps, such as when the brief was sent.</p>
${missing ? `<p><b>${missing} ${missing === 1 ? 'file' : 'files'} couldn't be added to this copy.</b></p>` : ''}${body.join('\n')}</body></html>`;
  return { html, missing };
}
