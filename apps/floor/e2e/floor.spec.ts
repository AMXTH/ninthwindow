import { expect, test, type Page } from '@playwright/test';
import { mockAuth, mockFunctions } from './mock.ts';

const ORDER_A = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const ORDER_B = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
const inH = (h: number) => new Date(Date.now() + h * 3_600_000 - 60_000).toISOString();

const floorView = () => ({
  briefsOwed: 3,
  nextDue: { orderId: ORDER_A, number: 12, firstName: 'Maria', dueAt: inH(19) },
  line: { submitted: 3, brief: 2, approved: 1, declined: 4 },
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
  await expect(line.getByText('New')).toBeVisible();
  await expect(line).toContainText('New3');
  await expect(line).toContainText('Brief2');
  await expect(line).toContainText('Approved1');
  await expect(line.getByText('Declined 4')).toBeVisible();

  const needs = page.getByRole('list', { name: 'Needs you' });
  await expect(needs.getByRole('listitem')).toHaveCount(3);
  // the emergency first, as the server orders them; Done only on the refund, not on the new order or the key date
  await expect(needs.getByRole('listitem').nth(0)).toContainText('Refund needed · #9');
  await expect(needs.getByRole('button', { name: /^Done/ })).toHaveCount(1);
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

test('the gear opens Settings, and the bottom bar has Floor and Orders only', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, {
    'owner-floor': () => ({ json: floorView() }),
    'owner-settings': () => ({ json: { smsEnabled: false, keyDates: [], alertSounds: {}, briefHours: 72 } }),
  });
  await signIn(page);
  const bar = page.getByRole('navigation', { name: 'Screens' });
  await expect(bar.getByRole('link')).toHaveText(['Floor', 'Orders']);
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  await bar.getByRole('link', { name: 'Orders' }).click();
  await expect(page.getByRole('heading', { name: 'Orders' })).toBeVisible();
});

test('the Orders list filters by stage', async ({ page }) => {
  await mockAuth(page);
  const fns = await mockFunctions(page, {
    'owner-order': (b) => {
      const stage = (b as { stage?: string }).stage;
      return { json: { orders: stage ? ORDERS.filter((o) => o.stage === stage) : ORDERS } };
    },
  });
  await signIn(page, '#orders');
  const list = page.getByRole('list', { name: 'Orders' });
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list.getByRole('listitem').nth(0)).toContainText('#12 · Maria');
  await expect(list.getByRole('listitem').nth(0)).toContainText('2 weeks · New · held');
  await expect(list.getByRole('listitem').nth(0)).toContainText('Brief due in 19 h');
  await expect(list.getByRole('listitem').nth(1)).toContainText('Hold ends');
  expect(fns.filter((c) => c.path === 'owner-order').at(-1)?.body).toEqual({ list: true });

  await page.getByRole('button', { name: 'Brief', exact: true }).click();
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(list).toContainText('#9 · Devon');
  expect(fns.filter((c) => c.path === 'owner-order').at(-1)?.body).toEqual({ list: true, stage: 'brief' });
  await expect(page.getByRole('button', { name: 'Brief', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('button', { name: 'Declined' }).click();
  await expect(page.getByText('No orders here.')).toBeVisible();
  await page.getByRole('button', { name: 'All' }).click();
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await list.getByRole('link', { name: /#9 · Devon/ }).click();
  await expect(page).toHaveURL(new RegExp(`#order-${ORDER_B}$`));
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

test('Settings: key dates add, edit and remove; brief hours; texts switch', async ({ page }) => {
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

  await page.getByRole('switch', { name: 'Texts to clients' }).click();
  await expect(page.getByRole('alert')).toContainText("Twilio isn't set up yet");
  await expect(page.getByRole('switch', { name: 'Texts to clients' })).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByText('Switch on once Twilio has approved your number.')).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in with your fingerprint' })).toBeVisible();
});
