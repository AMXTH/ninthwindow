import { expect, test, type Page } from '@playwright/test';
import { FOUNDING_PRICES as FOUNDING, mockBackend, seedFlow, TOKEN } from './mock.ts';

const STANDARD_PRICES = { tier: 'standard', feeCents: 1900, plans: { starter: { totalCents: 7900, holdCents: 6000 },
  two_weeks: { totalCents: 14900, holdCents: 13000 }, thirty_days: { totalCents: 19900, holdCents: 18000 } } };

const h1 = (page: Page) => page.locator('main h1');
const ANSWERS = { purpose: 'A plant tracker that reminds me to water', users: 'Just me', remembers: 'Plant names' };
const CARDS = [
  { key: 'purpose', title: "What it's for", text: 'A plant-care tracker that reminds me when each houseplant needs water.', flagged: false, note: '' },
  { key: 'users', title: 'Who uses it', text: 'Just you, on your own phone.', flagged: false, note: '' },
  { key: 'remembers', title: 'What it remembers', text: 'Plant names and last watering date.', flagged: false, note: '' },
];
const STRIPE_URL = 'https://checkout.stripe.test/c/pay/cs_test_1';
const SESSION = 'cs_test_a1B2c3D4e5F6g7H8i9J0_kLmN';
const ORDER_TOKEN = 'order-token-abcdefghijklmnopqrstuvwxyz0123456';

/** A client who has answered and is about to review: a draft on the server, answers on this phone. */
async function atSummary(page: Page, summarize: Parameters<Awaited<ReturnType<typeof mockBackend>>['on']>[1]) {
  const mock = await mockBackend(page);
  mock.on('summarize', summarize);
  await seedFlow(page, { resumeToken: TOKEN, answers: ANSWERS });
  await page.goto('/#summary');
  return mock;
}

const REWRITTEN = 'Plant names, last watering date, a photo of each plant and when it was repotted.';
/** summarize: the initial summary, then each card update answered with that card rewritten. */
const updating = (roundsLeft = 10) => (b: Record<string, unknown>) => b.mode === 'initial'
  ? { json: { cards: CARDS, roundsLeft, fallback: false } }
  : { json: { cards: CARDS.map((c) => c.key === b.key ? { ...c, text: REWRITTEN } : c), roundsLeft: roundsLeft - 1, fallback: false } };

test('Summary: Update this card rewrites only that card; "Updated ✓" shows; line reads "9 card updates left"', async ({ page }) => {
  const mock = await atSummary(page, updating());
  await expect(h1(page)).toHaveText("Here's your app, in brief");
  await expect(page.locator('main h1')).toHaveCount(1);
  await expect(page.getByText('Plant names and last watering date.')).toBeVisible();
  await expect.poll(() => mock.named('track').map((c) => c.body.kind)).toContain('summary');
  await expect(page.getByText('10 card updates left')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Rewrite flagged/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Update / })).toHaveCount(0); // no card is flagged yet

  await page.getByRole('button', { name: "Mark What it's for as right" }).click();
  await expect(page.getByRole('button', { name: "Mark What it's for as right" })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Flag What it remembers' }).click();
  const update = page.getByRole('button', { name: 'Update What it remembers' });
  await expect(update).toHaveText('Update this card');
  await expect(update).toBeDisabled(); // empty note
  await page.getByLabel('Note for What it remembers').fill('Also photos of each plant, and when I repotted it.');
  await update.click();

  await expect(page.getByText(REWRITTEN)).toBeVisible();
  await expect(page.getByText('Updated ✓')).toBeVisible();
  await expect(page.getByText('9 card updates left')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Flag What it remembers' })).toHaveAttribute('aria-pressed', 'false');
  for (const c of CARDS.slice(0, 2)) await expect(page.getByText(c.text)).toBeVisible();
  await expect(page.locator('[data-fresh]')).toHaveCount(1);
  await expect(page.locator('[data-fresh]')).toContainText('repotted');
  await expect(page.getByText('Updated ✓')).toHaveCount(0, { timeout: 4000 });

  // the flag and note reached the server before the update (summarize reads the stored summary)
  const at = mock.calls.findIndex((c) => c.name === 'summarize' && c.body.mode === 'rewrite');
  expect(mock.calls[at]!.body.key).toBe('remembers');
  const lastSave = mock.calls.map((c) => c.name).slice(0, at).lastIndexOf('draft-save');
  expect(lastSave).toBeGreaterThan(-1);
  const saved = mock.calls[lastSave]!.body.summary as { cards: typeof CARDS };
  expect(saved.cards.find((c) => c.key === 'remembers')).toMatchObject({ flagged: true, note: 'Also photos of each plant, and when I repotted it.' });
  expect(Object.keys(saved)).toEqual(['cards']);
  expect(mock.named('summarize').map((c) => c.body.mode)).toEqual(['initial', 'rewrite']);
});

