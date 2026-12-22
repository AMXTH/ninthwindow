import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { CARDS_MORE, EMAIL_CUBE, offerVars, REPLY_TO, renderEmail, sendEmail } from './email.ts';
import { offerCard } from './offer.ts';
import { priceQuote } from './quote.ts';
import { emailCards } from './emailCards.ts';

const opts = { apiKey: 'k', from: 'NinthWindow <team@ninthwindow.app>' };
async function sentBody(template: Parameters<typeof sendEmail>[1]) {
  let body: Record<string, unknown> = {};
  const f = ((_u: string, init: RequestInit) => {
    body = JSON.parse(String(init.body));
    return Promise.resolve(new Response('{}', { status: 200 }));
  }) as unknown as typeof fetch;
  await sendEmail('a@b.co', template, { link: 'https://ninthwindow.app/#x', count: '1', orders: '#1' }, opts, f);
  return body;
}

Deno.test('client emails carry the wordmark above the pearl cube and reply to team@', async () => {
  const { html } = renderEmail('draft_saved', { link: 'https://ninthwindow.app/#resume-x' });
  assertStringIncludes(html, `src="${EMAIL_CUBE}"`);
  assertStringIncludes(html, '<b style="font-weight:700">Ninth</b><span style="font-weight:400">Window</span>');
  assert(html.indexOf('>Ninth</b>') < html.indexOf(EMAIL_CUBE), 'the wordmark sits above the cube');
  assertEquals((await sentBody('draft_saved')).reply_to, REPLY_TO);
  assertEquals((await sentBody('order_received')).reply_to, REPLY_TO);
});

Deno.test('the owner alert has no cube and no reply_to', async () => {
  const { html } = renderEmail('owner_alert', { count: '1', orders: '#1001 x' });
  assert(!html.includes(EMAIL_CUBE));
  assert(!('reply_to' in (await sentBody('owner_alert'))));
});

Deno.test('order_received lists the 3 steps, the request and the reply line', () => {
  const cards = [{ title: 'What it is for', text: 'Track my plants' }, { title: 'Who uses it', text: 'Just me' }];
  const { html, text } = renderEmail('order_received', { link: 'https://ninthwindow.app/#order-x', name: 'Ann', number: '1001' }, cards);
  assertStringIncludes(html, 'What happens next');
  assertStringIncludes(html, 'Your brief will be ready in up to 24 hours, often sooner.');
  assertEquals(html.match(/<li/g)?.length, 3);
  assertStringIncludes(html, 'What you asked for');
  assertStringIncludes(html, 'What it is for');
  assertStringIncludes(html, 'Track my plants');
  assertStringIncludes(text, 'Track my plants');
  assertStringIncludes(text, 'Questions? Just reply to this email.');
  assertStringIncludes(html, 'Questions? Just reply to this email.');
  assert(!/<[a-z]/i.test(text), 'the text part has no HTML');
});

Deno.test('order_received says the card is saved and what for; the draft emails (nothing paid yet) do not', () => {
  const line = "Your card is saved with Stripe so we can place the hold. We won't use it for anything you haven't agreed to.";
  for (const plan of ['basic', 'starter']) {
    assertStringIncludes(renderEmail('order_received', { link: 'https://ninthwindow.app/#order-x', name: 'Ann', number: '1001', plan }, []).text, line);
  }
  assert(!renderEmail('draft_saved', { link: 'https://ninthwindow.app/#r' }, []).text.includes('card is saved'));
});

Deno.test('draft_saved with cards shows what they told us so far', () => {
  const { html, text } = renderEmail('draft_saved', { link: 'https://ninthwindow.app/#resume-x' }, [{ title: 'Q', text: 'A' }]);
  assertStringIncludes(html, "Here's what you've told us so far");
  assertStringIncludes(text, "Here's what you've told us so far");
});

