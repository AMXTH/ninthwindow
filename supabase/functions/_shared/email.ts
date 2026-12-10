export type EmailTemplate = 'draft_saved' | 'draft_reminder' | 'order_received' | 'order_moved' | 'hold_confirm' | 'owner_alert' | 'owner_alert_one'
  | 'brief_ready' | 'brief_updated' | 'hold_lapsed' | 'brief_only_closed'
  // Plan 3a-2 Task 12: studio-report sends these; Task 14 writes their final copy.
  | 'app_delivered' | 'round_delivered' | 'app_handover';
/** A file sent with the email (Resend takes the content as base64). */
export type EmailAttachment = { filename: string; content: Uint8Array };

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** The pearl cube at the top of client emails: a PNG the site serves (Gmail shows no inline SVG). */
export const EMAIL_CUBE = 'https://ninthwindow.app/icons/email-cube.png';
/** Replies to client emails reach a person (ImprovMX forwards team@ to the owner). */
export const REPLY_TO = 'team@ninthwindow.app';
/** A summary card as an email shows it: what the client asked for, in their summary's words. */
export type EmailCard = { title: string; text: string };
const MAX_CARDS = 20;
const MAX_CARD_TEXT = 600;

interface Copy {
  subject: string;
  lines: string[];
  /** Numbered steps under "What happens next". */
  steps?: string[];
  /** Heading over the cards, when the email is given any. */
  cardsHeading?: string;
  cta?: { label: string; urlVar: string };
  /** Lines after the button. */
  after?: string[];
  /** Internal emails (to the owner) have no cube and no reply-to. */
  internal?: boolean;
}

// Vars used: link (resume/order link), name, number, stage, amount, date; owner_alert: count, orders (one per line);
// brief_*: left (brief changes left), final ('1' once all 3 are used), hold_expired ('1' when the card hold ran out),
// until (the second chance's last day, spec §13: Confirm your card becomes the button); hold_lapsed: until.

