import { expect, test, type Page } from '@playwright/test';
import { mockAuth, mockFunctions } from './mock.ts';

const ORDER_A = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const ORDER_B = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
const inH = (h: number) => new Date(Date.now() + h * 3_600_000 - 60_000).toISOString();

const floorView = () => ({
  briefsOwed: 3,
  nextDue: { orderId: ORDER_A, number: 12, firstName: 'Maria', dueAt: inH(19) },
  line: { submitted: 3, brief: 2, approved: 1, building: 0, testing: 2, delivered: 0, complete: 0, declined: 4 },
  needsYou: [
    { id: 7, kind: 'refund_needed', orderId: ORDER_B, number: 9, title: 'Refund needed · #9 · starter', createdAt: new Date().toISOString(), priority: 2 },
    { id: 8, kind: 'new_order', orderId: ORDER_A, number: 12, title: 'New order #12 · two_weeks', createdAt: new Date().toISOString(), priority: 0 },
  ],
  keys: [{ key: 'stripe', label: 'Stripe restricted key', expires: '2026-12-10', doc: '', daysLeft: 2 }],
});

const ORDERS = [
  { id: ORDER_A, number: 12, firstName: 'Maria', plan: 'two_weeks', stage: 'submitted', paymentState: 'held', nextDeadline: { kind: 'brief_due', at: inH(19) } },
  { id: ORDER_B, number: 9, firstName: 'Devon', plan: 'starter', stage: 'brief', paymentState: 'held', nextDeadline: { kind: 'hold_ends', at: inH(30) } },
];

async function signIn(page: Page, hash = '') {
  await page.goto(`/floor/${hash}`);
  await page.getByRole('button', { name: 'Sign in with your fingerprint' }).click();
}

test('the Floor shows briefs owed, the line and what needs the owner; Done dismisses', async ({ page }) => {
  await mockAuth(page);
  let dismissed = false;
  const fns = await mockFunctions(page, {
    'owner-floor': () => ({ json: dismissed ? { ...floorView(), needsYou: floorView().needsYou.slice(1) } : floorView() }),
    'owner-order': (b) => ((b as { list?: boolean }).list
      ? { json: { orders: [ORDERS[0], { ...ORDERS[0], id: 'x', nextDeadline: { kind: 'brief_due', at: inH(5) } }] } }
      : { status: 404, json: { error: 'not_found' } }),
    'owner-alerts': () => { dismissed = true; return { json: { dismissed: true } }; },
  });
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'The floor' })).toBeVisible();
  await expect(page.getByTestId('briefs-owed')).toHaveText('3');
  await expect(page.getByRole('img', { name: '3 briefs owed, 1 due within 12 hours' })).toBeVisible();
  await expect(page.getByText('Next due: Maria · #12 in 19 h')).toBeVisible();
  const line = page.locator('.fl-line');
  // every stage with orders (and New, Brief, Approved always) is a link to its filtered list
  const stageLinks = line.getByRole('link');
  await expect(stageLinks).toHaveCount(5);
  for (const [stage, word, n] of [['submitted', 'New', 3], ['brief', 'Brief', 2], ['approved', 'Approved', 1], ['testing', 'Testing', 2], ['declined', 'Declined', 4]] as const) {
    const link = line.locator(`a[href="#orders-${stage}"]`);
    await expect(link).toHaveAttribute('href', `#orders-${stage}`);
    await expect(link).toContainText(word);
    await expect(link).toContainText(String(n));
  }
  await expect(line.locator('a[href="#orders-building"]')).toHaveCount(0);

  const needs = page.getByRole('list', { name: 'Needs you' });
  await expect(needs.getByRole('listitem')).toHaveCount(3);
  // the emergency first, as the server orders them; Done on the refund and the key date, not on the new order
  await expect(needs.getByRole('listitem').nth(0)).toContainText('Refund needed · #9');
  await expect(needs.getByRole('button', { name: /^Done/ })).toHaveCount(2);
  await expect(needs.getByRole('button', { name: /^Done: New order/ })).toHaveCount(0);
  await expect(needs.getByRole('listitem').nth(2)).toContainText('Stripe restricted key');
  await expect(needs.getByRole('listitem').nth(2)).toContainText('Key expires in 2 days');

  // a row opens its order
  await needs.getByRole('link', { name: /New order #12/ }).click();
  await expect(page).toHaveURL(new RegExp(`#order-${ORDER_A}$`));
  await expect(page.getByText('No such order.')).toBeVisible();
  await page.goBack();

  await needs.getByRole('button', { name: 'Done: Refund needed · #9 · Starter' }).click();
  await expect.poll(() => fns.find((c) => c.path === 'owner-alerts')?.body).toEqual({ dismiss: 7 });
  await expect(needs.getByText('Refund needed · #9')).toHaveCount(0);
  await expect(needs.getByRole('listitem')).toHaveCount(2);
});