Deno.test('cards are escaped, cut at 200 characters, at most 6, with a pointer to the order page when cut', () => {
  const evil = [{ title: '<b>T</b>', text: '<script>"x"</script>' }];
  const { html, text: short } = renderEmail('draft_saved', { link: 'https://ninthwindow.app/#r' }, evil);
  assert(!html.includes('<script>'));
  assertStringIncludes(html, '&lt;script&gt;&quot;x&quot;');
  assertStringIncludes(html, '&lt;b&gt;T&lt;/b&gt;');
  assert(!short.includes(CARDS_MORE), 'nothing was cut');
  const long = renderEmail('draft_saved', { link: 'x' }, [{ title: 'L', text: 'y'.repeat(700) }]).text;
  assertStringIncludes(long, 'y'.repeat(200) + '…');
  assert(!long.includes('y'.repeat(201)));
  assertStringIncludes(long, CARDS_MORE);
  const many = Array.from({ length: 25 }, (_, i) => ({ title: `Card ${i + 1}.`, text: 't' }));
  const m = renderEmail('draft_saved', { link: 'https://ninthwindow.app/#r' }, many);
  assertStringIncludes(m.text, 'Card 6.');
  assert(!m.text.includes('Card 7.'));
  assertStringIncludes(m.text, CARDS_MORE);
  assertStringIncludes(m.html, `href="https://ninthwindow.app/#r" style="color:#141518">${CARDS_MORE}</a>`);
});

Deno.test('emailCards prefers the summary cards, falls back to the answers, and ignores junk', () => {
  const summary = { cards: [{ key: 'purpose', title: 'What it is for', text: 'Plants', flagged: false, note: '' }, { title: 'Empty', text: ' ' }, 7] };
  assertEquals(emailCards(summary, { purpose: 'raw' }), [{ title: 'What it is for', text: 'Plants' }]);
  assertEquals(emailCards(null, { purpose: 'Track my plants', ref_links: [] }),
    [{ title: 'What would you like your app to do for you?', text: 'Track my plants' }]);
  assertEquals(emailCards({ cards: [] }, { users: 'Just me' }), [{ title: 'Who will use it?', text: 'Just me' }]);
  assertEquals(emailCards('x', 'y'), []);
  // an answer to a question the answers hide is left out
  assertEquals(emailCards(null, { remembers: 'no', remembers_what: 'secret' }).map((c) => c.text), ['no']);
});

Deno.test('emailCards skips answers that are not text (a number, object or true) instead of throwing', () => {
  assertEquals(emailCards(null, { purpose: 5, users: { a: 1 }, frequency: true, look: 'Calm', must_haves: ['x', 3] }),
    [{ title: 'How should it look and feel?', text: 'Calm' }, { title: 'What absolutely must be in it?', text: 'x' }]);
});

Deno.test('owner_alert_one is internal, one line, subject NinthWindow: <title>', () => {
  const r = renderEmail('owner_alert_one', { title: 'New order #12 · 2 weeks' });
  assertEquals(r.subject, 'NinthWindow: New order #12 · 2 weeks');
  assertEquals(r.internal, true);
  assertEquals(r.text.trim(), 'New order #12 · 2 weeks\n\n\n\nNinthWindow');
});

const BRIEF_VARS = { link: 'https://ninthwindow.app/#order-x', number: '1001', date: 'Thu 10 Dec', left: '3' };
const FINAL = 'This is your final brief. Approve it, and small tweaks can still happen in your build rounds. Or decline, and you keep the brief.';
const LAPSED = 'Your card hold ran out. Confirm your card on your order page to keep your order.';

Deno.test('brief_ready: subject, order number, changes left and approve-by date, reply line, CTA', () => {
  const r = renderEmail('brief_ready', BRIEF_VARS);
  assertEquals(r.subject, 'Your NinthWindow brief is ready');
  assertEquals(r.internal, false);
  for (const part of [r.text, r.html]) {
    assertStringIncludes(part, '#1001');
    assertStringIncludes(part, '3 of 3 brief changes left · Approve by Thu 10 Dec');
    assertStringIncludes(part, 'Want something changed? Just reply to this email.');
    assertStringIncludes(part, 'Read and approve your brief');
    assert(!part.includes(LAPSED));
    assert(!part.includes('final brief'));
  }
  assertStringIncludes(r.text, 'Read and approve your brief: https://ninthwindow.app/#order-x');
  assertStringIncludes(r.html, `src="${EMAIL_CUBE}"`);
});

