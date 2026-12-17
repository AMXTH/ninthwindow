import { expect, test, type Page } from '@playwright/test';
import { mockBackend } from './mock.ts';

test.use({ timezoneId: 'UTC', locale: 'en-US' });

/** Pins the page clock before VIEW's hold expires, so "Approve by" shows whatever the real date is. */
const beforeHoldEnds = (page: Page) => page.clock.setFixedTime(new Date('2026-12-08T10:00:00.000Z'));

const ORDER_TOKEN = 'order-token-abcdefghijklmnopqrstuvwxyz0123456';
const BRIEF_URL = 'https://storage.test/storage/v1/object/sign/briefs/orders/o1/brief.pdf?token=first';
const VIEW = {
  number: 1001, firstName: 'Maria', stage: 'brief', paymentState: 'held', plan: 'two_weeks', feeCents: 1500, holdCents: 8400,
  // Friday
  holdExpiresAt: '2026-12-11T10:00:00.000Z', createdAt: '2026-12-06T10:00:00.000Z',
  summary: [{ key: 'purpose', title: "What it's for", text: 'A plant-care tracker that reminds me when each houseplant needs water.', flagged: false, note: '' }],
  briefUrl: BRIEF_URL,
  brief: { markdown: null, pdfUrl: BRIEF_URL },
  briefChanges: 0, briefChangesMax: 3,
};
type View = typeof VIEW | Record<string, unknown>;

const h1 = (page: Page) => page.locator('main h1');
const belt = (page: Page) => page.getByRole('img', { name: /^Order progress/ });
const approveKey = (page: Page) => page.getByRole('button', { name: 'Hold to approve' });

/** The order page with order-view answering `view()` (re-read on every call). */
async function openOrder(page: Page, view: () => View | { status: number; json: unknown } | 'abort') {
  const mock = await mockBackend(page);
  mock.on('order-view', () => {
    const v = view();
    if (v === 'abort') return 'abort';
    return 'status' in v && typeof v.status === 'number' && 'json' in v ? v as { status: number; json: unknown } : { json: v };
  });
  await page.goto(`/#order-${ORDER_TOKEN}`);
  return mock;
}