test('the gear opens Settings, and the bottom bar has Floor, Orders and Plan', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, {
    'owner-floor': () => ({ json: floorView() }),
    'owner-settings': () => ({ json: { smsEnabled: false, keyDates: [], alertSounds: {}, briefHours: 72 } }),
  });
  await signIn(page);
  const bar = page.getByRole('navigation', { name: 'Screens' });
  await expect(bar.getByRole('link')).toHaveText(['Floor', 'Orders', 'Plan']);
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  await bar.getByRole('link', { name: 'Orders' }).click();
  await expect(page.getByRole('heading', { name: 'Orders' })).toBeVisible();
});

test('the Orders list filters by stage with the fold-out filter', async ({ page }) => {
  await mockAuth(page);
  const fns = await mockFunctions(page, {
    'owner-order': () => ({ json: { orders: ORDERS } }),
  });
  await signIn(page, '#orders');
  const list = page.getByRole('list', { name: 'Orders' });
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list.getByRole('listitem').nth(0)).toContainText('#12 · Maria');
  await expect(list.getByRole('listitem').nth(0)).toContainText('2 weeks');
  await expect(list.getByRole('listitem').nth(0).locator('.fl-stage')).toHaveText('New');
  await expect(list.getByRole('listitem').nth(0)).toContainText('held');
  await expect(list.getByRole('listitem').nth(0)).toContainText('Brief due in 19 h');
  await expect(list.getByRole('listitem').nth(1)).toContainText('Hold ends');
  // the list is fetched once, for every stage; the filter works on the client
  expect(fns.filter((c) => c.path === 'owner-order').at(-1)?.body).toEqual({ list: true });

  const toggle = page.locator('.fl-filter__toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toContainText('All');
  const pick = (word: string) => page.locator('.fl-choice', { hasText: new RegExp(`^${word}`) });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.fl-choice')).toHaveCount(10); // All and the nine stages (Full build, Plan 4a)
  await expect(pick('Brief')).toContainText('1');
  await expect(pick('All')).toContainText('2');
  await pick('Brief').click();
  await expect(page).toHaveURL(/#orders-brief$/);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toContainText('Brief');
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(list).toContainText('#9 · Devon');
  expect(fns.filter((c) => c.path === 'owner-order')).toHaveLength(1);

  await toggle.click();
  await expect(pick('Brief')).toHaveAttribute('aria-pressed', 'true');
  await pick('Declined').click();
  await expect(page.getByText('No orders here.')).toBeVisible();
  await toggle.click();
  await pick('All').click();
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await list.getByRole('link', { name: /#9 · Devon/ }).click();
  await expect(page).toHaveURL(new RegExp(`#order-${ORDER_B}$`));
});

test('an On the line link arrives on that stage, folded', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, { 'owner-order': () => ({ json: { orders: ORDERS } }) });
  await signIn(page, '#orders-brief');
  const list = page.getByRole('list', { name: 'Orders' });
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(page.locator('.fl-filter__toggle')).toContainText('Brief');
  await expect(page.locator('.fl-filter__toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.fl-choice:visible')).toHaveCount(0);
});

test('Settings: a Test key raises a test alert of that kind, and a sound saves the whole map', async ({ page }) => {
  await mockAuth(page);
  let settings = { smsEnabled: false, keyDates: [] as unknown[], alertSounds: { stuck: 'bugle' } as Record<string, string>, briefHours: 72 };
  const fns = await mockFunctions(page, {
    'owner-settings': (b) => {
      if (b) settings = { ...settings, ...(b as object) };
      return { json: settings };
    },
    'owner-alerts': () => ({ json: { outcome: 'sent' } }),
  });
  await signIn(page, '#settings');
  await expect(page.getByRole('combobox', { name: 'Order stuck' })).toHaveValue('bugle');
  await expect(page.getByRole('combobox', { name: 'New order' })).toHaveValue('cashregister'); // the default
  await page.getByRole('button', { name: 'Test New order' }).click();
  await expect.poll(() => fns.find((c) => c.path === 'owner-alerts')?.body).toEqual({ test: 'new_order' });
  await expect(page.getByText('Test sent: New order.')).toBeVisible();

  await page.getByRole('combobox', { name: 'Approved' }).selectOption('bike');
  await expect.poll(() => fns.filter((c) => c.path === 'owner-settings').at(-1)?.body).toEqual({ alertSounds: { stuck: 'bugle', approved: 'bike' } });
});

test('Settings: key dates add, edit and remove; brief hours; brief wait; texts switch', async ({ page }) => {
  await mockAuth(page);
  let settings = { smsEnabled: false, keyDates: [{ key: 'k1', label: 'Stripe key', expires: '2027-03-01', doc: 'https://docs.example/renew' }], alertSounds: {}, briefHours: 72 };
  const fns = await mockFunctions(page, {
    'owner-settings': (b) => {
      if ((b as { smsEnabled?: boolean } | null)?.smsEnabled === true) return { status: 409, json: { error: 'sms_not_configured' } };
      if (b) settings = { ...settings, ...(b as object) };
      return { json: settings };
    },
  });
  const posts = () => fns.filter((c) => c.path === 'owner-settings' && c.body).map((c) => c.body);
  await signIn(page, '#settings');
  await expect(page.getByText('Stripe key')).toBeVisible();
  await expect(page.getByRole('link', { name: 'docs.example/renew' })).toBeVisible();

  await page.getByRole('button', { name: 'Add a key date' }).click();
  await page.getByRole('textbox', { name: 'Name' }).fill('Resend key');
  await page.getByLabel('Expires on').fill('2027-01-15');
  await page.getByRole('button', { name: 'Save', exact: true }).first().click();
  await expect(page.getByText('Resend key')).toBeVisible();
  const added = posts().at(-1) as { keyDates: { label: string; expires: string; key: string }[] };
  expect(added.keyDates.map((k) => [k.label, k.expires])).toEqual([['Stripe key', '2027-03-01'], ['Resend key', '2027-01-15']]);
  expect(added.keyDates[1]!.key).toMatch(/^key-/);

  await page.getByRole('button', { name: 'Edit Stripe key' }).click();
  await page.getByRole('textbox', { name: 'Name' }).fill('Stripe live key');
  await page.getByRole('group', { name: 'Edit key date' }).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Stripe live key')).toBeVisible();
  await page.getByRole('button', { name: 'Remove Resend key' }).click();
  await expect(page.getByText('Resend key')).toHaveCount(0);
  expect((posts().at(-1) as { keyDates: { label: string }[] }).keyDates.map((k) => k.label)).toEqual(['Stripe live key']);

  const hours = page.getByRole('spinbutton', { name: 'Brief promise (hours)' });
  await hours.fill('48');
  await hours.locator('xpath=..').getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => posts().at(-1)).toEqual({ briefHours: 48 });

  const wait = page.getByRole('spinbutton', { name: 'Brief wait (hours)' });
  await expect(wait).toHaveValue('3');
  await wait.fill('24');
  await expect(page.getByText('A whole number from 1 to 23.')).toBeVisible();
  await wait.fill('5');
  await wait.locator('xpath=..').getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => posts().at(-1)).toEqual({ briefAutoHours: 5 });

  await page.getByRole('switch', { name: 'Texts to clients' }).click();
  await expect(page.getByRole('alert')).toContainText("Twilio isn't set up yet");
  await expect(page.getByRole('switch', { name: 'Texts to clients' })).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByText('Switch on once Twilio has approved your number.')).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in with your fingerprint' })).toBeVisible();
});