Deno.test('brief_updated: the changes left, or the final wording when all 3 are used', () => {
  const r = renderEmail('brief_updated', { ...BRIEF_VARS, left: '1' });
  assertEquals(r.subject, 'Your NinthWindow brief was updated');
  assertStringIncludes(r.text, '1 of 3 brief changes left · Approve by Thu 10 Dec');
  assertStringIncludes(r.text, 'Want something changed? Just reply to this email.');
  assert(!r.text.includes(FINAL));

  const f = renderEmail('brief_updated', { ...BRIEF_VARS, left: '0', final: '1' });
  for (const part of [f.text, f.html]) {
    assertStringIncludes(part, FINAL);
    assertStringIncludes(part, 'Approve by Thu 10 Dec');
    assert(!part.includes('brief changes left'));
    assert(!part.includes('Just reply to this email'));
    assertStringIncludes(part, 'Read and approve your brief');
  }
});

Deno.test('brief emails: an expired hold adds the confirm-your-card line; no date leaves the date out', () => {
  for (const t of ['brief_ready', 'brief_updated'] as const) {
    assertStringIncludes(renderEmail(t, { ...BRIEF_VARS, hold_expired: '1' }).text, LAPSED);
    const n = renderEmail(t, { ...BRIEF_VARS, date: '' }).text;
    assertStringIncludes(n, '3 of 3 brief changes left');
    assert(!n.includes('Approve by'));
  }
});

Deno.test('brief emails with an open second chance (§13): Confirm your card is the CTA, with the until date', () => {
  for (const t of ['brief_ready', 'brief_updated'] as const) {
    const r = renderEmail(t, { ...BRIEF_VARS, date: '', hold_expired: '1', until: 'Sat 12 Dec' });
    for (const part of [r.text, r.html]) {
      assertStringIncludes(part, LAPSED);
      assertStringIncludes(part, 'Do this by Sat 12 Dec.');
      assertStringIncludes(part, 'Confirm your card');
      assert(!part.includes('Read and approve your brief'));
    }
    assertStringIncludes(r.text, 'Confirm your card: https://ninthwindow.app/#order-x');
  }
});

Deno.test('hold_lapsed: confirm your card by the until date, CTA to the order page', () => {
  const r = renderEmail('hold_lapsed', { link: 'https://ninthwindow.app/#order-x', number: '1001', until: 'Wed 9 Dec' });
  assertEquals(r.subject, 'Your card hold ran out');
  assertEquals(r.internal, false);
  for (const part of [r.text, r.html]) {
    assertStringIncludes(part, 'Your card hold ran out — confirm your card to keep your order.');
    assertStringIncludes(part, 'Do this by Wed 9 Dec.');
    assertStringIncludes(part, '#1001');
  }
  assertStringIncludes(r.text, 'Confirm your card: https://ninthwindow.app/#order-x');
});

Deno.test('brief_only_closed: closed, the brief is theirs, a new order any time', () => {
  const r = renderEmail('brief_only_closed', { link: 'https://ninthwindow.app/#order-x', number: '1001' });
  assertEquals(r.subject, 'Your NinthWindow order is closed');
  assertEquals(r.internal, false);
  for (const part of [r.text, r.html]) {
    assertStringIncludes(part, 'Your order is closed. Your brief is yours to keep. You can start a new order any time.');
  }
  assertStringIncludes(r.text, 'Read your brief: https://ninthwindow.app/#order-x');
});

Deno.test('sendEmail sends attachments to Resend as base64; none when not given', async () => {
  let body: Record<string, unknown> = {};
  const f = ((_u: string, init: RequestInit) => {
    body = JSON.parse(String(init.body));
    return Promise.resolve(new Response('{}', { status: 200 }));
  }) as unknown as typeof fetch;
  const pdf = new TextEncoder().encode('%PDF-1.7 hello');
  await sendEmail('a@b.co', 'brief_ready', BRIEF_VARS, { ...opts, attachments: [{ filename: 'NinthWindow-brief-1001.pdf', content: pdf }] }, f);
  assertEquals(body.attachments, [{ filename: 'NinthWindow-brief-1001.pdf', content: btoa('%PDF-1.7 hello') }]);
  assertEquals(body.reply_to, REPLY_TO);
  await sendEmail('a@b.co', 'brief_ready', BRIEF_VARS, opts, f);
  assert(!('attachments' in body));
});