/** spec §6: the client's brief, with the changes left (or the final wording) and the approve-by date. */
function briefCopy(subject: string, intro: string, v: Record<string, string>): Copy {
  const by = v.date ? `Approve by ${v.date}` : '';
  return {
    subject,
    lines: [
      `${intro} for order #${v.number ?? ''} is attached as a PDF to keep.`,
      ...(v.final
        ? [...(by ? [`${by}.`] : []),
          'This is your final brief. Approve it, and small tweaks can still happen in your build rounds. Or decline, and you keep the brief.']
        : [`${v.left ?? '3'} of 3 brief changes left${by ? ` · ${by}` : ''}`, 'Want something changed? Just reply to this email.']),
      ...(v.hold_expired ? ['Your card hold ran out. Confirm your card on your order page to keep your order.'] : []),
      ...(v.hold_expired && v.until ? [`Do this by ${v.until}.`] : []),
    ],
    cta: { label: v.hold_expired && v.until ? 'Confirm your card' : 'Read and approve your brief', urlVar: 'link' },
  };
}
const TEMPLATES: Record<EmailTemplate, (v: Record<string, string>) => Copy> = {
  brief_ready: (v) => briefCopy('Your NinthWindow brief is ready', 'Your brief', v),
  brief_updated: (v) => briefCopy('Your NinthWindow brief was updated', 'Your updated brief', v),
  // spec §13: the one second chance, then the brief-only close.
  hold_lapsed: (v) => ({
    subject: 'Your card hold ran out',
    lines: [
      'Your card hold ran out — confirm your card to keep your order.',
      ...(v.until ? [`Do this by ${v.until}.`] : []),
      `For order #${v.number ?? ''}, we hold the same amount again only when you confirm. You are charged only when you approve the brief.`,
    ],
    cta: { label: 'Confirm your card', urlVar: 'link' },
    after: ["If you don't confirm, the order closes and you keep your brief."],
  }),
  brief_only_closed: (v) => ({
    subject: 'Your NinthWindow order is closed',
    lines: [
      'Your order is closed. Your brief is yours to keep. You can start a new order any time.',
      `Order #${v.number ?? ''}: nothing more is charged.`,
    ],
    cta: { label: 'Read your brief', urlVar: 'link' },
  }),
  // Plan 3a-2 (studio-report). Placeholder copy: Task 14 writes the final wording (Install, the talk-through line, How
  // it works). Vars: link (order page), number, app (the app's address), rounds ('2' or '2 and 3'), until (hosted
  // until, a day), extra (settings.handover_extra, the owner's own block).
  app_delivered: (v) => ({
    subject: 'Your app is ready',
    lines: [
      `Your app for order #${v.number ?? ''} is ready.`,
      ...(v.app ? [`Open it on your phone: ${v.app}`] : []),
      "Want something changed? Open your app's notes, say or type what you'd like, and send it as a round.",
    ],
    cta: { label: 'Open your order page', urlVar: 'link' },
  }),
  round_delivered: (v) => ({
    subject: 'Your changes are in your app',
    lines: [
      v.rounds ? `Round ${v.rounds} for order #${v.number ?? ''} is in your app now.` : `Your changes for order #${v.number ?? ''} are in your app now.`,
      'Open your app to see them.',
    ],
    cta: { label: 'Open your order page', urlVar: 'link' },
  }),
  app_handover: (v) => ({
    subject: 'Your app is finished',
    lines: [
      `Your app for order #${v.number ?? ''} is finished. Download it, with its code, from your order page.`,
      ...(v.until ? [`We keep it online for you until ${v.until}.`] : []),
    ],
    cta: { label: 'Download your app', urlVar: 'link' },
    ...(v.extra ? { after: [v.extra] } : {}),
  }),
  draft_saved: () => ({
    subject: 'Your NinthWindow answers are saved',
    lines: ['Your answers are safe. Pick up where you left off any time in the next 7 days.'],
    cardsHeading: "Here's what you've told us so far",
    cta: { label: 'Continue your brief', urlVar: 'link' },
  }),
  draft_reminder: () => ({
    subject: 'Your NinthWindow draft expires soon',
    lines: ['Your saved answers will be deleted in 2 days. Finish now and we will start your brief.'],
    cta: { label: 'Finish your brief', urlVar: 'link' },
  }),
  order_received: (v) => ({
    subject: `We have your order${v.number ? ` #${v.number}` : ''}`,
    lines: [`Thank you${v.name ? `, ${v.name}` : ''}.`, 'Your brief will be ready in up to 72 hours, often sooner.'],
    steps: [
      'We write your brief: a plan of your app.',
      "You read it on your order page. Approve, and we charge the amount we're holding; decline, and the hold is released and you keep the brief.",
      "We build it, you test it with your plan's rounds of changes, and you get your app and its code.",
    ],
    cardsHeading: 'What you asked for',
    cta: { label: 'View your order', urlVar: 'link' },
    after: ['Questions? Just reply to this email.'],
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
    internal: true,
    subject: `NinthWindow: ${v.count ?? 'some'} order${v.count === '1' ? ' needs' : 's need'} you`,
    lines: [
      'The payment webhook could not finish these paid orders:',
      ...(v.orders ?? '').split('\n').filter(Boolean),
      'Check the order events in Supabase and the webhook deliveries in the Stripe dashboard (setup.md, Troubleshooting).',
    ],
  }),
  // To the owner (OWNER_EMAIL): the Pushover fallback. One line, the alert title only (kind, order number, plan).
  owner_alert_one: (v) => ({
    internal: true,
    subject: `NinthWindow: ${v.title ?? 'alert'}`,
    lines: [v.title ?? 'alert'],
  }),
};

const P = 'margin:0 0 12px;line-height:1.5';
const H2 = 'font-family:Urbanist,Arial,sans-serif;font-size:16px;margin:20px 0 8px';
const cut = (t: string) => (t.length > MAX_CARD_TEXT ? `${t.slice(0, MAX_CARD_TEXT)}…` : t);