test('Done on a key-date row takes the renewed date: only that key changes, and the row goes', async ({ page }) => {
  await mockAuth(page);
  const day = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
  let keyDates = [
    { key: 'stripe', label: 'Stripe restricted key', expires: day(2), doc: 'https://docs.example/stripe' },
    { key: 'resend', label: 'Resend key', expires: day(90), doc: '' },
  ];
  const daysLeft = (e: string) => Math.round((Date.parse(e) - Date.parse(day(0))) / 86_400_000);
  const fns = await mockFunctions(page, {
    'owner-floor': () => ({ json: {
      ...floorView(), needsYou: [],
      keys: keyDates.map((k) => ({ ...k, daysLeft: daysLeft(k.expires) })).filter((k) => k.daysLeft <= 5),
    } }),
    'owner-settings': (b) => {
      if (b) keyDates = (b as { keyDates: typeof keyDates }).keyDates;
      return { json: { smsEnabled: false, keyDates, alertSounds: {}, briefHours: 72 } };
    },
  });
  await signIn(page);
  const needs = page.getByRole('list', { name: 'Needs you' });
  const row = needs.getByRole('listitem').filter({ hasText: 'Stripe restricted key' });
  await expect(row).toContainText('Key expires in 2 days');

  // Cancel leaves it as it was
  await row.getByRole('button', { name: 'Done: Stripe restricted key' }).click();
  const date = row.getByLabel('New expiry date');
  const next = `${Number(day(2).slice(0, 4)) + 1}${day(2).slice(4)}`;
  await expect(date).toHaveValue(next); // the old date plus a year
  await row.getByRole('button', { name: 'Cancel' }).click();
  await expect(date).toHaveCount(0);
  await expect(row).toContainText('Key expires in 2 days');
  expect(fns.filter((c) => c.path === 'owner-settings' && c.body)).toHaveLength(0);

  await row.getByRole('button', { name: 'Done: Stripe restricted key' }).click();
  await row.getByLabel('New expiry date').fill(day(200));
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(needs.getByText('Stripe restricted key')).toHaveCount(0);
  const posted = fns.filter((c) => c.path === 'owner-settings' && c.body);
  expect(posted.map((c) => c.body)).toEqual([{ keyDates: [
    { key: 'stripe', label: 'Stripe restricted key', expires: day(200), doc: 'https://docs.example/stripe' },
    { key: 'resend', label: 'Resend key', expires: day(90), doc: '' },
  ] }]);
});