test('Summary: two updates do not overlap; a card flagged meanwhile keeps its flag and note and is saved after', async ({ page }) => {
  let release!: () => void;
  const answered = new Promise<void>((r) => { release = r; });
  const mock = await atSummary(page, async (b) => {
    if (b.mode === 'initial') return { json: { cards: CARDS, roundsLeft: 10, fallback: false } };
    await answered;
    return { json: { cards: CARDS.map((c) => c.key === 'remembers' ? { ...c, text: REWRITTEN } : c), roundsLeft: 9, fallback: false } };
  });
  await page.getByRole('button', { name: 'Flag What it remembers' }).click();
  await page.getByLabel('Note for What it remembers').fill('Add photos');
  await page.getByRole('button', { name: 'Update What it remembers' }).click();
  await expect(page.getByRole('button', { name: 'Updating What it remembers' })).toHaveText('Updating…');
  // review M-4: the card being updated cannot be ticked or unflagged meanwhile
  await expect(page.getByRole('button', { name: 'Mark What it remembers as right' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Flag What it remembers' })).toBeDisabled();
  await page.getByRole('button', { name: 'Flag Who uses it' }).click();
  await page.getByLabel('Note for Who uses it').fill('It is for my whole family');
  await expect(page.getByRole('button', { name: 'Update Who uses it' })).toBeDisabled();
  await page.getByLabel('Note for What it remembers').focus().catch(() => {}); // blur: no save mid-update
  const savesBefore = mock.named('draft-save').length;
  release();
  await expect(page.getByText(REWRITTEN)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Flag Who uses it' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Note for Who uses it')).toHaveValue('It is for my whole family');
  await expect(page.getByRole('button', { name: 'Update Who uses it' })).toBeEnabled();
  await expect.poll(() => mock.named('draft-save').length).toBe(savesBefore + 1);
  const saved = mock.named('draft-save').at(-1)!.body.summary as { cards: typeof CARDS };
  expect(saved.cards.find((c) => c.key === 'users')).toMatchObject({ flagged: true, note: 'It is for my whole family' });
  expect(saved.cards.find((c) => c.key === 'remembers')).toMatchObject({ flagged: false, text: REWRITTEN });
  expect(mock.named('summarize').filter((c) => c.body.mode === 'rewrite')).toHaveLength(1);
});

test('Summary: Update is disabled for a blank note', async ({ page }) => {
  const mock = await atSummary(page, updating());
  await page.getByRole('button', { name: 'Flag Who uses it' }).click();
  await page.getByLabel('Note for Who uses it').fill('   ');
  await expect(page.getByRole('button', { name: 'Update Who uses it' })).toBeDisabled();
  expect(mock.named('summarize')).toHaveLength(1);
});

test('Summary: no updates left (429 no_rounds) disables every Update and says so; too_large gets a friendly message', async ({ page }) => {
  let reply: { status: number; json: unknown } = { status: 400, json: { error: 'too_large' } };
  await atSummary(page, (b) => b.mode === 'initial' ? { json: { cards: CARDS, roundsLeft: 1, fallback: false } } : reply);
  await expect(page.getByText('1 card update left')).toBeVisible();
  await page.getByRole('button', { name: 'Flag Who uses it' }).click();
  await page.getByLabel('Note for Who uses it').fill('My partner too');
  await page.getByRole('button', { name: 'Flag What it remembers' }).click();
  await page.getByLabel('Note for What it remembers').fill('Add photos');
  const update = page.getByRole('button', { name: 'Update Who uses it' });
  await update.click();
  await expect(page.getByRole('alert')).toContainText('too long');
  reply = { status: 429, json: { error: 'no_rounds' } };
  await update.click();
  await expect(page.getByRole('alert')).toContainText('used all 10 card updates');
  await expect(update).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Update What it remembers' })).toBeDisabled();
  await expect(page.getByText('0 card updates left')).toBeVisible();
  await expect(page.getByLabel('Note for Who uses it')).toHaveValue('My partner too');
});

test('Summary: ticking a flagged card with a note asks "Drop your note?"', async ({ page }) => {
  await atSummary(page, updating());
  const tick = page.getByRole('button', { name: 'Mark Who uses it as right' });
  await page.getByRole('button', { name: 'Flag Who uses it' }).click();
  await page.getByLabel('Note for Who uses it').fill('My partner too');
  await tick.click();
  await expect(page.getByText('Drop your note?')).toBeVisible();
  await page.getByRole('button', { name: 'Keep editing' }).click();
  await expect(page.getByText('Drop your note?')).toHaveCount(0);
  await expect(page.getByLabel('Note for Who uses it')).toHaveValue('My partner too');
  await expect(tick).toHaveAttribute('aria-pressed', 'false');
  await tick.click();
  await page.getByRole('button', { name: 'Drop it' }).click();
  await expect(tick).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Note for Who uses it')).toHaveCount(0);
  // flagged again, the note box is empty: the note was dropped, not hidden
  await page.getByRole('button', { name: 'Flag Who uses it' }).click();
  await expect(page.getByLabel('Note for Who uses it')).toHaveValue('');
  // a flagged card with an empty note ticks at once
  await tick.click();
  await expect(tick).toHaveAttribute('aria-pressed', 'true');
});

test('Summary: the drop prompt takes the focus, closes when the card is ticked another way, and Drop it always ticks', async ({ page }) => {
  await atSummary(page, updating());
  const tick = page.getByRole('button', { name: 'Mark Who uses it as right' });
  await page.getByRole('button', { name: 'Flag Who uses it' }).click();
  await page.getByLabel('Note for Who uses it').fill('My partner too');
  await tick.click();
  await expect(page.getByRole('button', { name: 'Keep editing' })).toBeFocused(); // review M-6
  // review M-3: emptying the note and ticking again ticks the card and closes the prompt
  await page.getByLabel('Note for Who uses it').fill('');
  await tick.click();
  await expect(tick).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Drop your note?')).toHaveCount(0);
});

test('Summary: the not-applied warning comes back for a new note', async ({ page }) => {
  await atSummary(page, updating());
  await page.getByRole('button', { name: 'Flag Who uses it' }).click();
  await page.getByLabel('Note for Who uses it').fill('My partner too');
  const go = page.getByRole('button', { name: 'Looks right', exact: true });
  const warn = page.getByRole('status').filter({ hasText: "A note isn't applied yet" });
  await go.click();
  await expect(warn).toBeVisible();
  await page.getByRole('button', { name: 'Mark Who uses it as right' }).click();
  await page.getByRole('button', { name: 'Drop it' }).click();
  await expect(warn).toHaveCount(0);
  // review M-7: a new note later warns again instead of going straight on
  await page.getByRole('button', { name: 'Flag What it remembers' }).click();
  await page.getByLabel('Note for What it remembers').fill('Add photos');
  await expect(warn).toHaveCount(0);
  await go.click();
  await expect(warn).toBeVisible();
  await expect(page).toHaveURL(/#summary$/);
});

test('Summary: in fallback mode a flagged card can still be updated', async ({ page }) => {
  await atSummary(page, (b) => b.mode === 'initial'
    ? { json: { cards: CARDS, roundsLeft: 10, fallback: true } }
    : { json: { cards: CARDS.map((c) => c.key === 'users' ? { ...c, text: 'You and your partner.' } : c), roundsLeft: 9, fallback: false } });
  await page.getByRole('button', { name: 'Flag Who uses it' }).click();
  await page.getByLabel('Note for Who uses it').fill('My partner too');
  await page.getByRole('button', { name: 'Update Who uses it' }).click(); // review M-2
  await expect(page.getByLabel('Edit Who uses it')).toHaveValue('You and your partner.');
  await expect(page.getByText('9 card updates left')).toBeVisible();
});

test('Summary: an unapplied note warns once on Looks right, then carries on', async ({ page }) => {
  await atSummary(page, updating());
  await page.getByRole('button', { name: 'Flag Who uses it' }).click();
  await page.getByLabel('Note for Who uses it').fill('My partner too');
  const go = page.getByRole('button', { name: 'Looks right', exact: true });
  await go.click();
  await expect(page.getByRole('status').filter({ hasText: "A note isn't applied yet — we'll still read it with your request." })).toBeVisible();
  await expect(page).toHaveURL(/#summary$/);
  await go.click();
  await expect(page).toHaveURL(/#plan$/);
});

test('Summary: when summarize falls back, the cards are editable, edits are saved and Continue still works', async ({ page }) => {
  const mock = await atSummary(page, () => ({ json: { cards: CARDS, roundsLeft: 10, fallback: true } }));
  await expect(page.getByText("We couldn't tidy this automatically — your answers are below; edit any card.")).toBeVisible();
  const field = page.getByLabel('Edit Who uses it');
  await expect(field).toHaveValue('Just you, on your own phone.');
  await field.fill('Me and my partner, on our phones.');
  await page.getByRole('button', { name: 'Looks right', exact: true }).click();
  await expect(page).toHaveURL(/#plan$/);
  await expect.poll(() => (mock.named('draft-save').at(-1)?.body.summary as { cards: typeof CARDS } | undefined)
    ?.cards.find((c) => c.key === 'users')?.text).toBe('Me and my partner, on our phones.');
  // coming back shows the edit, without asking the server again
  await page.goBack();
  await expect(page.getByLabel('Edit Who uses it')).toHaveValue('Me and my partner, on our phones.');
  expect(mock.named('summarize')).toHaveLength(1);
});

test('Summary: Save for later opens the save sheet', async ({ page }) => {
  await atSummary(page, () => ({ json: { cards: CARDS, roundsLeft: 10, fallback: false } }));
  await page.getByRole('button', { name: 'Save for later' }).click();
  await expect(page.getByRole('dialog', { name: 'Save for later' })).toBeVisible();
});

/** On the Plan screen with a summary saved on the server. */
async function atPlan(page: Page) {
  const mock = await mockBackend(page);
  await page.route('https://checkout.stripe.test/**', (r) => r.fulfill({ contentType: 'text/html', body: '<h1>Stripe Checkout</h1>' }));
  await seedFlow(page, { resumeToken: TOKEN, answers: ANSWERS, summary: { cards: CARDS, fallback: false } });
  await page.goto('/#plan');
  return mock;
}

test('Plan: the dial shows live prices; Continue sends checkout with the plan, email and first name and goes to Stripe', async ({ page }) => {
  const mock = await atPlan(page);
  mock.on('checkout', () => ({ json: { url: STRIPE_URL } }));
  await expect(h1(page)).toHaveText('Pick your plan');
  await expect(page.getByText('Founding price')).toBeVisible();
  const dial = page.getByRole('slider', { name: 'Plan' });
  await dial.focus();
  await page.keyboard.press('Home');
  await expect(dial).toHaveAttribute('aria-valuetext', 'Starter');
  await expect(page.getByTestId('plan-total')).toHaveText('$49');
  await page.keyboard.press('ArrowRight');
  await expect(dial).toHaveAttribute('aria-valuenow', '1');
  await expect(page.getByTestId('plan-total')).toHaveText('$99');
  await expect(page.getByText('Today: $15 brief fee (credited) · Held, not charged: $84 · Brief in up to 72 hours')).toBeVisible();

  await page.getByLabel('First name').fill('Ann');
  await page.getByLabel('Email').fill('ann@example.com');
  await page.getByRole('button', { name: /Continue to secure payment/ }).click();
  await expect(page).toHaveURL(STRIPE_URL);
  const c = mock.named('checkout');
  expect(c).toHaveLength(1);
  expect(c[0]!.body).toEqual({ resumeToken: TOKEN, plan: 'two_weeks', email: 'ann@example.com', firstName: 'Ann', turnstile: 'e2e-turnstile-token',
    preview: false, quote: { tier: 'founding', feeCents: 1500, totalCents: 9900 } });
});

test('Plan: ticking Clickable preview changes the Today line, and checkout carries preview and the quote\'s previewCents', async ({ page }) => {
  const mock = await atPlan(page);
  mock.on('checkout', () => ({ json: { url: STRIPE_URL } }));
  const box = page.getByRole('checkbox', { name: /Clickable preview \+\$20/ });
  await expect(box).not.toBeChecked();
  await expect(page.getByText('A simple tap-through sketch of your main screens')).toBeHidden();
  await page.getByRole('button', { name: "What's that?" }).click();
  await expect(page.getByText('A simple tap-through sketch of your main screens')).toBeVisible();
  await expect(page.locator('.nw-preview__sub b')).toHaveText('Not part of the plan price');
  await expect(box).not.toBeChecked();
  expect((await box.boundingBox())!.width).toBeGreaterThanOrEqual(44);
  await box.check();
  await expect(page.getByText('Today: $15 brief fee (credited) + $20 preview = $35')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('checkbox', { name: /Clickable preview/ })).toBeChecked(); // remembered on this phone
  await page.getByLabel('First name').fill('Ann');
  await page.getByLabel('Email').fill('ann@example.com');
  await page.getByRole('button', { name: /Continue to secure payment/ }).click();
  await expect(page).toHaveURL(STRIPE_URL);
  expect(mock.named('checkout')[0]!.body).toEqual({ resumeToken: TOKEN, plan: 'two_weeks', email: 'ann@example.com', firstName: 'Ann',
    turnstile: 'e2e-turnstile-token', preview: true, quote: { tier: 'founding', feeCents: 1500, totalCents: 9900, previewCents: 2000 } });
});

const WITH_TEXTS = { ...FOUNDING, smsEnabled: true };
const CONSENT = 'Order updates only, never marketing. Msg & data rates may apply. Reply STOP to opt out.';

test('Plan: with texts off the opt-in is not shown, and checkout carries no phone', async ({ page }) => {
  const mock = await atPlan(page);
  mock.on('prices', () => ({ json: { ...FOUNDING, smsEnabled: false } }));
  mock.on('checkout', () => ({ json: { url: STRIPE_URL } }));
  await page.reload();
  await expect(page.getByTestId('plan-total')).toBeVisible();
  await expect(page.getByLabel('Text me order updates (optional)')).toHaveCount(0);
  await expect(page.getByLabel('Mobile number (US)')).toHaveCount(0);
  await page.getByLabel('First name').fill('Ann');
  await page.getByLabel('Email').fill('ann@example.com');
  await page.getByRole('button', { name: /Continue to secure payment/ }).click();
  await expect(page).toHaveURL(STRIPE_URL);
  expect(mock.named('checkout')[0]!.body).not.toHaveProperty('phone');
  expect(mock.named('checkout')[0]!.body).not.toHaveProperty('smsConsent');
});

test('Plan: with texts on the box starts unticked; ticking shows the number field and consent line; both go in the checkout body', async ({ page }) => {
  const mock = await atPlan(page);
  mock.on('prices', () => ({ json: WITH_TEXTS }));
  mock.on('checkout', () => ({ json: { url: STRIPE_URL } }));
  await page.reload();
  const box = page.getByLabel('Text me order updates (optional)');
  await expect(box).toBeVisible();
  await expect(box).not.toBeChecked();
  await expect(page.getByLabel('Mobile number (US)')).toHaveCount(0);
  await box.check();
  const tel = page.getByLabel('Mobile number (US)');
  await expect(tel).toHaveAttribute('type', 'tel');
  await expect(tel).toHaveAttribute('autocomplete', 'tel');
  await expect(page.getByText(CONSENT)).toBeVisible();
  await page.getByLabel('First name').fill('Ann');
  await page.getByLabel('Email').fill('ann@example.com');
  await tel.fill('(555) 123-4567');
  await page.getByRole('button', { name: /Continue to secure payment/ }).click();
  await expect(page).toHaveURL(STRIPE_URL);
  expect(mock.named('checkout')[0]!.body).toMatchObject({ phone: '+15551234567', smsConsent: true });
});

test('Plan: a bad mobile number shows "Check the mobile number." and focuses the field; nothing is sent', async ({ page }) => {
  const mock = await atPlan(page);
  mock.on('prices', () => ({ json: WITH_TEXTS }));
  await page.reload();
  await page.getByLabel('Text me order updates (optional)').check();
  await page.getByLabel('First name').fill('Ann');
  await page.getByLabel('Email').fill('ann@example.com');
  await page.getByLabel('Mobile number (US)').fill('555-1234');
  await page.getByRole('button', { name: /Continue to secure payment/ }).click();
  await expect(page.getByText('Check the mobile number.')).toBeVisible();
  await expect(page.getByLabel('Mobile number (US)')).toBeFocused();
  expect(mock.named('checkout')).toHaveLength(0);
});

test('Plan: standard prices show no founding badge; failed prices offer a retry and never guess', async ({ page }) => {
  let fail = true;
  const mock = await atPlan(page);
  mock.on('prices', () => fail ? { status: 500, json: { error: 'server_error' } } : { json: STANDARD_PRICES });
  await page.reload();
  await expect(page.getByText("We couldn't load the prices.")).toBeVisible();
  await expect(page.locator('main')).not.toContainText('$');
  await expect(page.getByRole('button', { name: /Continue to secure payment/ })).toBeDisabled();
  fail = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  const dial = page.getByRole('slider', { name: 'Plan' });
  await dial.focus();
  await page.keyboard.press('End');
  await expect(page.getByTestId('plan-total')).toHaveText('$199');
  await expect(page.getByText('Today: $19 brief fee (credited) · Held, not charged: $180 · Brief in up to 72 hours')).toBeVisible();
  await expect(page.getByText('Founding price')).toHaveCount(0);
});

test.describe('desktop mouse', () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false });
  test('Plan: the dial turns with the mouse both ways, drag after drag (no native drag or text selection takes over)', async ({ page }) => {
    await atPlan(page);
    const knob = page.getByRole('slider', { name: 'Plan' });
    const b = (await knob.boundingBox())!;
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    const drag = async (fromDx: number, toDx: number) => {
      await page.mouse.move(cx + fromDx, cy - 30);
      await page.mouse.down();
      await page.mouse.move(cx + toDx, cy - 30, { steps: 10 });
      await page.mouse.up();
    };
    for (let round = 0; round < 3; round++) {
      await drag(0, -60);
      await expect(knob).toHaveAttribute('aria-valuetext', 'Starter');
      await drag(-40, 60);
      await expect(knob).toHaveAttribute('aria-valuetext', '30 days');
    }
    expect(await page.evaluate(() => String(getSelection()))).toBe('');
  });
});

test('Plan: each plan explains itself in one line, also while prices load', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  const mock = await mockBackend(page);
  mock.on('prices', async () => { await held; return { json: STANDARD_PRICES }; });
  await seedFlow(page, { resumeToken: TOKEN, answers: ANSWERS, summary: { cards: CARDS, fallback: false } });
  await page.goto('/#plan');
  await expect(page.getByText("Getting today's prices…")).toBeVisible();
  await expect(page.getByText('Up to 14 rounds of changes over 2 weeks.')).toBeVisible(); // the default plan
  release();
  await expect(page.getByTestId('plan-total')).toHaveText('$149');
  const dial = page.getByRole('slider', { name: 'Plan' });
  await dial.focus();
  await page.keyboard.press('Home');
  await expect(page.getByText('3 rounds of changes within 72 hours.')).toBeVisible();
  await expect(page.getByText('Up to 14 rounds of changes over 2 weeks.')).toHaveCount(0);
  await page.keyboard.press('End');
  await expect(page.getByText('Changes any day for 30 days, up to 3 rounds a day.')).toBeVisible();
  // the owner asked for the plan line in a slightly bolder weight
  expect(Number(await page.getByText('Changes any day for 30 days, up to 3 rounds a day.').evaluate((e) => getComputedStyle(e).fontWeight))).toBeGreaterThanOrEqual(600);
  await expect(page.getByText('A round is one list of fixes and tweaks you send from your app. Changes refine the app in your brief, not a new idea.')).toHaveCount(1);
});

test('Plan: prices changed since the client looked (409 price_changed): new amounts shown, Continue needed again', async ({ page }) => {
  const mock = await atPlan(page);
  let changed = false;
  mock.on('checkout', (b) => {
    const q = b.quote as { tier: string; totalCents: number };
    if (!changed) { changed = true; return { status: 409, json: { error: 'price_changed' } }; }
    return q.tier === 'standard' && q.totalCents === 14900 ? { json: { url: STRIPE_URL } } : { status: 409, json: { error: 'price_changed' } };
  });
  await page.getByLabel('First name').fill('Ann');
  await page.getByLabel('Email').fill('ann@example.com');
  mock.on('prices', () => ({ json: STANDARD_PRICES })); // the 20th order went through meanwhile
  await page.getByRole('button', { name: /Continue to secure payment/ }).click();
  await expect(page.getByRole('alert')).toHaveText('Prices just changed — please check the new amounts.');
  await expect(page.getByTestId('plan-total')).toHaveText('$149');
  await expect(page.getByText('Held, not charged: $130')).toBeVisible();
  await expect(page.getByText('Founding price')).toHaveCount(0);
  await expect(page).toHaveURL(/#plan$/);
  expect(mock.named('checkout')).toHaveLength(1);
  await page.getByRole('button', { name: /Continue to secure payment/ }).click();
  await expect(page).toHaveURL(STRIPE_URL);
  expect(mock.named('checkout')[1]!.body.quote).toEqual({ tier: 'standard', feeCents: 1900, totalCents: 14900 });
});

test('Plan: a draft about to expire (410 draft_expiring) says so on Continue', async ({ page }) => {
  const mock = await atPlan(page);
  mock.on('checkout', () => ({ status: 410, json: { error: 'draft_expiring' } }));
  await page.getByLabel('First name').fill('Ann');
  await page.getByLabel('Email').fill('ann@example.com');
  await page.getByRole('button', { name: /Continue to secure payment/ }).click();
  await expect(page.getByRole('alert')).toContainText('expire in a few minutes');
  await expect(page).toHaveURL(/#plan$/);
});

test('Paid: thanks by name, polls for the order link, then Open my order page; the draft leaves this phone', async ({ page }) => {
  const mock = await mockBackend(page);
  let polls = 0;
  mock.on('order-link', (b) => b.sessionId === SESSION && ++polls >= 3
    ? { json: { orderToken: ORDER_TOKEN } } : { status: 404, json: { error: 'not_yet' } });
  await seedFlow(page, { resumeToken: TOKEN, answers: ANSWERS, email: 'ann@example.com', firstName: 'Ann', plan: 'two_weeks' });
  await page.goto(`/#paid-${SESSION}`);
  await expect(h1(page)).toHaveText('Thank you, Ann.');
  await expect(page.getByText('Your order link is in your inbox.')).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Getting your order page' })).toBeVisible();
  await expect(page.getByRole('img', { name: /Order progress: Submitted/ })).toBeVisible();
  // not confirmed yet: the draft is still on this phone
  expect(await page.evaluate(() => localStorage.getItem('nw-flow') ?? '')).toContain('ann@example.com');
  const open = page.getByRole('button', { name: 'Open my order page' });
  await expect(open).toBeVisible({ timeout: 10_000 });
  expect(polls).toBe(3);
  const stored = await page.evaluate(() => localStorage.getItem('nw-flow') ?? '');
  for (const gone of ['ann@example.com', 'Ann', TOKEN, 'plant tracker']) expect(stored).not.toContain(gone);
  // the session id leaves the address bar; this tab still knows it, so a reload works
  await expect(page).toHaveURL(/#paid$/);
  await page.reload();
  await expect(h1(page)).toHaveText('Thank you, Ann.');
  await expect(open).toBeVisible();
  await open.click();
  await expect(page).toHaveURL(new RegExp(`#order-${ORDER_TOKEN}$`));
});

test('Paid: after 60 s without the order, "Check your inbox" and Check again', async ({ page }) => {
  await page.clock.install();
  const mock = await mockBackend(page);
  mock.on('order-link', () => ({ status: 404, json: { error: 'not_yet' } }));
  await seedFlow(page, { firstName: 'Ann' });
  await page.goto(`/#paid-${SESSION}`);
  await expect(h1(page)).toHaveText('Thank you, Ann.');
  await expect.poll(() => mock.named('order-link').length).toBe(1);
  await page.clock.runFor(2_000); // asks again every 2 s
  await expect.poll(() => mock.named('order-link').length).toBe(2);
  await expect(page.getByText('Check your inbox — it can take a minute')).toHaveCount(0);
  await page.clock.runFor(59_000);
  await expect(page.getByText('Check your inbox — it can take a minute')).toBeVisible();
  const n = mock.named('order-link').length;
  await page.clock.runFor(10_000);
  expect(mock.named('order-link').length).toBe(n); // stopped
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect.poll(() => mock.named('order-link').length).toBeGreaterThan(n);
  await expect(page.getByRole('status').filter({ hasText: 'Getting your order page' })).toBeVisible();
});

test('Paid: plain #paid (no session id) thanks and points at the inbox, and never wipes a draft', async ({ page }) => {
  const mock = await mockBackend(page);
  await seedFlow(page, { resumeToken: TOKEN, answers: ANSWERS, email: 'ann@example.com' });
  await page.goto('/#paid');
  await expect(h1(page)).toHaveText('Thank you.');
  await expect(page.getByText('Check your inbox — it can take a minute')).toBeVisible();
  expect(mock.named('order-link')).toHaveLength(0);
  expect(await page.evaluate(() => localStorage.getItem('nw-flow') ?? '')).toContain('ann@example.com');
});

test('Paid: a made-up session id (never 200 or 410) does not wipe the draft; 410 does', async ({ page }) => {
  await page.clock.install();
  const mock = await mockBackend(page);
  let reply: { status: number; json: unknown } = { status: 404, json: { error: 'not_yet' } };
  mock.on('order-link', () => reply);
  await seedFlow(page, { resumeToken: TOKEN, answers: ANSWERS, email: 'ann@example.com' });
  await page.goto(`/#paid-${SESSION}`);
  await expect.poll(() => mock.named('order-link').length).toBe(1);
  await page.clock.runFor(61_000);
  await expect(page.getByText('Check your inbox — it can take a minute')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('nw-flow') ?? '')).toContain('ann@example.com');
  reply = { status: 410, json: { error: 'expired' } };
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('nw-flow') ?? '')).not.toContain('ann@example.com');
});

test('Paid: a slow webhook leaves the payment marked on this phone; Plan then blocks a second payment until the client chooses', async ({ page }) => {
  await page.clock.install();
  const mock = await mockBackend(page);
  await page.route('https://checkout.stripe.test/**', (r) => r.fulfill({ contentType: 'text/html', body: '<h1>Stripe Checkout</h1>' }));
  mock.on('order-link', () => ({ status: 404, json: { error: 'not_yet' } }));
  mock.on('checkout', () => ({ json: { url: STRIPE_URL } }));
  await seedFlow(page, { resumeToken: TOKEN, answers: ANSWERS, summary: { cards: CARDS, fallback: false }, email: 'ann@example.com', firstName: 'Ann' });
  await page.goto(`/#paid-${SESSION}`);
  await page.clock.runFor(61_000);
  await expect(page.getByText('Check your inbox — it can take a minute')).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('nw-flow')!).state.paidSession)).toBe(SESSION);

  // back to the plan (e.g. Back from Stripe): no second checkout without a choice
  await page.evaluate(() => { location.hash = '#plan'; });
  await expect(h1(page)).toHaveText('Pick your plan');
  await expect(page.getByText("You've already paid for a brief from this phone.")).toBeVisible();
  const cont = page.getByRole('button', { name: /Continue to secure payment/ });
  await expect(cont).toBeDisabled();
  await page.getByRole('button', { name: 'Check my order' }).click();
  await expect(page).toHaveURL(new RegExp(`#paid-${SESSION}$`));
  await expect.poll(() => mock.named('order-link').length).toBeGreaterThan(1);

  await page.evaluate(() => { location.hash = '#plan'; });
  await page.getByRole('button', { name: 'Pay for another brief' }).click();
  await expect(page.getByText("You've already paid for a brief from this phone.")).toHaveCount(0);
  await expect(cont).toBeEnabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('nw-flow')!).state.paidSession)).toBeNull();
  expect(mock.named('checkout')).toHaveLength(0);
});

