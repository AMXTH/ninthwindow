export type EmailTemplate = 'draft_saved' | 'draft_reminder' | 'order_received' | 'order_moved' | 'hold_confirm' | 'owner_alert' | 'owner_alert_one'
  | 'brief_ready' | 'brief_updated' | 'hold_lapsed' | 'brief_only_closed'
  // Plan 3a-2: the order path
  | 'app_delivered' | 'round_received' | 'round_delivered' | 'app_handover' | 'hosting_ending' | 'order_refunded'
  // Plan 4a: the full (Path 2) build's two halves
  | 'path2_started' | 'path2_halfway' | 'path2_delivered';
import type { OfferCard } from './offer.ts';

/** A file sent with the email (Resend takes the content as base64). */
export type EmailAttachment = { filename: string; content: Uint8Array };

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** The pearl cube at the top of client emails: a PNG the site serves (Gmail shows no inline SVG). */
export const EMAIL_CUBE = 'https://ninthwindow.app/icons/email-cube.png';
/** Replies to client emails reach a person (ImprovMX forwards team@ to the owner). */
export const REPLY_TO = 'team@ninthwindow.app';
/** A summary card as an email shows it: what the client asked for, in their summary's words. */
export type EmailCard = { title: string; text: string };
/** An email shows a short taste of what they asked for; the order page has all of it. */
const MAX_CARDS = 6;
const MAX_CARD_TEXT = 200;
export const CARDS_MORE = 'See all of it on your order page.';

interface Copy {
  subject: string;
  lines: string[];
  /** Plain links right after the lines (a var that is empty leaves its link out). */
  leadLinks?: { label: string; urlVar: string }[];
  /** Headed lists after those (the halfway check's "Built so far" and "Still to build"); an empty list is left out. */
  lists?: { heading: string; items: string[] }[];
  /** Lines just before the button. */
  ask?: string[];
  /** Numbered steps under "What happens next". */
  steps?: string[];
  /** Heading over the cards, when the email is given any. */
  cardsHeading?: string;
  cta?: { label: string; urlVar: string };
  /** A boxed card after the button: a title, its items as a list, then its lines (the brief's Path 2 quote). */
  box?: OfferCard;
  /** Lines after the button. */
  after?: string[];
  /** Plain links after those lines (a var that is empty leaves its link out). */
  links?: { label: string; urlVar: string }[];
  /** Internal emails (to the owner) have no cube and no reply-to. */
  internal?: boolean;
}

// Vars used: plan (order_received, app_delivered: 'basic' gets the Plan 4a copy), link (resume/order link), name, number, stage, amount, date; owner_alert: count, orders (one per line);
// brief_*: left (brief changes left), final ('1' once all 3 are used), hold_expired ('1' when the card hold ran out),
// until (the second chance's last day, spec §13: Confirm your card becomes the button), sketch (the Clickable preview's
// address, plan 3a-3 §5: only an ok sketch, sent with the owner's Send brief; empty leaves the link out), offer_title,
// offer_items and offer_lines (the Path 2 card, Plan 4a: items and lines one per line; see offerVars); hold_lapsed: until.

/** The brief email's vars for a Path 2 card (none for null: the brief goes out without one). */
export function offerVars(card: OfferCard | null | undefined): Record<string, string> {
  return card ? { offer_title: card.title, offer_items: card.items.join('\n'), offer_lines: card.lines.join('\n') } : {};
}
/** **bold** in already-escaped text (the draft's suggestions are "a bold name and a short reason"). */
const boldMd = (html: string) => html.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
const lines = (v: string | undefined) => (v ?? '').split('\n').map((l) => l.trim()).filter(Boolean);