test('a key date that fails to save says so on its row', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, {
    'owner-floor': () => ({ json: floorView() }),
    'owner-settings': (b) => (b ? { status: 500, json: { error: 'server_error' } }
      : { json: { smsEnabled: false, keyDates: [{ key: 'stripe', label: 'Stripe restricted key', expires: '2026-12-10', doc: '' }], alertSounds: {}, briefHours: 72 } }),
  });
  await signIn(page);
  const row = page.getByRole('list', { name: 'Needs you' }).getByRole('listitem').filter({ hasText: 'Stripe restricted key' });
  await row.getByRole('button', { name: 'Done: Stripe restricted key' }).click();
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(row.getByRole('alert')).toHaveText("Couldn't reach the server. Try again in a moment.");
  await expect(row.getByLabel('New expiry date')).toHaveValue('2027-12-10');
});

test('Idle: 5 minutes without a touch asks "Still there?"; I\'m here keeps the session; 30 more seconds signs out', async ({ page }) => {
  await page.clock.install();
  await mockAuth(page);
  await mockFunctions(page, { 'owner-settings': () => ({ json: { smsEnabled: false, keyDates: [], alertSounds: {}, briefHours: 72, idleMinutes: 5 } }) });
  await signIn(page, '#settings');
  await expect(page.getByRole('combobox', { name: 'Sign out when idle' })).toHaveValue('5');

  await page.clock.fastForward(5 * 60_000 + 1000);
  const sheet = page.getByRole('dialog', { name: 'Still there?' });
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText("You'll be signed out in 30 seconds.");
  await sheet.getByRole('button', { name: "I'm here" }).click();
  await expect(sheet).toHaveCount(0);
  await page.clock.fastForward(4 * 60_000);
  await expect(sheet).toHaveCount(0);

  await page.clock.fastForward(60_000 + 1000);
  await expect(sheet).toBeVisible();
  await page.clock.fastForward(31_000);
  await expect(page.getByRole('button', { name: 'Sign in with your fingerprint' })).toBeVisible();
  await expect(page.getByText('Signed out after 5 minutes without activity.')).toBeVisible();
});

test('Settings: the idle choice saves', async ({ page }) => {
  await mockAuth(page);
  let settings = { smsEnabled: false, keyDates: [] as unknown[], alertSounds: {}, briefHours: 72, idleMinutes: 5 };
  const fns = await mockFunctions(page, { 'owner-settings': (b) => { if (b) settings = { ...settings, ...(b as object) }; return { json: settings }; } });
  await signIn(page, '#settings');
  await page.getByRole('combobox', { name: 'Sign out when idle' }).selectOption('15');
  await expect.poll(() => fns.filter((c) => c.path === 'owner-settings' && c.body).at(-1)?.body).toEqual({ idleMinutes: 15 });
});