test('Paid: the confirmed order clears the paid mark with the rest of the draft', async ({ page }) => {
  const mock = await mockBackend(page);
  mock.on('order-link', () => ({ json: { orderToken: ORDER_TOKEN } }));
  await seedFlow(page, { resumeToken: TOKEN, answers: ANSWERS, firstName: 'Ann' });
  await page.goto(`/#paid-${SESSION}`);
  await expect(page.getByRole('button', { name: 'Open my order page' })).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('nw-flow')!).state.paidSession)).toBeNull();
});

test('Summary, Plan and Paid fit 360×640 and 640×360 with no sideways scroll', async ({ page }) => {
  const mock = await mockBackend(page);
  mock.on('summarize', () => ({ json: { cards: CARDS, roundsLeft: 10, fallback: false } }));
  mock.on('order-link', () => ({ json: { orderToken: ORDER_TOKEN } }));
  await seedFlow(page, { resumeToken: TOKEN, answers: ANSWERS, firstName: 'Ann' });
  for (const size of [{ width: 360, height: 640 }, { width: 640, height: 360 }]) {
    await page.setViewportSize(size);
    for (const hash of ['#summary', '#plan', `#paid-${SESSION}`]) {
      await page.goto(`/${hash}`);
      await expect(h1(page)).toBeVisible();
      if (hash === '#plan') await expect(page.getByTestId('plan-total')).toBeVisible();
      // body clips sideways overflow, so measure what is drawn: nothing may reach past the screen's edges
      const over = await page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('main *')].map((e) => {
        const r = e.getBoundingClientRect();
        return Math.max(r.right - innerWidth, -r.left);
      })));
      expect(over, `${hash} at ${size.width}×${size.height}`).toBeLessThanOrEqual(0);
    }
  }
});

