import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { EMAIL_CUBE, REPLY_TO, renderEmail, sendEmail } from './email.ts';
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

Deno.test('client emails carry the pearl cube and reply to team@', async () => {
  const { html } = renderEmail('draft_saved', { link: 'https://ninthwindow.app/#resume-x' });
  assertStringIncludes(html, `src="${EMAIL_CUBE}"`);
  assertStringIncludes(html, 'alt="NinthWindow"');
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
  assertEquals(html.match(/<li/g)?.length, 3);
  assertStringIncludes(html, 'What you asked for');
  assertStringIncludes(html, 'What it is for');
  assertStringIncludes(html, 'Track my plants');
  assertStringIncludes(text, 'Track my plants');
  assertStringIncludes(text, 'Questions? Just reply to this email.');
  assertStringIncludes(html, 'Questions? Just reply to this email.');
  assert(!/<[a-z]/i.test(text), 'the text part has no HTML');
});

Deno.test('draft_saved with cards shows what they told us so far', () => {
  const { html, text } = renderEmail('draft_saved', { link: 'https://ninthwindow.app/#resume-x' }, [{ title: 'Q', text: 'A' }]);
  assertStringIncludes(html, "Here's what you've told us so far");
  assertStringIncludes(text, "Here's what you've told us so far");
});

Deno.test('cards are escaped, cut at 600 characters, and at most 20', () => {
  const evil = [{ title: '<b>T</b>', text: '<script>"x"</script>' }];
  const { html } = renderEmail('draft_saved', { link: 'https://ninthwindow.app/#r' }, evil);
  assert(!html.includes('<script>'));
  assertStringIncludes(html, '&lt;script&gt;&quot;x&quot;');
  assertStringIncludes(html, '&lt;b&gt;T&lt;/b&gt;');
  const long = renderEmail('draft_saved', { link: 'x' }, [{ title: 'L', text: 'y'.repeat(700) }]).text;
  assertStringIncludes(long, 'y'.repeat(600) + '…');
  assert(!long.includes('y'.repeat(601)));
  const many = Array.from({ length: 25 }, (_, i) => ({ title: `Card ${i + 1}.`, text: 't' }));
  const m = renderEmail('draft_saved', { link: 'x' }, many).text;
  assertStringIncludes(m, 'Card 20.');
  assert(!m.includes('Card 21.'));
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