test('Idle: tapping "I\'m here" or the backdrop dismisses "Still there?" without touching what is underneath', async ({ page }) => {
  await page.clock.install();
  await mockAuth(page);
  await mockFunctions(page, {
    'owner-floor': () => ({ json: floorView() }),
    'owner-settings': () => ({ json: { smsEnabled: false, keyDates: [], alertSounds: {}, briefHours: 72, idleMinutes: 5 } }),
  });
  await signIn(page);
  const sheet = page.getByRole('dialog', { name: 'Still there?' });
  // "All orders" sits at the backdrop's top-left area, under the sheet's dimmed backdrop.
  const link = page.getByRole('link', { name: 'All orders' });
  await expect(link).toBeVisible();
  const box = (await link.boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

  await page.clock.fastForward(5 * 60_000 + 1000);
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: "I'm here" }).click();
  await expect(sheet).toHaveCount(0);
  expect(new URL(page.url()).hash).not.toBe('#orders');

  await page.clock.fastForward(5 * 60_000 + 1000);
  await expect(sheet).toBeVisible();
  await page.mouse.move(at.x, at.y); // the backdrop is over the link
  await page.mouse.down();
  await expect(sheet).toBeVisible(); // the press alone must not unmount it, or the tap's click lands on the link
  await page.mouse.up();
  await expect(sheet).toHaveCount(0);
  expect(new URL(page.url()).hash).not.toBe('#orders');
  await expect(page.getByRole('heading', { name: 'Needs you' })).toBeVisible();
});

// Plan 3a-3 Task 10: the draft and preview-refund rows; Briefs owed and On the line stay as they are.
test('Needs you: Draft brief ready, Draft failed and Refund the $20, with their lights; the refund row has Done', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await mockAuth(page);
  const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  const fns = await mockFunctions(page, {
    'owner-floor': () => ({ json: { ...floorView(), keys: [], needsYou: [
      { id: 21, kind: 'draft_ready', orderId: ORDER_A, number: 1009, title: 'Draft brief ready: #1009 · Fits', createdAt: ago(5), priority: 0 },
      { id: 22, kind: 'draft_ready', orderId: ORDER_B, number: 1010, title: 'Draft brief ready: #1010 · Trimmed', createdAt: ago(20), priority: 0 },
      { id: 23, kind: 'draft_failed', orderId: ORDER_A, number: 1011, title: 'Draft failed: write it in the Claude app: #1011', createdAt: ago(90), priority: 0 },
      { id: 24, kind: 'preview_refund', orderId: ORDER_B, number: 1007, title: 'Refund the $20 in Stripe: #1007', createdAt: ago(200), priority: 0 },
    ] } }),
    'owner-order': () => ({ json: { orders: ORDERS } }),
    'owner-alerts': () => ({ json: { dismissed: true } }),
  });
  await signIn(page);
  await expect(page.getByTestId('briefs-owed')).toHaveText('3');
  await expect(page.locator('.fl-line').getByRole('link')).toHaveCount(5);
  const rows = page.getByRole('list', { name: 'Needs you' }).getByRole('listitem');
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0).locator('b')).toHaveText('Draft brief ready');
  await expect(rows.nth(0)).toContainText('#1009 · Fits');
  await expect(rows.nth(0).locator('.nw-led')).toHaveClass(/nw-led--on/);
  await expect(rows.nth(1).locator('.nw-led')).toHaveClass(/nw-led--amber/);
  await expect(rows.nth(2).locator('b')).toHaveText('Draft failed: write it in the Claude app');
  await expect(rows.nth(2).locator('.nw-led')).toHaveClass(/fl-led--red/);
  await expect(rows.nth(3).locator('b')).toHaveText('Refund the $20 in Stripe');
  await expect(rows.nth(3)).toContainText('#1007 · brief went without the preview');
  await expect(rows.nth(3).locator('.nw-led')).toHaveClass(/fl-led--purple/);
  for (const i of [0, 1, 2]) await expect(rows.nth(i).getByRole('button')).toHaveCount(0);
  const done = rows.nth(3).getByRole('button', { name: /^Done/ });
  expect((await done.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  if (process.env.TASK10_SHOTS) {
    await page.evaluate(() => document.querySelector('.fl-head')!.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: `${process.env.TASK10_SHOTS}/task-10-home-360.png` });
  }
  await done.click();
  await expect.poll(() => fns.find((c) => c.path === 'owner-alerts')?.body).toEqual({ dismiss: 24 });
});