test('Summary: with no photos or links, a gentle note says they help; with one, no note', async ({ page }) => {
  await atSummary(page, updating());
  await expect(page.getByText("Here's your app")).toBeVisible();
  const note = page.getByRole('note');
  await expect(note).toContainText('No photos or links yet');
  await expect(note).toContainText('fewer rounds of changes');
  await expect(note).toContainText("leave the design to us");
  await note.getByRole('button', { name: 'Add some' }).click();
  await expect(page).toHaveURL(/#refs$/);
});

test('Summary: no note when the client added a link', async ({ page }) => {
  const mock = await mockBackend(page);
  mock.on('summarize', updating());
  await seedFlow(page, { resumeToken: TOKEN, answers: { ...ANSWERS, ref_links: [{ url: 'https://x.co/', note: '' }] } });
  await page.goto('/#summary');
  await expect(page.getByText(CARDS[0]!.text)).toBeVisible();
  await expect(page.getByRole('note')).toHaveCount(0);
});

test('Summary: Tick all ticks every card, and leaves a card with an unapplied note alone', async ({ page }) => {
  await atSummary(page, updating());
  await page.getByRole('button', { name: 'Flag What it remembers' }).click();
  await page.getByLabel('Note for What it remembers').fill('Also photos.');
  await page.getByRole('button', { name: 'Tick all' }).click();
  await expect(page.getByRole('button', { name: "Mark What it's for as right" })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Mark Who uses it as right' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Mark What it remembers as right' })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: 'Flag What it remembers' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('1 card still has a note — update it or drop it.')).toBeVisible();
  await page.getByLabel('Note for What it remembers').fill('');
  await page.getByRole('button', { name: 'Tick all' }).click();
  await expect(page.getByRole('button', { name: 'Mark What it remembers as right' })).toHaveAttribute('aria-pressed', 'true');
  // changed their mind: one tap unticks every card again
  await page.getByRole('button', { name: 'Untick all' }).click();
  for (const c of CARDS) await expect(page.getByRole('button', { name: `Mark ${c.title} as right` })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: 'Tick all' })).toBeEnabled();
});