Deno.test('base64 of a large attachment matches btoa', async () => {
  let body: { attachments?: { content: string }[] } = {};
  const f = ((_u: string, init: RequestInit) => {
    body = JSON.parse(String(init.body));
    return Promise.resolve(new Response('{}', { status: 200 }));
  }) as unknown as typeof fetch;
  const big = new Uint8Array(200_001).map((_, i) => (i * 7) % 256);
  await sendEmail('a@b.co', 'brief_ready', BRIEF_VARS, { ...opts, attachments: [{ filename: 'x.pdf', content: big }] }, f);
  let bin = '';
  for (const b of big) bin += String.fromCharCode(b);
  assertEquals(body.attachments?.[0]?.content, btoa(bin));
});

// Plan 3a-2: the order path's client emails, subject and first line each.
const V = { link: 'https://ninthwindow.app/#order-t', how: 'https://ninthwindow.app/?how=1#order-t', number: '1007' };
const first = (t: string) => t.split('\n\n')[0];

Deno.test('app_delivered: Your app is ready, Install, the rounds wording, the talk-through line and How it works', () => {
  const { subject, text, html } = renderEmail('app_delivered', { ...V, until: 'Thu 24 Dec, 4:00 pm ET' });
  assertEquals(subject, 'Your app is ready');
  assertEquals(first(text), 'Your app for order #1007 is ready to install.');
  assertStringIncludes(text, 'Install your app: https://ninthwindow.app/#order-t');
  assertStringIncludes(text, 'Your plan runs until Thu 24 Dec, 4:00 pm ET.');
  assertStringIncludes(text, "Send a round whenever you're ready. Each joins our queue and comes back within 24 hours. You can send another while one is in the queue.");
  assertStringIncludes(text, 'New: you can just talk your changes through. Tap the mic in your app.');
  assertStringIncludes(text, 'How it works: https://ninthwindow.app/?how=1#order-t');
  assertStringIncludes(html, 'New: you can just talk your changes through. Tap the mic in your app.');
  assertStringIncludes(html, '<a href="https://ninthwindow.app/?how=1#order-t" style="color:#141518">How it works</a>');
  // no how link: the line is left out; no until: no plan line
  const bare = renderEmail('app_delivered', { link: V.link, number: '1007' }).text;
  assert(!bare.includes('How it works') && !bare.includes('plan runs'));
});

Deno.test('round_received: the queue wording from Plan 3 §5 and when it comes back', () => {
  const { subject, text } = renderEmail('round_received', { ...V, round: '2', due: 'Fri 11 Dec, 4:00 pm ET' });
  assertEquals(subject, "We've got your round");
  assertEquals(first(text), "We've got round 2 for order #1007.");
  assertStringIncludes(text, 'It comes back by Fri 11 Dec, 4:00 pm ET.');
  assertStringIncludes(text, "Each joins our queue and comes back within 24 hours. You can send another while one is in the queue.");
});

Deno.test('round_delivered: one round, or several', () => {
  const one = renderEmail('round_delivered', { ...V, rounds: '2' });
  assertEquals(one.subject, 'Your changes are in your app');
  assertEquals(first(one.text), 'Round 2 for order #1007 is in your app now.');
  assertEquals(first(renderEmail('round_delivered', { ...V, rounds: '2 and 3' }).text), 'Rounds 2 and 3 for order #1007 are in your app now.');
  assertEquals(first(renderEmail('round_delivered', { ...V, rounds: '1, 2 and 3' }).text), 'Rounds 1, 2 and 3 for order #1007 are in your app now.');
});

Deno.test('round_delivered: no list of the notes or the build summary, one line and the order page link', () => {
  const m = renderEmail('round_delivered', { ...V, rounds: '2', summary: 'Made the title blue', notes: '1. Make the title blue' });
  assert(!m.text.includes('Made the title blue') && !m.text.includes('Make the title blue') && !m.html.includes('title blue'));
  assertStringIncludes(m.text, 'See what changed on your order page.');
  assertStringIncludes(m.text, 'Open your order page: https://ninthwindow.app/#order-t');
});