/** The signed brief URL, opened in a new tab (page.route does not reach other tabs). */
async function serveBrief(page: Page) {
  await page.context().route('https://storage.test/storage/v1/object/sign/briefs/**', (r) =>
    // HTML, not a PDF: headless Chromium may turn a PDF into a download, leaving the tab's URL blank
    r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>brief</title>' }));
}

async function hold(page: Page, name = 'Hold to approve') {
  await page.getByRole('button', { name }).hover();
  await page.mouse.down();
  await page.waitForTimeout(1100);
  await page.mouse.up();
}

test('submitted: the brief is being written, due 24 hours after the order', async ({ page }) => {
  const mock = await openOrder(page, () => ({ ...VIEW, stage: 'submitted', paymentState: 'held', briefUrl: undefined }));
  await expect(page.getByText('Order #1001 · Maria')).toBeVisible();
  await expect(page.getByText('Your brief is being written — at the latest by Monday, Dec 7')).toBeVisible();
  await expect(belt(page)).toHaveAttribute('aria-label', 'Order progress: Submitted, step 1 of 5');
  await expect(approveKey(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Decline' })).toHaveCount(0);
  expect(mock.named('order-view')[0]!.body).toEqual({ orderToken: ORDER_TOKEN });
  // never the email or the token on the page, and the token is never stored
  const text = await page.locator('body').innerText();
  expect(text).not.toContain(ORDER_TOKEN);
  expect(text.replaceAll('team@ninthwindow.app', '')).not.toContain('@');
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  expect(stored).not.toContain(ORDER_TOKEN);
});

test('brief: read the brief, the money, Decline and Hold to approve; Stripe.js is not loaded', async ({ page }) => {
  await serveBrief(page);
  const mock = await openOrder(page, () => VIEW);
  await expect(h1(page)).toHaveText('Your brief is ready');
  await expect(belt(page)).toHaveAttribute('aria-label', 'Order progress: Brief, step 2 of 5');
  const read = page.getByRole('link', { name: 'Read your brief' });
  await expect(read).toHaveAttribute('href', BRIEF_URL);
  await expect(read).toHaveAttribute('target', '_blank');
  await expect(read).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(page.getByTestId('money')).toContainText('Paid today$15');
  await expect(page.getByTestId('money')).toContainText('Held on card$84');
  await expect(page.getByTestId('money')).toContainText('Hold endsFri');
  await expect(page.getByTestId('money').locator('.nw-sr')).toHaveText('Friday, Dec 11, 10:00 AM'); // the full date, read out
  await expect(read).toHaveAccessibleName('Read your brief (opens in a new tab)');
  await expect(page.getByRole('button', { name: 'Decline' })).toBeVisible();
  await expect(approveKey(page)).toBeVisible();
  await expect(page.getByText('Approving charges the $84 hold and starts the build.')).toBeVisible();
  const popup = page.waitForEvent('popup');
  await read.click();
  const tab = await popup;
  await tab.waitForURL(BRIEF_URL);
  expect(mock.stripeLoads()).toBe(0);
});

const MD = '# Plant tracker\n\nA plan for **your** app.\n\n- Water reminders\n- A <b>list</b> of plants';

test('brief with text: the text, a copy to download, changes left and the approve-by date', async ({ page }) => {
  await beforeHoldEnds(page);
  await serveBrief(page);
  await openOrder(page, () => ({ ...VIEW, brief: { markdown: MD, pdfUrl: BRIEF_URL }, briefChanges: 1 }));
  await expect(page.getByRole('heading', { name: 'Plant tracker' })).toBeVisible();
  await expect(page.getByText('Water reminders')).toBeVisible();
  await expect(page.getByText('A <b>list</b> of plants')).toBeVisible(); // markup stays text
  await expect(page.getByRole('link', { name: 'Read your brief' })).toHaveCount(0);
  const copy = page.getByRole('link', { name: 'Download your brief (PDF)' });
  await expect(copy).toHaveAttribute('href', BRIEF_URL);
  await expect(copy).toHaveClass(/nw-key--dark/); // black, to catch the eye (owner, 2026-12-17)
  // above the brief's words, so they are not taken for the whole brief
  const heading = await page.getByRole('heading', { name: 'Plant tracker' }).elementHandle();
  expect(await copy.evaluate((a, h) => !!(a.compareDocumentPosition(h!) & Node.DOCUMENT_POSITION_FOLLOWING), heading)).toBe(true);
  await expect(page.getByText('2 of 3 brief changes left · Approve by Fri 11 Dec')).toBeVisible();
  await expect(page.getByText('Want something changed? Reply to the brief email.')).toBeVisible();
  await expect(approveKey(page)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('brief with text: the approve-by date is left out when the hold is not active', async ({ page }) => {
  await openOrder(page, () => ({ ...VIEW, paymentState: 'hold_failed', brief: { markdown: MD, pdfUrl: BRIEF_URL }, briefChanges: 0 }));
  await expect(page.getByText('3 of 3 brief changes left', { exact: true })).toBeVisible();
  await expect(page.getByText('Approve by')).toHaveCount(0);
});

test('brief with text: at 3 changes it says this is the final brief (spec §6), with the approve-by date', async ({ page }) => {
  await beforeHoldEnds(page);
  await openOrder(page, () => ({ ...VIEW, brief: { markdown: MD, pdfUrl: BRIEF_URL }, briefChanges: 3 }));
  await expect(page.getByText(
    'This is your final brief. Approve it, and small tweaks can still happen in your build rounds. Or decline, and you keep the brief.',
    { exact: true })).toBeVisible();
  await expect(page.getByText('Approve by Fri 11 Dec', { exact: true })).toBeVisible();
  await expect(page.getByText('brief changes left')).toHaveCount(0);
  await expect(page.getByText('Want something changed?')).toHaveCount(0);
  await expect(approveKey(page)).toBeVisible();
});

test('brief as a PDF only: a Read your brief link, no text', async ({ page }) => {
  await beforeHoldEnds(page);
  await openOrder(page, () => ({ ...VIEW, brief: { markdown: null, pdfUrl: BRIEF_URL }, briefChanges: 1 }));
  await expect(page.getByRole('link', { name: 'Read your brief' })).toHaveAttribute('href', BRIEF_URL);
  await expect(page.getByRole('link', { name: 'Download your brief (PDF)' })).toHaveCount(0);
  await expect(page.getByText('2 of 3 brief changes left · Approve by Fri 11 Dec')).toBeVisible();
});

test('the brief card: a PDF-only brief shows the summary line, a Markdown brief shows its text', async ({ page }) => {
  let brief: View['brief'] = { markdown: null, pdfUrl: BRIEF_URL };
  await openOrder(page, () => ({ ...VIEW, brief, briefGist: null }));
  const line = page.locator('.nw-order__gist');
  await expect(line).toHaveText('A plant-care tracker that reminds me when each houseplant needs water.');
  brief = { markdown: MD, pdfUrl: BRIEF_URL };
  await page.reload();
  await expect(page.getByText('A plan for', { exact: false })).toBeVisible();
  await expect(line).toHaveCount(0);
});

test('Hold to approve calls order-approve once and the belt moves to Building', async ({ page }) => {
  let view: View = VIEW;
  const mock = await openOrder(page, () => view);
  mock.on('order-approve', () => {
    view = { ...VIEW, stage: 'approved', paymentState: 'captured' };
    return { json: { stage: 'approved', paymentState: 'captured' } };
  });
  await expect(approveKey(page)).toBeVisible();
  await page.getByRole('button', { name: 'Hold to approve' }).click(); // a tap is not a hold
  expect(mock.named('order-approve')).toHaveLength(0);
  await hold(page);
  await expect(belt(page)).toHaveAttribute('aria-label', 'Order progress: Building, step 3 of 5');
  await expect(page.getByText("We're building your app.", { exact: true })).toBeVisible();
  await expect(approveKey(page)).toHaveCount(0);
  expect(mock.named('order-approve')).toHaveLength(1);
  expect(mock.named('order-approve')[0]!.body).toEqual({ orderToken: ORDER_TOKEN });
  // the hold key is gone: focus goes to the heading and the change is announced
  await expect(h1(page)).toBeFocused();
  await expect(page.getByTestId('order-news')).toHaveText("Approved. We're building your app.");
  await expect(page.getByTestId('order-news')).toHaveAttribute('role', 'status');
});

test('402: the card could not be charged; the stage stays at Brief', async ({ page }) => {
  const mock = await openOrder(page, () => VIEW);
  mock.on('order-approve', () => ({ status: 402, json: { error: 'capture_failed' } }));
  await hold(page);
  await expect(page.getByText("Your card couldn't be charged — try Hold to approve again in a minute.")).toBeVisible();
  await expect(belt(page)).toHaveAttribute('aria-label', 'Order progress: Brief, step 2 of 5');
  await expect(approveKey(page)).toBeEnabled();
  expect(mock.named('order-approve')).toHaveLength(1);
});

test('503 capture_pending: "confirming your payment", then a 5 s poll settles it', async ({ page }) => {
  await page.clock.install();
  let view: View = VIEW;
  const mock = await openOrder(page, () => view);
  mock.on('order-approve', () => {
    view = { ...VIEW, paymentState: 'capturing' };
    return { status: 503, json: { error: 'capture_pending' } };
  });
  await expect(approveKey(page)).toBeVisible();
  await approveKey(page).hover();
  await page.mouse.down();
  await page.clock.runFor(1000);
  await page.mouse.up();
  await expect(page.getByText("We're confirming your payment — check back in a minute")).toBeVisible();
  await expect(approveKey(page)).toHaveCount(0);
  const before = mock.named('order-view').length;
  view = { ...VIEW, stage: 'approved', paymentState: 'captured' };
  await page.clock.runFor(5_000);
  await expect.poll(() => mock.named('order-view').length).toBeGreaterThan(before);
  await expect(page.getByText("We're building your app.", { exact: true })).toBeVisible();
});

test('Decline asks first; Escape keeps it; Decline releases the hold and the brief is kept', async ({ page }) => {
  let view: View = VIEW;
  const mock = await openOrder(page, () => view);
  mock.on('order-decline', () => {
    view = { ...VIEW, stage: 'declined', paymentState: 'released' };
    return { json: { stage: 'declined', paymentState: 'released' } };
  });
  await page.getByRole('button', { name: 'Decline' }).click();
  const sheet = page.getByRole('dialog', { name: 'Decline this brief?' });
  await expect(sheet).toHaveAccessibleDescription('Your card hold is released and you keep the brief.');
  await expect(sheet.getByRole('button', { name: 'Keep it' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Decline' })).toBeFocused(); // back where it was
  await page.getByRole('button', { name: 'Decline' }).click();
  await sheet.getByRole('button', { name: 'Keep it' }).click();
  await expect(sheet).toHaveCount(0);
  expect(mock.named('order-decline')).toHaveLength(0);
  await page.getByRole('button', { name: 'Decline' }).click();
  await sheet.getByRole('button', { name: 'Decline' }).click();
  await expect(page.getByText('You keep your brief. Thanks for trying NinthWindow.')).toBeVisible();
  await expect(h1(page)).toBeFocused(); // the Decline key that opened the sheet is gone
  await expect(page.getByTestId('order-news')).toHaveText('Brief declined. You keep your brief.');
  expect(mock.named('order-decline')).toHaveLength(1);
  expect(mock.named('order-decline')[0]!.body).toEqual({ orderToken: ORDER_TOKEN });
  await expect(approveKey(page)).toHaveCount(0);
});

test('approve: a lost connection waits for the next view to say what happened', async ({ page }) => {
  let release!: () => void;
  const mock = await openOrder(page, () => VIEW);
  mock.on('order-approve', () => {
    // the answer is lost; the next view is slow to come
    mock.on('order-view', () => new Promise((r) => { release = () => r({ json: { ...VIEW, stage: 'approved', paymentState: 'captured' } }); }));
    return 'abort';
  });
  await hold(page);
  await expect(page.getByText("We're confirming your payment — check back in a minute")).toBeVisible();
  await expect(approveKey(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Decline' })).toHaveCount(0);
  await expect.poll(() => mock.named('order-view').length).toBe(2); // asked at once
  release();
  await expect(page.getByText("We're building your app.", { exact: true })).toBeVisible();
  await expect(page.getByText("We're confirming your payment — check back in a minute")).toHaveCount(0);
  expect(mock.named('order-approve')).toHaveLength(1);
});

test('approve: 409 wrong_stage shows the order as it is now', async ({ page }) => {
  let view: View = VIEW;
  const mock = await openOrder(page, () => view);
  mock.on('order-approve', () => {
    view = { ...VIEW, stage: 'declined', paymentState: 'released' }; // declined in another tab
    return { status: 409, json: { error: 'wrong_stage' } };
  });
  await expect(approveKey(page)).toBeVisible();
  const before = mock.named('order-view').length;
  await hold(page);
  await expect(page.getByText('You keep your brief. Thanks for trying NinthWindow.')).toBeVisible();
  expect(mock.named('order-view').length).toBeGreaterThan(before);
});

test('Decline is not offered while an approve is running', async ({ page }) => {
  let answer!: () => void;
  const mock = await openOrder(page, () => VIEW);
  mock.on('order-approve', () => new Promise((r) => { answer = () => r({ status: 402, json: { error: 'capture_failed' } }); }));
  await expect(page.getByRole('button', { name: 'Decline' })).toBeVisible();
  await hold(page);
  await expect.poll(() => mock.named('order-approve').length).toBe(1);
  await expect(page.getByRole('button', { name: 'Decline' })).toHaveCount(0);
  await expect(approveKey(page)).toHaveAttribute('aria-disabled', 'true');
  answer();
  await expect(page.getByRole('button', { name: 'Decline' })).toBeVisible();
});

test('decline 409: says so, then the note goes with the next view', async ({ page }) => {
  await page.clock.install();
  let view: View = VIEW;
  const mock = await openOrder(page, () => view);
  mock.on('order-decline', () => {
    view = { ...VIEW, paymentState: 'hold_expired' };
    return { status: 409, json: { error: 'wrong_stage' } };
  });
  await page.getByRole('button', { name: 'Decline' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Decline' }).click();
  await expect(page.getByText("This order can't be declined any more.")).toBeVisible();
  await page.clock.runFor(60_000);
  await expect(page.getByText("This order can't be declined any more.")).toHaveCount(0);
});

test('arriving from another screen: the heading keeps focus when the order loads', async ({ page }) => {
  const mock = await mockBackend(page);
  let answer!: () => void;
  mock.on('order-view', () => new Promise((r) => { answer = () => r({ json: VIEW }); }));
  await page.goto('/#home');
  await page.evaluate((t) => { location.hash = `#order-${t}`; }, ORDER_TOKEN);
  await expect(h1(page)).toHaveText('Your order');
  await expect(h1(page)).toBeFocused();
  await expect.poll(() => mock.named('order-view').length).toBe(1);
  answer();
  await expect(h1(page)).toHaveText('Your brief is ready');
  await expect(h1(page)).toBeFocused();
  await expect(page.getByTestId('order-news')).toHaveText(''); // the first load is not news
});

test('declined: the brief is kept, a quiet belt, no approve', async ({ page }) => {
  await openOrder(page, () => ({ ...VIEW, stage: 'declined', paymentState: 'released' }));
  await expect(page.getByText('You keep your brief. Thanks for trying NinthWindow.')).toBeVisible();
  await expect(belt(page)).toHaveAttribute('aria-label', 'Order progress: declined after the brief');
  await expect(belt(page)).toHaveAttribute('data-quiet', 'true');
  await expect(page.getByRole('link', { name: 'Read your brief' })).toBeVisible();
  await expect(approveKey(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Decline' })).toHaveCount(0);
});

test('approved and later: we are building your app', async ({ page }) => {
  for (const [stage, light] of [['approved', 'Building, step 3'], ['testing', 'Testing, step 4']]) {
    await openOrder(page, () => ({ ...VIEW, stage, paymentState: 'captured' }));
    await page.reload(); // the same link: a hash change alone would not load it again
    await expect(page.getByText("We're building your app.", { exact: true })).toBeVisible();
    await expect(belt(page)).toHaveAttribute('aria-label', `Order progress: ${light} of 5`);
    await expect(approveKey(page)).toHaveCount(0);
  }
});

test('delivered: the belt is at Delivered, and the page no longer says we are building (order-app.spec covers the cards)', async ({ page }) => {
  await openOrder(page, () => ({ ...VIEW, stage: 'delivered', paymentState: 'captured' }));
  await expect(belt(page)).toHaveAttribute('aria-label', 'Order progress: Delivered, step 5 of 5');
  await expect(page.getByText("We're building your app.", { exact: true })).toHaveCount(0);
});

test('hold_failed: Confirm your card runs hold-confirm, Stripe.js confirmCardPayment, then polls straight away', async ({ page }) => {
  let view: View = { ...VIEW, paymentState: 'hold_failed' };
  const mock = await openOrder(page, () => view);
  mock.on('hold-confirm', () => {
    view = { ...VIEW, paymentState: 'held' };
    return { json: { clientSecret: 'pi_hold_1_secret_abc', paymentMethod: 'pm_1' } };
  });
  await expect(page.getByRole('button', { name: 'Confirm your card' })).toBeVisible();
  await expect(approveKey(page)).toHaveCount(0);
  expect(mock.stripeLoads()).toBe(0);
  const views = mock.named('order-view').length;
  await page.getByRole('button', { name: 'Confirm your card' }).click();
  await expect(approveKey(page)).toBeVisible();
  expect(mock.named('hold-confirm')[0]!.body).toEqual({ orderToken: ORDER_TOKEN });
  expect(mock.stripeLoads()).toBe(1);
  expect(await page.evaluate(() => (window as unknown as { __stripeCalls: unknown[] }).__stripeCalls)).toEqual([
    { key: 'pk_test_e2e', clientSecret: 'pi_hold_1_secret_abc', data: { payment_method: 'pm_1' } },
  ]);
  expect(mock.named('order-view').length).toBe(views + 1);
  await expect(page.getByRole('button', { name: 'Confirm your card' })).toHaveCount(0);
  expect(await mock.cspViolations()).toEqual([]); // Stripe.js and the functions host are allowed
});

test('hold_failed: a card Stripe refuses says so and keeps Confirm your card', async ({ page }) => {
  const mock = await openOrder(page, () => ({ ...VIEW, paymentState: 'hold_failed' }));
  mock.on('hold-confirm', () => ({ json: { clientSecret: 'pi_hold_1_secret_abc', paymentMethod: null } }));
  await page.addInitScript(() => { (window as unknown as { __stripeResult: unknown }).__stripeResult = { error: { message: 'Your card was declined.' } }; });
  await page.reload();
  await page.getByRole('button', { name: 'Confirm your card' }).click();
  await expect(page.getByText('Your card was declined.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm your card' })).toBeEnabled();
  expect(await page.evaluate(() => (window as unknown as { __stripeCalls: { data: unknown }[] }).__stripeCalls[0]!.data)).toBeUndefined();
});

test('hold_failed with nothing to confirm (no saved card): no Confirm your card, we will be in touch', async ({ page }) => {
  await openOrder(page, () => ({ ...VIEW, stage: 'submitted', paymentState: 'hold_failed', confirmable: false }));
  await expect(page.getByText("We couldn't place the hold on your card. We'll be in touch to sort it out.")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm your card' })).toHaveCount(0);
  await expect(approveKey(page)).toHaveCount(0);
});

test('hold_expired with no second chance open: an honest card, no approve, no Confirm your card', async ({ page }) => {
  await openOrder(page, () => ({ ...VIEW, paymentState: 'hold_expired', secondChanceUntil: null }));
  await expect(page.getByText('Your card hold ran out. This order will close, and you keep your brief.')).toBeVisible();
  await expect(approveKey(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Confirm your card' })).toHaveCount(0);
});

test('hold_expired before the brief: confirming comes with the brief', async ({ page }) => {
  await openOrder(page, () => ({ ...VIEW, stage: 'submitted', paymentState: 'hold_expired', secondChanceUntil: null }));
  await expect(page.getByText('Your card hold ran out. When your brief is ready, you can confirm your card to keep your order.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm your card' })).toHaveCount(0);
});

test('second chance (§13): the hold ran out; Confirm your card by the date posts hold-confirm, then the brief can be approved', async ({ page }) => {
  let view: View = { ...VIEW, paymentState: 'hold_expired', secondChanceUntil: '2026-12-09T10:00:00.000Z' };
  const mock = await openOrder(page, () => view);
  mock.on('hold-confirm', () => {
    view = { ...VIEW, paymentState: 'held', secondChanceUntil: null };
    return { json: { clientSecret: 'pi_rehold_1_secret_xyz', paymentMethod: 'pm_1' } };
  });
  await expect(page.getByText('Your card hold ran out — confirm your card to keep your order. Do this by Wed 9 Dec.')).toBeVisible();
  await expect(approveKey(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Decline' })).toBeVisible();
  for (const size of [{ width: 360, height: 640 }, { width: 640, height: 360 }]) {
    await page.setViewportSize(size);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.getByRole('button', { name: 'Confirm your card' }).click();
  await expect(approveKey(page)).toBeVisible();
  expect(mock.named('hold-confirm').map((c) => c.body)).toEqual([{ orderToken: ORDER_TOKEN }]);
  expect(await page.evaluate(() => (window as unknown as { __stripeCalls: unknown[] }).__stripeCalls)).toEqual([
    { key: 'pk_test_e2e', clientSecret: 'pi_rehold_1_secret_xyz', data: { payment_method: 'pm_1' } },
  ]);
  await expect(page.getByText(/Your card hold ran out/)).toHaveCount(0);
});

test('closed brief-only (§13): the order is closed, the brief is still readable', async ({ page }) => {
  await openOrder(page, () => ({ ...VIEW, stage: 'declined', paymentState: 'hold_expired', closedBriefOnly: true }));
  await expect(h1(page)).toHaveText('Your order is closed');
  await expect(page.getByText('This order is closed. Your brief is yours to keep.')).toBeVisible();
  await expect(page.getByText('Thanks for trying NinthWindow.', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Read your brief' })).toBeVisible();
  await expect(approveKey(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Confirm your card' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Decline' })).toHaveCount(0);
});

test("a 404 token: This link isn't valid.", async ({ page }) => {
  await openOrder(page, () => ({ status: 404, json: { error: 'not_found' } }));
  await expect(page.getByText("This link isn't valid.")).toBeVisible();
  await expect(belt(page)).toHaveCount(0);
});

test('429: a gentle retry', async ({ page }) => {
  let limited = true;
  await openOrder(page, () => (limited ? { status: 429, json: { error: 'rate_limited' } } : VIEW));
  await expect(page.getByText('Lots of checks on this order just now. Wait a minute, then try again.')).toBeVisible();
  limited = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(h1(page)).toHaveText('Your brief is ready');
});

test('offline: the last view stays, with a note', async ({ page }) => {
  let offline = false;
  await openOrder(page, () => (offline ? 'abort' : VIEW));
  await expect(h1(page)).toHaveText('Your brief is ready');
  offline = true;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByText(/You're offline/)).toBeVisible();
  await expect(h1(page)).toHaveText('Your brief is ready');
  await expect(approveKey(page)).toBeVisible();
});

test('polls every 60 s while visible, not while hidden, and at once when visible again', async ({ page }) => {
  await page.clock.install();
  const mock = await openOrder(page, () => VIEW);
  await expect(h1(page)).toHaveText('Your brief is ready');
  const n = () => mock.named('order-view').length;
  expect(n()).toBe(1);
  await page.clock.runFor(60_000);
  await expect.poll(n).toBe(2);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.runFor(180_000);
  expect(n()).toBe(2);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(n).toBe(3);
});

test('Read your brief fetches a fresh link when the one on the page is over 8 minutes old', async ({ page }) => {
  await page.clock.install();
  await serveBrief(page);
  let view: View | 'abort' = VIEW;
  await openOrder(page, () => view);
  await expect(page.getByRole('link', { name: 'Read your brief' })).toHaveAttribute('href', BRIEF_URL);
  view = 'abort'; // polls fail, so the link on the page grows old
  await page.clock.runFor(9 * 60_000);
  const fresh = BRIEF_URL.replace('first', 'fresh');
  view = { ...VIEW, briefUrl: fresh, brief: { markdown: null, pdfUrl: fresh } };
  const popup = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'Read your brief' }).click();
  const tab = await popup; // opened blank inside the tap, then sent to the fresh link
  await tab.waitForURL(fresh);
  expect(await tab.evaluate(() => window.opener)).toBeNull();
});

for (const size of [{ width: 360, height: 640 }, { width: 640, height: 360 }]) {
  test(`no sideways scroll at ${size.width}×${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    await openOrder(page, () => VIEW);
    await expect(approveKey(page)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

const section = (page: Page, name: string) => page.getByRole('region', { name });

test('submitted: what happens next, what you asked for, plan and payment, and who to ask', async ({ page }) => {
  await openOrder(page, () => ({
    ...VIEW, stage: 'submitted', briefUrl: undefined, photos: 2,
    refLinks: [{ url: 'https://dribbble.com/shots/1', note: 'this look' }, { url: 'https://example.com/app', note: '' }],
  }));
  const steps = section(page, 'What happens next');
  await expect(steps.getByRole('listitem')).toHaveCount(3);
  await expect(steps.getByRole('listitem').nth(0)).toContainText('at the latest by Monday, Dec 7');
  await expect(steps.getByRole('listitem').nth(1)).toContainText("Approve, and we charge the $84 we're holding");

  const asked = section(page, 'What you asked for');
  // starts folded so the approve buttons stay near the top; the title opens it
  await expect(asked.getByText('A plant-care tracker')).toBeHidden();
  await asked.getByText('What you asked for').click();
  await expect(asked.getByText('A plant-care tracker')).toBeVisible();
  await expect(asked).toContainText("What it's for");
  await expect(asked).toContainText('A plant-care tracker');
  await expect(asked).toContainText('2 photos');
  const look = asked.getByRole('link', { name: /this look/ });
  await expect(look).toHaveAttribute('href', 'https://dribbble.com/shots/1');
  await expect(look).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(asked.getByRole('link', { name: /example\.com\/app/ })).toBeVisible();

  const money = section(page, 'Your plan and payment');
  await expect(money).toContainText('2 weeks');
  await expect(money).toContainText('Up to 14 rounds of changes over 2 weeks.');
  await expect(money).toContainText('$15 brief fee paid, credited to your total.');
  await expect(money.getByTestId('preview-paid')).toHaveCount(0);
  await expect(money).toContainText('$84 held on your card, not charged until you approve');

  const ask = section(page, 'Questions?');
  await expect(ask.getByRole('link', { name: 'team@ninthwindow.app' })).toHaveAttribute('href', 'mailto:team@ninthwindow.app');
  await expect(ask).toContainText('or reply to any email from us.');
});

test('building: no next steps; an order with nothing to show has no request section', async ({ page }) => {
  await openOrder(page, () => ({ ...VIEW, stage: 'building', paymentState: 'captured', summary: [], refLinks: [], photos: 0, briefUrl: undefined }));
  await expect(h1(page)).toHaveText('Your app is in the works');
  await expect(section(page, 'What happens next')).toHaveCount(0);
  await expect(section(page, 'What you asked for')).toHaveCount(0);
  await expect(section(page, 'Your plan and payment')).toBeVisible();
  await expect(section(page, 'Questions?')).toBeVisible();
});

test('1 photo reads as "1 photo"; an old order view without the new fields still opens', async ({ page }) => {
  await openOrder(page, () => ({ ...VIEW, stage: 'submitted', briefUrl: undefined, photos: 1 }));
  await expect(section(page, 'What you asked for')).toContainText('1 photo');
  await expect(section(page, 'What you asked for')).not.toContainText('1 photos');
});

test('preview link: with a sketchUrl the order page offers "Tap through your preview" (https, new tab, noopener)', async ({ page }) => {
  await openOrder(page, () => ({ ...VIEW, sketchUrl: 'https://sketch.example.test/nw-abc/' }));
  const link = page.getByRole('link', { name: /Tap through your preview/ });
  await expect(link).toHaveAttribute('href', 'https://sketch.example.test/nw-abc/');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
});

test('preview link: no sketchUrl, null, or a link that is not https shows nothing', async ({ page }) => {
  for (const sketchUrl of [undefined, null, 'http://sketch.example.test/', 'javascript:alert(1)']) {
    await openOrder(page, () => ({ ...VIEW, sketchUrl }));
    await expect(page.getByText('Order #1001 · Maria')).toBeVisible();
    await expect(page.getByText('Tap through your preview')).toHaveCount(0);
  }
});

test('the Clickable preview is itemized: paid today, plan and payment, and its refund', async ({ page }) => {
  let v: View = { ...VIEW, previewCents: 2000, previewRefund: null };
  await beforeHoldEnds(page);
  await openOrder(page, () => v);
  await expect(page.getByTestId('money')).toContainText('Paid today$35');
  const money = section(page, 'Your plan and payment');
  await expect(money).toContainText('$15 brief fee paid, credited to your total.');
  await expect(money.getByTestId('preview-paid')).toHaveText('$20 paid for the Clickable preview, not part of the plan price.');
  v = { ...v, previewRefund: 'refunded' };
  await page.reload();
  await expect(money.getByTestId('preview-paid')).toHaveText("$20 Clickable preview: refunded, as we didn't send it.");
});

test('building after capture: paid in all counts a kept preview', async ({ page }) => {
  await openOrder(page, () => ({ ...VIEW, stage: 'building', paymentState: 'captured', previewCents: 2000, previewRefund: null }));
  await expect(page.getByText('Paid in all: $119.')).toBeVisible();
});

// ---------- Plan 4a: build the full version, the $39 version, or no thanks ----------

const SHOTS = '../../.superpowers/sdd/2026-12-15-plan-4a-two-paths/task-7-shots';
const P2 = {
  kind: 'full', state: 'offered', totalCents: 34900, halfCents: 17500,
  items: ['Sign-in, synced across phone, tablet and computer', 'Shared with your family', 'Up to 10 screens', "2 weeks of changes after it's done"],
  lines: ['Build, first 5 hours: $150.00', 'Extra hours, 7 at $25: $175.00', 'AI use: $30.00', 'Margin (5%): $17.75',
    'Your $24 start, credited: −$24.00', "Total: $349.00 (half to start, half at the halfway check)"],
  diy: ['AI plan: about $20 a month', "Extra AI usage when a build runs past a plan's limits: about $24–$60",
    "Your time: about 36–60 hours, more if you're new to this", 'About $44–$80, plus your time. The brief and the plan are yours either way.'],
  eta: '2026-12-19', payUrl: null,
};
const BASIC = {
  ...VIEW, number: 1042, plan: 'basic', holdCents: 2400, holdExpiresAt: '2026-12-21T10:00:00.000Z',
  brief: { markdown: 'A shared plant-care tracker for the whole family.', pdfUrl: BRIEF_URL }, path2: P2,
};
const RECOMMENDED = {
  ...BASIC, number: 1043, firstName: 'Sam',
  brief: { markdown: 'A one-tap water tracker with a daily goal.', pdfUrl: BRIEF_URL },
  path2: { ...P2, kind: 'recommended', totalCents: 7100, halfCents: 3600, eta: '2026-12-18',
    lines: ['Build, first 3 hours: $75.00', 'AI use: $15.00', 'Margin (5%): $4.50', 'Your $24 start, credited: −$24.00',
      "Total: $71.00 (half to start, half at the halfway check)"],
    diy: ['AI plan: about $20 a month', "Extra AI usage when a build runs past a plan's limits: about $6–$15",
      "Your time: about 9–15 hours, more if you're new to this", 'About $26–$35, plus your time. The brief and the plan are yours either way.'],
    items: [
    '**Streaks and a weekly chart**, so progress is easy to see', "**Smart nudges** that back off once you're on track",
    '**A share card** to send a friend your week'] },
};
/** The build and No thanks keys' accessible names, top to bottom. */
const pathKeys = (page: Page) => page.locator('main').getByRole('button', { name: /^(Build the|No thanks)/ })
  .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? e.textContent));

/** No sideways scroll at 360 px. */
async function noSideways(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
}

test('brief with a full-version quote: full, $39, No thanks; holding the full version calls order-full once, then Pay the first half', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await beforeHoldEnds(page);
  let view: View = BASIC;
  const mock = await openOrder(page, () => view);
  mock.on('order-full', () => {
    view = { ...BASIC, stage: 'full_build', paymentState: 'released', path2: { ...P2, state: 'awaiting_first', payUrl: 'https://checkout.stripe.com/c/pay/cs_1' } };
    return { json: { state: 'awaiting_first', payUrl: 'https://checkout.stripe.com/c/pay/cs_1' } };
  });
  await expect(h1(page)).toHaveText('Your brief is ready');
  await expect.poll(() => pathKeys(page)).toEqual(['Build the full version ($349)', 'Build the $39 version', "No thanks, I'll keep my brief"]);
  await expect(page.getByText("Pick how you'd like it built")).toBeVisible();
  await expect(page.getByText('Hold to confirm. Your $24 hold is released. Nothing is charged until your build starts.')).toBeVisible();
  await expect(page.getByText(/Get a quote/i)).toHaveCount(0);
  await noSideways(page);
  await page.screenshot({ path: `${SHOTS}/brief-full-quote.png`, fullPage: true });

  await page.getByRole('button', { name: 'Build the full version ($349)' }).click(); // a tap is not a hold
  expect(mock.named('order-full')).toHaveLength(0);
  await hold(page, 'Build the full version ($349)');
  await expect(h1(page)).toHaveText('Your build is ready to start');
  const pay = page.getByRole('link', { name: 'Pay the first half ($175)' });
  await expect(pay).toHaveAttribute('href', 'https://checkout.stripe.com/c/pay/cs_1');
  expect(mock.named('order-full')).toHaveLength(1);
  expect(mock.named('order-full')[0]!.body).toEqual({ orderToken: ORDER_TOKEN });
  expect(mock.named('order-approve')).toHaveLength(0);
  await noSideways(page);
});

test('brief with a recommended quote: $39 first, the recommended card with Our pick, then No thanks', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await beforeHoldEnds(page);
  await openOrder(page, () => RECOMMENDED);
  await expect.poll(() => pathKeys(page)).toEqual(['Build the $39 version', 'Build the recommended version ($71)', "No thanks, I'll keep my brief"]);
  await expect(page.getByText('Our pick')).toBeVisible();
  await page.getByText('See where the money goes').click();
  await expect(page.getByText('Build, first 3 hours')).toBeVisible();
  await expect(page.getByText('Doing it yourself', { exact: true })).toBeVisible();
  await expect(page.getByText('About $26–$35, plus your time. The brief and the plan are yours either way.')).toBeVisible();
  await expect(page.getByText('Your brief, plus three things we think would make it great:')).toBeVisible();
  await noSideways(page);
  await page.screenshot({ path: `${SHOTS}/brief-recommended-quote.png`, fullPage: true });
});

test('brief without a quote: the $39 version and No thanks only; No thanks opens the decline sheet', async ({ page }) => {
  await beforeHoldEnds(page);
  const mock = await openOrder(page, () => ({ ...BASIC, path2: null }));
  mock.on('order-approve', () => ({ json: { stage: 'approved', paymentState: 'captured' } }));
  await expect.poll(() => pathKeys(page)).toEqual(['Build the $39 version', "No thanks, I'll keep my brief"]);
  await page.getByRole('button', { name: "No thanks, I'll keep my brief" }).click();
  await expect(page.getByRole('dialog', { name: 'Decline this brief?' })).toBeVisible();
  await page.getByRole('button', { name: 'Keep it' }).click();
  await hold(page, 'Build the $39 version');
  await expect.poll(() => mock.named('order-approve').length).toBe(1);
});

test('full_build queued: in line, the estimated finish, nothing to pay yet', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await openOrder(page, () => ({ ...BASIC, stage: 'full_build', paymentState: 'released', path2: { ...P2, state: 'queued', eta: '2027-01-02' } }));
  await expect(h1(page)).toHaveText("You're in line");
  await expect(page.getByText(/^You're in the queue\./)).toBeVisible();
  await expect(page.getByText('Sat Jan 2')).toBeVisible();
  await expect(page.getByText('Changed your mind?')).toBeVisible();
  await expect(page.getByRole('link', { name: /^Pay/ })).toHaveCount(0);
  await noSideways(page);
  await page.screenshot({ path: `${SHOTS}/full-build-queued.png`, fullPage: true });
});

// ---------- The halfway check (0038): pay the second half and finish, or stop and keep the halfway build ----------

const CHECK = { previewUrl: 'https://preview.example.com/b1', done: ['Home screen', 'Log a plant'], left: ['Reminders', 'Share with family'] };
const HALFWAY = {
  ...BASIC, stage: 'full_build', paymentState: 'released',
  path2: { ...P2, state: 'awaiting_second', halfway: CHECK, payUrl: 'https://checkout.stripe.com/c/pay/cs_2' },
};

test('the halfway check: the preview, built so far, still to build, Pay the second half and finish, at 360 px', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await openOrder(page, () => HALFWAY);
  await expect(h1(page)).toHaveText('Your halfway check is ready');
  await expect(page.getByRole('link', { name: 'Try the halfway build' })).toHaveAttribute('href', 'https://preview.example.com/b1');
  const check = page.getByTestId('halfway');
  await expect(check.getByRole('heading', { name: 'Built so far' })).toBeVisible();
  await expect(check.getByRole('heading', { name: 'Still to build' })).toBeVisible();
  await expect(check.getByRole('listitem')).toHaveText([...CHECK.done, ...CHECK.left]);
  await expect(page.getByRole('link', { name: 'Pay the second half ($174) and finish' }))
    .toHaveAttribute('href', 'https://checkout.stripe.com/c/pay/cs_2');
  const stop = page.getByRole('button', { name: 'Stop here and keep the halfway build' });
  await expect(stop).toBeVisible();
  const box = (await stop.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  await noSideways(page);
});

test('Stop here asks first in a sheet; confirmed, it calls order-full stop once and shows the stopped page', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  let view: View = HALFWAY;
  const mock = await openOrder(page, () => view);
  mock.on('order-full', () => {
    view = { ...HALFWAY, stage: 'complete', path2: { ...HALFWAY.path2, state: 'stopped', payUrl: null } };
    return { json: { state: 'stopped' } };
  });
  await page.getByRole('button', { name: 'Stop here and keep the halfway build' }).click();
  const sheet = page.getByRole('dialog', { name: 'Stop at the halfway check?' });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: 'Keep going' }).click();
  await expect(sheet).toHaveCount(0);
  expect(mock.named('order-full')).toHaveLength(0);
  await page.getByRole('button', { name: 'Stop here and keep the halfway build' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Stop here', exact: true }).click();
  await expect(h1(page)).toHaveText("You stopped the build. We'll send you everything built so far.");
  expect(mock.named('order-full')).toHaveLength(1);
  expect(mock.named('order-full')[0]!.body).toEqual({ orderToken: ORDER_TOKEN, action: 'stop', from: 'awaiting_second' });
  await expect(page.getByRole('link', { name: /^Pay/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Pay/ })).toHaveCount(0);
  await expect(page.getByTestId('full-build')).toBeVisible();
  await expect(page.getByText('Your plan and payment')).toHaveCount(0);
  await noSideways(page);
});

test('the second half paid just before a stop from the halfway check (409 changed): the page refreshes and says so', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  let view: View = HALFWAY;
  const mock = await openOrder(page, () => view);
  mock.on('order-full', () => {
    view = { ...HALFWAY, path2: { ...HALFWAY.path2, state: 'finishing', payUrl: null } };
    return { status: 409, json: { error: 'changed' } };
  });
  await page.getByRole('button', { name: 'Stop here and keep the halfway build' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Stop here', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('full-build').getByRole('alert')).toHaveText('Your order changed just now. Take a look before stopping.');
  await expect(h1(page)).toHaveText("Paid in full. We're finishing your app.");
  await expect(page.getByTestId('full-build')).toContainText('Paid at halfway');
  expect(mock.named('order-full')).toHaveLength(1);
  await noSideways(page);
});

test('finishing: paid in full, we are finishing your app; nothing to pay; the quiet stop', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await openOrder(page, () => ({ ...HALFWAY, path2: { ...HALFWAY.path2, state: 'finishing', payUrl: null } }));
  await expect(h1(page)).toHaveText("Paid in full. We're finishing your app.");
  await expect(page.getByRole('link', { name: /^Pay/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Stop here/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: "Stop and take what's built" })).toBeVisible();
  await noSideways(page);
});

test('mid-build (in_progress): Stop and take what\'s built asks first, says nothing is refunded, then stops once', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const BUILDING = { ...HALFWAY, path2: { ...HALFWAY.path2, state: 'in_progress', halfway: null, payUrl: null } };
  let view: View = BUILDING;
  const mock = await openOrder(page, () => view);
  mock.on('order-full', () => {
    view = { ...BUILDING, stage: 'complete', path2: { ...BUILDING.path2, state: 'stopped', stoppedFrom: 'in_progress' } };
    return { json: { state: 'stopped' } };
  });
  const key = page.getByRole('button', { name: "Stop and take what's built" });
  await expect(key).toBeVisible();
  expect((await key.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await key.click();
  const sheet = page.getByRole('dialog', { name: 'Stop the build?' });
  await expect(sheet).toContainText("We'll stop work and send you everything built so far.");
  await expect(sheet).toContainText("What you've paid covers the work started, so it isn't refunded.");
  await noSideways(page);
  await sheet.getByRole('button', { name: 'Stop the build', exact: true }).click();
  await expect(h1(page)).toHaveText("You stopped the build. We'll send you everything built so far.");
  expect(mock.named('order-full')).toHaveLength(1);
  expect(mock.named('order-full')[0]!.body).toEqual({ orderToken: ORDER_TOKEN, action: 'stop', from: 'in_progress' });
  await expect(page.getByRole('button', { name: /^Stop/ })).toHaveCount(0);
  await noSideways(page);
  await page.screenshot({ path: `${SHOTS}/full-build-stopped.png`, fullPage: true });
});

// 1x1 PNG standing in for a phone shot (served for the mockup URLs: page.route does not reach the real storage host)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
const SHOT = (n: number) => `https://storage.test/storage/v1/object/sign/brief-mockups/o1/s${n}.png?token=t`;

test('designed brief: the pictures sit above the text, nothing scrolls sideways at 360 and wider', async ({ page }) => {
  await beforeHoldEnds(page);
  await openOrder(page, () => ({ ...VIEW, brief: { markdown: MD, pdfUrl: BRIEF_URL, headline: 'Never forget a plant',
    mockups: [1, 2, 3].map((n) => ({ url: SHOT(n), alt: ['Today', 'Plants', 'Reminders'][n - 1] })) } }));
  // registered after the backend mock, so it wins for the shots; reload so they load
  await page.route('https://storage.test/storage/v1/object/sign/brief-mockups/**', (r) => r.fulfill({ contentType: 'image/png', body: PNG }));
  await page.reload();
  const pics = page.getByTestId('brief-pictures');
  await expect(pics.getByText('Never forget a plant')).toBeVisible();
  await expect(pics.getByText('How it works')).toBeVisible();
  await expect(pics.getByRole('img')).toHaveCount(3);
  await expect(pics.getByRole('img', { name: 'Plants' })).toHaveAttribute('loading', 'lazy');
  const picsBox = (await pics.boundingBox())!;
  const textBox = (await page.getByRole('heading', { name: 'Plant tracker' }).boundingBox())!;
  const above = picsBox.y + picsBox.height <= textBox.y + 1;
  expect(above).toBe(true);
  for (const w of [360, 768, 1100]) {
    await page.setViewportSize({ width: w, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  if (process.env.SHOTS) {
    for (const w of [360, 900]) {
      await page.setViewportSize({ width: w, height: 900 });
      await pics.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `/tmp/nw-shots/order-brief-mockups-${w}.png`, fullPage: false });
    }
  }
});

test('plain brief: no pictures', async ({ page }) => {
  await openOrder(page, () => ({ ...VIEW, brief: { markdown: MD, pdfUrl: BRIEF_URL, mockups: [], headline: null } }));
  await expect(page.getByTestId('brief-pictures')).toHaveCount(0);
});

test("the quoted version's 2 preview pictures sit on its card, above its price and button; none without them", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await beforeHoldEnds(page);
  const full = [1, 2].map((n) => ({ url: `https://storage.test/storage/v1/object/sign/brief-mockups/o1/full-${n}.png?token=t`, alt: ['Sign in', 'Shared list'][n - 1]! }));
  await openOrder(page, () => ({ ...BASIC, brief: { ...BASIC.brief, fullMockups: full } }));
  await page.route('https://storage.test/storage/v1/object/sign/brief-mockups/**', (r) => r.fulfill({ contentType: 'image/png', body: PNG }));
  await page.reload();
  const card = page.getByTestId('path-quoted');
  const pics = card.getByTestId('full-pictures');
  await expect(pics.getByText('A peek at the full version')).toBeVisible();
  await expect(pics.getByRole('img')).toHaveCount(2);
  await expect(pics.getByRole('img', { name: 'Shared list' })).toBeVisible();
  const picsBox = (await pics.boundingBox())!;
  const priceBox = (await card.locator('.nw-paths__price').boundingBox())!;
  expect(picsBox.y + picsBox.height).toBeLessThanOrEqual(priceBox.y + 1);
  await noSideways(page);
  if (process.env.SHOTS) {
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: '/tmp/nw-shots/order-full-pictures-360.png', fullPage: false });
  }
});

test("no preview pictures on the quoted card when the brief has none", async ({ page }) => {
  await beforeHoldEnds(page);
  await openOrder(page, () => BASIC);
  await expect(page.getByTestId('path-quoted')).toBeVisible();
  await expect(page.getByTestId('full-pictures')).toHaveCount(0);
});