/** Plan 3 design §5: how rounds work, in the delivery email and each "We've got your round". */
export const ROUNDS_LINE = "Send a round whenever you're ready. Each joins our queue and comes back within 24 hours. You can send another while one is in the queue.";
/** Plan 4a: what a $39 (basic) client is asked to do once the app is delivered. */
export const CHECK_LINE = "Check it works. If something's broken, tell us once and we'll fix it.";
/** The order email's notice that Checkout saved the card (the plan screen says the same before payment). */
export const CARD_SAVED_LINE = "Your card is saved with Stripe so we can place the hold. We won't use it for anything you haven't agreed to.";
/** Plan 3a-2 spec §2: the talk-through surprise, in the delivery email and on the order page. */
export const TALK_LINE = 'New: you can just talk your changes through. Tap the mic in your app.';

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
    ...(v.offer_title ? { box: { title: v.offer_title, items: lines(v.offer_items), lines: lines(v.offer_lines) } } : {}),
    links: [{ label: 'Tap through your preview', urlVar: 'sketch' }],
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
  // Plan 3a-2: the order path (studio-report, client-notes, the daily job, Cancel and refund). Vars: link (the order
  // page), how (the order page opening on How it works), number, until (a client deadline or day, in the order page's
  // style), round (one round's number), due (when it comes back), rounds ('2' or '2 and 3'), extra
  // (settings.handover_extra, the owner's own block: paragraphs split on blank lines), amount and fee (refunds).
  app_delivered: (v) => ({
    subject: 'Your app is ready',
    lines: [
      `Your app for order #${v.number ?? ''} is ready to install.`,
      'Tap Install on your order page and it opens on your phone. The page shows how to add it to your Home Screen on Android and iPhone.',
      ...(v.until ? [`Your plan runs until ${v.until}.`] : []),
    ],
    cta: { label: 'Install your app', urlVar: 'link' },
    after: [v.plan === 'basic' ? CHECK_LINE : ROUNDS_LINE, TALK_LINE],
    links: [{ label: 'How it works', urlVar: 'how' }],
  }),
  round_received: (v) => ({
    subject: "We've got your round",
    lines: [
      `We've got round ${v.round ?? ''} for order #${v.number ?? ''}.`,
      ...(v.due ? [`It comes back by ${v.due}.`] : []),
      ROUNDS_LINE,
    ],
    cta: { label: 'Open your order page', urlVar: 'link' },
  }),
  round_delivered: (v) => {
    const many = /,| and /.test(v.rounds ?? '');
    return {
      subject: 'Your changes are in your app',
      lines: [
        v.rounds
          ? `${many ? 'Rounds' : 'Round'} ${v.rounds} for order #${v.number ?? ''} ${many ? 'are' : 'is'} in your app now.`
          : `Your changes for order #${v.number ?? ''} are in your app now.`,
        'See what changed on your order page. If your app still shows the old version, close it and open it again.',
      ],
      cta: { label: 'Open your order page', urlVar: 'link' },
    };
  },
  app_handover: (v) => ({
    subject: 'Your app is finished',
    lines: [
      `Your app for order #${v.number ?? ''} is finished, and it's yours.`,
      'Download it from your order page: the zip holds its code and a guide to hosting it yourself, free.',
      ...(v.until ? [`It's hosted by us until ${v.until}${v.appUrl ? `, at ${v.appUrl}` : ''}.`] : v.appUrl ? [`It's at ${v.appUrl}.`] : []),
    ],
    cta: { label: 'Download your app', urlVar: 'link' },
    ...(v.extra?.trim() ? { after: v.extra.split(/\n[ \t]*\n/).map((p) => p.trim()).filter(Boolean) } : {}),
  }),
  hosting_ending: (v) => ({
    subject: 'Your app goes offline soon',
    lines: [
      `We host your app for order #${v.number ?? ''} until ${v.until || 'soon'}.`,
      'After that its address stops working and the download is removed. Download your app and its code from your order page before then: the guide inside shows how to host it yourself, free.',
    ],
    cta: { label: 'Download your app', urlVar: 'link' },
  }),
  order_refunded: (v) => ({
    subject: 'Your NinthWindow order is refunded',
    lines: [
      `We've cancelled order #${v.number ?? ''} and refunded ${v.amount || 'your payment'} to your card.`,
      'It usually shows on your statement within 5 to 10 business days.',
      ...(v.fee ? [`The brief fee (${v.fee}) isn't refunded. Your brief is yours to keep.`] : []),
    ],
    cta: { label: 'View your order', urlVar: 'link' },
    after: ["We're sorry we couldn't build this one. Questions? Just reply to this email."],
  }),
  // Plan 4a Path 2 (owner-order path2_start, path2_halfway, path2_deliver). Vars: link (the order page), pay (the half's
  // Checkout page; '' when it could not be made just now: the button goes to the order page, whose Pay button makes one),
  // amount (that half), number; path2_halfway: preview (the halfway build), done and left (one item a line);
  // path2_delivered: app (the finished app).
  path2_started: (v) => ({
    subject: 'Your full build is starting',
    lines: [
      `Good news: your full build for order #${v.number ?? ''} is starting.`,
      `Pay the first half (${v.amount ?? ''}) and we begin. The second half is due at the halfway check, when you can try what's built so far.`,
    ],
    cta: { label: 'Pay the first half', urlVar: v.pay ? 'pay' : 'link' },
    after: [
      ...(v.pay ? ['The payment link works for 24 hours. After that, pay from your order page.'] : []),
      'Questions? Just reply to this email.',
    ],
    links: v.pay ? [{ label: 'Open your order page', urlVar: 'link' }] : [],
  }),
  path2_halfway: (v) => ({
    subject: 'Your halfway check is ready',
    lines: [`Your full build for order #${v.number ?? ''} is halfway. Here is a working preview of what's built so far, and the plan for the rest.`],
    leadLinks: [{ label: 'Try the halfway build', urlVar: 'preview' }],
    lists: [{ heading: 'Built so far', items: lines(v.done) }, { heading: 'Still to build', items: lines(v.left) }],
    ask: [
      'Something to change? Tap Notes in the app, say or type it, then tap Send to Ninth Window. It opens an email to us, ready to send. No code needed.',
      `To finish, pay the second half (${v.amount ?? ''}). Or stop here and keep the halfway build.`,
    ],
    cta: { label: 'Pay the second half', urlVar: v.pay ? 'pay' : 'link' },
    after: [
      ...(v.pay ? ['The payment link works for 24 hours. After that, pay from your order page.'] : []),
      'To stop here, open your order page and tap "Stop here and keep the halfway build". Questions? Just reply to this email.',
    ],
    links: [{ label: 'Open your order page', urlVar: 'link' }],
  }),
  path2_delivered: (v) => ({
    subject: 'Your app is finished',
    lines: [`Your app for order #${v.number ?? ''} is finished. Both halves are paid. Thank you!`],
    cta: { label: 'Open your app', urlVar: 'app' },
    after: ['Something not right? Just reply to this email.'],
    links: [{ label: 'Open your order page', urlVar: 'link' }],
  }),
  draft_saved: () => ({
    subject: 'Your NinthWindow answers are saved',
    lines: ['Your answers are safe. Pick up where you left off any time in the next 7 days.'],
    cardsHeading: "Here's what you've told us so far",
    cta: { label: 'Continue your brief', urlVar: 'link' },
  }),
  draft_reminder: () => ({
    subject: 'Your NinthWindow draft expires soon',
    lines: ['The link to your saved answers stops working in 2 days. Finish now and we will start your brief.'],
    cta: { label: 'Finish your brief', urlVar: 'link' },
  }),
  order_received: (v) => ({
    subject: `We have your order${v.number ? ` #${v.number}` : ''}`,
    lines: [
      `Thank you${v.name ? `, ${v.name}` : ''}.`,
      'Your brief will be ready in up to 24 hours, often sooner.',
      CARD_SAVED_LINE,
      ...(v.preview ? ["You added the Clickable preview ($20): a simple tap-through sketch of your main screens, sent with your brief. Sample content, not the finished look. If we don't send it, the $20 is refunded."] : []),
    ],
    steps: v.plan === 'basic' ? [
      'We write your brief: a plan of your app.',
      `You read it on your order page. Pick "Build the $39 version" (we charge the ${v.amount || '$24'} we're holding), the bigger version if we quote one, or "No thanks, I'll keep my brief" (the hold is released).`,
      "We build it, you check it works, and if something's broken, tell us once and we'll fix it. Then you get your app and its code.",
    ] : [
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

/** The logo: the "Ninth" bold, "Window" regular wordmark, with the big cube under it (alt left empty: the wordmark says it). */
const LOGO = `<p style="margin:0 0 4px;text-align:center;font-family:Urbanist,Arial,sans-serif;font-size:26px;color:#141518">`
  + `<b style="font-weight:700">Ninth</b><span style="font-weight:400">Window</span></p>`
  + `<p style="margin:0 0 8px;text-align:center"><img src="${EMAIL_CUBE}" width="120" height="120" alt="" style="display:inline-block;border:0"></p>`;

export function renderEmail(template: EmailTemplate, vars: Record<string, string>, cards: EmailCard[] = []) {
  const c = TEMPLATES[template](vars);
  const url = c.cta ? vars[c.cta.urlVar] : undefined;
  const filled = c.cardsHeading ? cards.map((k) => ({ title: k.title.trim(), text: k.text.trim() })).filter((k) => k.text) : [];
  const shown = filled.slice(0, MAX_CARDS).map((k) => ({ title: k.title, text: cut(k.text) }));
  const more = filled.length > MAX_CARDS || filled.some((k) => k.text.length > MAX_CARD_TEXT);
  const after = c.after ?? [];
  const linksOf = (list: { label: string; urlVar: string }[] | undefined) =>
    (list ?? []).flatMap((l) => (vars[l.urlVar] ? [{ label: l.label, url: vars[l.urlVar]! }] : []));
  const links = linksOf(c.links);
  const leadLinks = linksOf(c.leadLinks);
  const lists = (c.lists ?? []).filter((l) => l.items.length);
  const ask = c.ask ?? [];

  const text = [
    ...c.lines,
    ...leadLinks.map((l) => `${l.label}: ${l.url}`),
    ...lists.map((l) => [l.heading, ...l.items.map((i) => `- ${i}`)].join('\n')),
    ...ask,
    ...(c.steps ? ['What happens next', ...c.steps.map((s, i) => `${i + 1}. ${s}`)] : []),
    ...(c.cta && url ? [`${c.cta.label}: ${url}`] : []),
    ...(c.box ? [c.box.title, ...(c.box.items.length ? [c.box.items.map((i) => `- ${i}`).join('\n')] : []), c.box.lines.join('\n')] : []),
    ...(shown.length ? [c.cardsHeading!, ...shown.map((k) => `${k.title}\n${k.text}`), ...(more ? [CARDS_MORE] : [])] : []),
    ...after,
    ...links.map((l) => `${l.label}: ${l.url}`),
    '', 'NinthWindow',
  ].join('\n\n');

  const html = `<div style="font-family:Inter,Arial,sans-serif;background:#eef0f2;padding:24px;color:#141518">`
    + `<div style="max-width:480px;margin:0 auto;background:#fff;border-radius:16px;padding:24px">`
    + (c.internal ? '' : LOGO)
    + `<h1 style="font-family:Urbanist,Arial,sans-serif;font-size:20px;margin:0 0 12px">${esc(c.subject)}</h1>`
    + c.lines.map((l) => `<p style="${P}">${esc(l)}</p>`).join('')
    // a lead link is a button too (2026-12-19: "Try the halfway build" as bold text was missed under the pay button)
    + leadLinks.map((l) => `<p style="margin:16px 0"><a href="${esc(l.url)}" style="display:inline-block;background:#141518;color:#ffffff;`
      + `text-decoration:none;font-weight:600;padding:12px 20px;border-radius:12px">${esc(l.label)}</a></p>`).join('')
    + lists.map((l) => `<h2 style="${H2}">${esc(l.heading)}</h2>`
      + `<ul style="margin:0 0 12px;padding-left:20px;line-height:1.5">${l.items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`).join('')
    + ask.map((l) => `<p style="${P}">${esc(l)}</p>`).join('')
    + (c.steps
      ? `<h2 style="${H2}">What happens next</h2><ol style="margin:0 0 12px;padding-left:20px;line-height:1.5">`
        + c.steps.map((s) => `<li style="margin:0 0 6px">${esc(s)}</li>`).join('') + '</ol>'
      : '')
    + (c.cta && url
      ? `<p style="margin:16px 0"><a href="${esc(url)}" style="display:inline-block;background:#3ccf9a;color:#141518;`
        + `text-decoration:none;font-weight:600;padding:12px 20px;border-radius:12px">${esc(c.cta.label)}</a></p>`
      : '')
    + (c.box
      ? `<div style="background:#f4f5f7;border-radius:12px;padding:12px 14px;margin:0 0 12px">`
        + `<h2 style="${H2};margin-top:0">${esc(c.box.title)}</h2>`
        + (c.box.items.length
          ? `<ul style="margin:0 0 8px;padding-left:20px;line-height:1.5">${c.box.items.map((i) => `<li>${boldMd(esc(i))}</li>`).join('')}</ul>` : '')
        + c.box.lines.map((l) => `<p style="margin:0 0 4px;line-height:1.5${l.startsWith('Total:') ? ';font-weight:600' : ''}">${esc(l)}</p>`).join('')
        + '</div>'
      : '')
    + (shown.length
      ? `<h2 style="${H2}">${esc(c.cardsHeading!)}</h2>`
        + shown.map((k) => `<div style="background:#f4f5f7;border-radius:12px;padding:12px 14px;margin:0 0 8px">`
          + `<p style="margin:0 0 4px;font-weight:600;font-size:14px">${esc(k.title)}</p>`
          + `<p style="margin:0;line-height:1.5;white-space:pre-wrap">${esc(k.text)}</p></div>`).join('')
        + (more ? (url ? `<p style="${P}"><a href="${esc(url)}" style="color:#141518">${esc(CARDS_MORE)}</a></p>` : `<p style="${P}">${esc(CARDS_MORE)}</p>`) : '')
      : '')
    + after.map((l) => `<p style="margin:16px 0 0;line-height:1.5">${esc(l)}</p>`).join('')
    + links.map((l) => `<p style="margin:16px 0 0;line-height:1.5"><a href="${esc(l.url)}" style="color:#141518">${esc(l.label)}</a></p>`).join('')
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