Deno.test('app_handover: download, hosted until, and the handover_extra block only when set', () => {
  const plain = renderEmail('app_handover', { ...V, until: 'Tue 5 Jan 2027', appUrl: 'https://nw-abcdefghij.pages.dev', extra: '' });
  assertEquals(plain.subject, 'Your app is finished');
  assertEquals(first(plain.text), "Your app for order #1007 is finished, and it's yours.");
  assertStringIncludes(plain.text, 'Download your app: https://ninthwindow.app/#order-t');
  assertStringIncludes(plain.text, "It's hosted by us until Tue 5 Jan 2027, at https://nw-abcdefghij.pages.dev.");
  const withExtra = renderEmail('app_handover', { ...V, until: 'Tue 5 Jan 2027', extra: 'Loved it? <Leave> a review.\n\nSecond part.' });
  assertStringIncludes(withExtra.text, 'Loved it? <Leave> a review.\n\nSecond part.\n\n\n\nNinthWindow');
  assertStringIncludes(withExtra.html, 'Loved it? &lt;Leave&gt; a review.</p>');
  assertEquals(withExtra.html.split('Second part.').length, 2);
  assert(!plain.html.includes('review') && plain.text.split('\n\n').at(-3)!.startsWith('Download your app'));
  assertEquals(renderEmail('app_handover', { ...V, extra: '  \n ' }).text, renderEmail('app_handover', V).text, 'blank extra is no block');
});

Deno.test('hosting_ending and order_refunded: subject and first line', () => {
  const h = renderEmail('hosting_ending', { ...V, until: 'Tue 5 Jan 2027' });
  assertEquals([h.subject, first(h.text)], ['Your app goes offline soon', 'We host your app for order #1007 until Tue 5 Jan 2027.']);
  const r = renderEmail('order_refunded', { ...V, amount: '$84.00', fee: '$15.00' });
  assertEquals([r.subject, first(r.text)], ['Your NinthWindow order is refunded', "We've cancelled order #1007 and refunded $84.00 to your card."]);
  assertStringIncludes(r.text, "The brief fee ($15.00) isn't refunded.");
  assert(!renderEmail('order_refunded', { ...V, amount: '$99.00' }).text.includes('brief fee'));
});

Deno.test('draft_reminder says the link stops working in 2 days, not that the answers are deleted then (that is day 11)', () => {
  const { text } = renderEmail('draft_reminder', { link: 'https://ninthwindow.app/#resume-x' });
  assertStringIncludes(text, 'The link to your saved answers stops working in 2 days.');
  assert(!text.includes('deleted'));
});

Deno.test('order_received for a preview order mentions the Clickable preview, that it is a sketch, and the refund', () => {
  const { html, text } = renderEmail('order_received', { link: 'https://ninthwindow.app/#order-x', name: 'Ann', number: '1001', preview: '1' }, []);
  for (const part of [html, text]) {
    assertStringIncludes(part, 'Clickable preview');
    assertStringIncludes(part, 'not the finished look');
    assertStringIncludes(part, "If we don't send it, the $20 is refunded.");
  }
  const plain = renderEmail('order_received', { link: 'https://ninthwindow.app/#order-x', name: 'Ann', number: '1001' }, []);
  assert(!plain.html.includes('Clickable preview'));
});

Deno.test('brief emails (3a-3): an ok sketch adds the "Tap through your preview" link; none without it', () => {
  for (const t of ['brief_ready', 'brief_updated'] as const) {
    const r = renderEmail(t, { ...BRIEF_VARS, sketch: 'https://sketch.nw-abcdefghij.pages.dev' });
    assertStringIncludes(r.text, 'Tap through your preview: https://sketch.nw-abcdefghij.pages.dev');
    assertStringIncludes(r.html, '<a href="https://sketch.nw-abcdefghij.pages.dev" style="color:#141518">Tap through your preview</a>');
    for (const part of [renderEmail(t, BRIEF_VARS).text, renderEmail(t, { ...BRIEF_VARS, sketch: '' }).html]) {
      assert(!part.includes('Tap through your preview'));
    }
  }
});

