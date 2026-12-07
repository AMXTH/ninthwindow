export type EmailTemplate = 'draft_saved' | 'draft_reminder' | 'order_received' | 'order_moved' | 'hold_confirm' | 'owner_alert';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

interface Copy { subject: string; lines: string[]; cta?: { label: string; urlVar: string } }

// Vars used: link (resume/order link), name, number, stage, amount, date; owner_alert: count, orders (one per line).
const TEMPLATES: Record<EmailTemplate, (v: Record<string, string>) => Copy> = {
  draft_saved: () => ({
    subject: 'Your NinthWindow answers are saved',
    lines: ['Your answers are safe. Pick up where you left off any time in the next 7 days.'],
    cta: { label: 'Continue your brief', urlVar: 'link' },
  }),
  draft_reminder: () => ({
    subject: 'Your NinthWindow draft expires soon',
    lines: ['Your saved answers will be deleted in 2 days. Finish now and we will start your brief.'],
    cta: { label: 'Finish your brief', urlVar: 'link' },
  }),
  order_received: (v) => ({
    subject: `We have your order${v.number ? ` #${v.number}` : ''}`,
    lines: [`Thank you${v.name ? `, ${v.name}` : ''}. Your brief will be ready in up to 72 hours, often sooner.`],
    cta: { label: 'View your order', urlVar: 'link' },
  }),
  order_moved: (v) => ({
    subject: 'Your NinthWindow order has moved forward',
    lines: [`Your order is now: ${v.stage ?? 'in progress'}.`],
    cta: { label: 'View your order', urlVar: 'link' },
  }),
  hold_confirm: (v) => ({
    subject: 'Confirm your payment hold',
    lines: [`We will place a hold${v.amount ? ` of ${v.amount}` : ''} on your card. You are charged only when you approve the brief.`],
    cta: { label: 'Review and confirm', urlVar: 'link' },
  }),
  // To the owner (OWNER_EMAIL), from the daily job. Order numbers and reasons only: no client data, links or tokens.
  owner_alert: (v) => ({
    subject: `NinthWindow: ${v.count ?? 'some'} order${v.count === '1' ? ' needs' : 's need'} you`,
    lines: [
      'The payment webhook could not finish these paid orders:',
      ...(v.orders ?? '').split('\n').filter(Boolean),
      'Check the order events in Supabase and the webhook deliveries in the Stripe dashboard (setup.md, Troubleshooting).',
    ],
  }),
};

export function renderEmail(template: EmailTemplate, vars: Record<string, string>) {
  const c = TEMPLATES[template](vars);
  const url = c.cta ? vars[c.cta.urlVar] : undefined;
  const text = [...c.lines, ...(c.cta && url ? [`${c.cta.label}: ${url}`] : []), '', 'NinthWindow'].join('\n\n');
  const html = `<div style="font-family:Inter,Arial,sans-serif;background:#eef0f2;padding:24px;color:#141518">`
    + `<div style="max-width:480px;margin:0 auto;background:#fff;border-radius:16px;padding:24px">`
    + `<h1 style="font-family:Urbanist,Arial,sans-serif;font-size:20px;margin:0 0 12px">${esc(c.subject)}</h1>`
    + c.lines.map((l) => `<p style="margin:0 0 12px;line-height:1.5">${esc(l)}</p>`).join('')
    + (c.cta && url
      ? `<p style="margin:16px 0"><a href="${esc(url)}" style="display:inline-block;background:#3ccf9a;color:#141518;`
        + `text-decoration:none;font-weight:600;padding:12px 20px;border-radius:12px">${esc(c.cta.label)}</a></p>`
      : '')
    + `<p style="margin:16px 0 0;color:#5b6068">NinthWindow</p></div></div>`;
  return { subject: c.subject, html, text };
}

/** Sends via Resend. Throws a generic error on failure (no addresses or bodies in the message). */
export async function sendEmail(
  to: string,
  template: EmailTemplate,
  vars: Record<string, string>,
  opts: { apiKey: string; from: string },
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const { subject, html, text } = renderEmail(template, vars);
  const res = await fetchFn('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${opts.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: opts.from, to, subject, html, text }),
  });
  if (!res.ok) throw new Error(`email_failed_${res.status}`);
}