export function renderEmail(template: EmailTemplate, vars: Record<string, string>, cards: EmailCard[] = []) {
  const c = TEMPLATES[template](vars);
  const url = c.cta ? vars[c.cta.urlVar] : undefined;
  const shown = c.cardsHeading
    ? cards.slice(0, MAX_CARDS).map((k) => ({ title: k.title.trim(), text: cut(k.text.trim()) })).filter((k) => k.text)
    : [];
  const after = c.after ?? [];

  const text = [
    ...c.lines,
    ...(c.steps ? ['What happens next', ...c.steps.map((s, i) => `${i + 1}. ${s}`)] : []),
    ...(c.cta && url ? [`${c.cta.label}: ${url}`] : []),
    ...(shown.length ? [c.cardsHeading!, ...shown.map((k) => `${k.title}\n${k.text}`)] : []),
    ...after,
    '', 'NinthWindow',
  ].join('\n\n');

  const html = `<div style="font-family:Inter,Arial,sans-serif;background:#eef0f2;padding:24px;color:#141518">`
    + `<div style="max-width:480px;margin:0 auto;background:#fff;border-radius:16px;padding:24px">`
    + (c.internal ? '' : `<p style="margin:0 0 8px;text-align:center"><img src="${EMAIL_CUBE}" width="120" height="120" alt="NinthWindow" style="display:inline-block;border:0"></p>`)
    + `<h1 style="font-family:Urbanist,Arial,sans-serif;font-size:20px;margin:0 0 12px">${esc(c.subject)}</h1>`
    + c.lines.map((l) => `<p style="${P}">${esc(l)}</p>`).join('')
    + (c.steps
      ? `<h2 style="${H2}">What happens next</h2><ol style="margin:0 0 12px;padding-left:20px;line-height:1.5">`
        + c.steps.map((s) => `<li style="margin:0 0 6px">${esc(s)}</li>`).join('') + '</ol>'
      : '')
    + (c.cta && url
      ? `<p style="margin:16px 0"><a href="${esc(url)}" style="display:inline-block;background:#3ccf9a;color:#141518;`
        + `text-decoration:none;font-weight:600;padding:12px 20px;border-radius:12px">${esc(c.cta.label)}</a></p>`
      : '')
    + (shown.length
      ? `<h2 style="${H2}">${esc(c.cardsHeading!)}</h2>`
        + shown.map((k) => `<div style="background:#f4f5f7;border-radius:12px;padding:12px 14px;margin:0 0 8px">`
          + `<p style="margin:0 0 4px;font-weight:600;font-size:14px">${esc(k.title)}</p>`
          + `<p style="margin:0;line-height:1.5;white-space:pre-wrap">${esc(k.text)}</p></div>`).join('')
      : '')
    + after.map((l) => `<p style="margin:16px 0 0;line-height:1.5">${esc(l)}</p>`).join('')
    + `<p style="margin:16px 0 0;color:#5b6068">NinthWindow</p></div></div>`;
  return { subject: c.subject, html, text, internal: !!c.internal };
}

function base64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Sends via Resend. Throws a generic error on failure (no addresses or bodies in the message). */
export async function sendEmail(
  to: string,
  template: EmailTemplate,
  vars: Record<string, string>,
  opts: { apiKey: string; from: string; attachments?: EmailAttachment[] },
  fetchFn: typeof fetch = fetch,
  cards: EmailCard[] = [],
): Promise<void> {
  const { subject, html, text, internal } = renderEmail(template, vars, cards);
  const res = await fetchFn('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${opts.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from: opts.from, to, subject, html, text, ...(internal ? {} : { reply_to: REPLY_TO }),
      ...(opts.attachments?.length ? { attachments: opts.attachments.map((a) => ({ filename: a.filename, content: base64(a.content) })) } : {}),
    }),
  });
  if (!res.ok) throw new Error(`email_failed_${res.status}`);
}