Deno.test('brief emails: the Path 2 card with its title, items, quote lines and finish date; none without one', () => {
  const card = offerCard({
    ...priceQuote({ claudeCents: 1500, hostingCents: 0, hours: 6, baseCents: 7500, baseHours: 3, rateCents: 2500, marginPct: 5, creditCents: 2400 }),
    kind: 'recommended', items: ['**Streaks**: a flame <for> each day', 'Photos'],
  }, '2026-12-18');
  for (const t of ['brief_ready', 'brief_updated'] as const) {
    const r = renderEmail(t, { ...BRIEF_VARS, ...offerVars(card) });
    for (const part of [r.text, r.html]) {
      assertStringIncludes(part, 'The recommended version');
      assertStringIncludes(part, 'Total: $149.00');
      assertStringIncludes(part, 'Build, first 3 hours: $75.00');
      assertStringIncludes(part, 'Extra hours, 3 at $25: $75.00');
      assertStringIncludes(part, 'Doing it yourself');
      assertStringIncludes(part, 'AI plan: about $20 a month');
      assertStringIncludes(part, 'Estimated finish: Fri 18 Dec 2026');
    }
    assertStringIncludes(r.text, '- **Streaks**: a flame <for> each day');
    assertStringIncludes(r.html, '<b>Streaks</b>: a flame &lt;for&gt; each day');
    const none = renderEmail(t, { ...BRIEF_VARS, ...offerVars(null) });
    for (const part of [none.text, none.html]) assert(!/(full|recommended) version|Total:|Estimated finish/.test(part), part);
  }
  assertStringIncludes(renderEmail('brief_ready', { ...BRIEF_VARS, ...offerVars({ ...card, title: 'The full version', items: [] }) }).text,
    'The full version');
});

Deno.test('path2_started: "Your full build is starting" with the pay link and the half amount; the order page as a fallback', () => {
  const v = { link: 'https://ninthwindow.app/#order-t', pay: 'https://checkout.stripe.com/c/pay/cs_1', amount: '$135.00', number: '1007' };
  const r = renderEmail('path2_started', v);
  assertEquals(r.subject, 'Your full build is starting');
  for (const part of [r.text, r.html]) {
    assertStringIncludes(part, '$135.00');
    assertStringIncludes(part, 'order #1007');
    assertStringIncludes(part, 'Pay the first half');
  }
  assertStringIncludes(r.text, 'Pay the first half: https://checkout.stripe.com/c/pay/cs_1');
  assertStringIncludes(r.text, 'Open your order page: https://ninthwindow.app/#order-t');
  // no Checkout page just now: the button goes to the order page (its Pay the first half makes one)
  const none = renderEmail('path2_started', { ...v, pay: '' });
  assertStringIncludes(none.text, 'Pay the first half: https://ninthwindow.app/#order-t');
  assert(!none.text.includes('checkout.stripe.com'));
});

Deno.test('path2_started: the second half is due at the halfway check, never "when you\'re happy"', () => {
  const r = renderEmail('path2_started', { link: 'https://ninthwindow.app/#order-t', pay: 'https://x.test/p', amount: '$135.00', number: '7' });
  for (const part of [r.text, r.html]) {
    assertStringIncludes(part, 'The second half is due at the halfway check');
    assert(!part.includes("when you're happy") && !part.includes('when you&#39;re happy'), part);
  }
});

const HALFWAY = {
  link: 'https://ninthwindow.app/#order-t', pay: 'https://checkout.stripe.com/c/pay/cs_2', amount: '$134.00', number: '1007',
  preview: 'https://preview.example.com/b1', done: 'Home screen\nLog a plant', left: 'Reminders\nShare with family',
};

Deno.test('path2_halfway: "Your halfway check is ready": the preview, what is built, what is left, pay or stop, both links', () => {
  const r = renderEmail('path2_halfway', HALFWAY);
  assertEquals(r.subject, 'Your halfway check is ready');
  for (const part of [r.text, r.html]) {
    assertStringIncludes(part, 'order #1007');
    assertStringIncludes(part, 'Try the halfway build');
    assertStringIncludes(part, 'https://preview.example.com/b1');
    assertStringIncludes(part, 'Built so far');
    assertStringIncludes(part, 'Log a plant');
    assertStringIncludes(part, 'Still to build');
    assertStringIncludes(part, 'Share with family');
    assertStringIncludes(part, 'To finish, pay the second half ($134.00). Or stop here and keep the halfway build.');
    assertStringIncludes(part, 'tap Send to Ninth Window');
    assertStringIncludes(part, 'The payment link works for 24 hours');
  }
  assertStringIncludes(r.text, 'Pay the second half: https://checkout.stripe.com/c/pay/cs_2');
  assertStringIncludes(r.text, 'Open your order page: https://ninthwindow.app/#order-t');
  // the order: preview, built, left, the pay line, then the button
  const t = r.text;
  assert(t.indexOf('Try the halfway build') < t.indexOf('Built so far') && t.indexOf('Built so far') < t.indexOf('Still to build')
    && t.indexOf('Still to build') < t.indexOf('To finish') && t.indexOf('To finish') < t.indexOf('Pay the second half:'), t);
  assertStringIncludes(r.html, '<li>Home screen</li>');
  // no Checkout page just now: the button goes to the order page, and no 24-hour line
  const none = renderEmail('path2_halfway', { ...HALFWAY, pay: '' });
  assertStringIncludes(none.text, 'Pay the second half: https://ninthwindow.app/#order-t');
  assert(!none.text.includes('checkout.stripe.com') && !none.text.includes('24 hours'));
  // the owner's lines are escaped
  assertStringIncludes(renderEmail('path2_halfway', { ...HALFWAY, done: '<b>x</b>' }).html, '&lt;b&gt;x&lt;/b&gt;');
});

Deno.test('path2_delivered: "Your app is finished" with the app link and the order page', () => {
  const r = renderEmail('path2_delivered', { link: 'https://ninthwindow.app/#order-t', app: 'https://app.example.com/b1', number: '1007' });
  assertEquals(r.subject, 'Your app is finished');
  for (const part of [r.text, r.html]) {
    assertStringIncludes(part, 'order #1007');
    assertStringIncludes(part, 'https://app.example.com/b1');
  }
  assertStringIncludes(r.text, 'Open your app: https://app.example.com/b1');
  assertStringIncludes(r.text, 'Open your order page: https://ninthwindow.app/#order-t');
});

Deno.test('basic: the delivery email asks for one check and one fix, with no rounds wording', () => {
  const { text, html } = renderEmail('app_delivered', { ...V, plan: 'basic', until: 'Thu 24 Dec, 4:00 pm ET' });
  assertStringIncludes(text, "Check it works. If something's broken, tell us once and we'll fix it.");
  assert(!text.includes('Send a round whenever'));
});

Deno.test('basic: order_received steps name the three choices and the one check, not rounds of changes', () => {
  const { text } = renderEmail('order_received', { link: 'https://ninthwindow.app/#order-x', name: 'Ann', number: '1001', plan: 'basic' }, []);
  assertStringIncludes(text, 'Build the $39 version');
  assertStringIncludes(text, "No thanks, I'll keep my brief");
  assertStringIncludes(text, "tell us once and we'll fix it");
  assert(!text.includes("rounds of changes"));
  assertStringIncludes(text, "(we charge the $24 we're holding), the bigger version if we quote one,");
  assert(!text.includes('or the full version'));
  const held = renderEmail('order_received', { link: 'https://ninthwindow.app/#order-x', plan: 'basic', amount: '$30' }, []).text;
  assertStringIncludes(held, "we charge the $30 we're holding");
  const older = renderEmail('order_received', { link: 'https://ninthwindow.app/#order-x', name: 'Ann', number: '1001', plan: 'starter' }, []).text;
  assertStringIncludes(older, "plan's rounds of changes");
});

Deno.test('path2_halfway: "Try the halfway build" is a button, not a text link (2026-12-19)', () => {
  const r = renderEmail('path2_halfway', HALFWAY);
  assertStringIncludes(r.html, 'display:inline-block;background:#141518;color:#ffffff');
  assert(r.html.indexOf('Try the halfway build') < r.html.indexOf('Pay the second half'));
});
