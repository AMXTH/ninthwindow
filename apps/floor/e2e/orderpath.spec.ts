import { expect, test, type Page } from '@playwright/test';
import { mockAuth, mockFunctions } from './mock.ts';

const ID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const ID2 = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
// The page's clock is fixed (1 pm ET), so no time-of-day or ET-midnight edge can make a test flaky.
const NOW = new Date('2030-12-10T18:00:00Z');
const inH = (h: number) => new Date(NOW.getTime() + h * 3_600_000 - 60_000).toISOString();
const agoH = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
test.beforeEach(async ({ page }) => { await page.clock.install({ time: NOW }); });

const note = (id: number, text: string, over: Record<string, unknown> = {}) => ({
  id, text, kind: 'change', tag: 'style', flagged: false, reason: null, ruling: null, rulingReason: null, photoUrl: null, ...over,
});
const view = (o: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  order: {
    id: ID, number: 12, firstName: 'Maria', plan: 'two_weeks', stage: 'delivered', paymentState: 'captured',
    feeCents: 1500, holdCents: 8400, holdExpiresAt: null, createdAt: agoH(200), dueAt: null, briefVersion: 1, briefChanges: 0,
    secondChanceUntil: null, hasFeeIntent: true, ...o,
  },
  summary: [], refLinks: [], photos: [], briefs: [], timeline: [], build: null, buildPlan: 'plan', previewUrl: 'https://preview.test/a',
  appSlug: 'nw-abcdefghij', buildDueAt: null, approvedAt: agoH(150), autoBuildHours: 6,
  rounds: [
    { id: 1, number: 1, status: 'delivered', sentAt: agoH(100), dueAt: agoH(76), deliveredAt: agoH(80), rawWords: null, notes: [note(1, 'Bigger buttons')] },
    {
      id: 2, number: 2, status: 'queued', sentAt: agoH(2), dueAt: inH(22), deliveredAt: null, rawWords: 'make the title blue and maybe add a shop page',
      notes: [note(2, 'Make the title blue'), note(3, 'Add a shop page', { tag: 'feature', flagged: true, reason: 'May be outside a revision' })],
    },
  ],
  roundsLeft: { left: 12, perDay: false, open: true, reason: null }, planEndsAt: null, pausedAt: agoH(2), closingAt: null,
  keysActive: 2, test: false, handover: null, ...extra,
});

async function open(page: Page, hash: string, heading: string | RegExp) {
  await page.goto(`/floor/${hash}`);
  await page.getByRole('button', { name: 'Sign in with your fingerprint' }).click();
  await expect(page.getByRole('heading', { name: heading })).toBeVisible();
}
const keyNames = (page: Page) => page.getByRole('button').allTextContents();
/** Opens a fold-out section by its title, if it is closed (plan 3a-3 §7). */
async function unfold(page: Page, title: string) {
  const row = page.getByRole('button', { name: new RegExp(`^${title}\\b`) });
  if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
}

test('a delivered order: rounds, the flagged line, Strike with a reason, Build, Close job, Disconnect; no Delete for a live order', async ({ page }) => {
  await mockAuth(page);
  let ruled = false;
  const fns = await mockFunctions(page, {
    'owner-order': () => ({ json: view({}, ruled ? { rounds: view().rounds.map((r) => (r.id === 2 ? { ...r, notes: [r.notes[0], { ...r.notes[1], ruling: 'struck', rulingReason: 'No shop' }] } : r)) } : {}) }),
    'owner-build': (b) => {
      if ((b as { action: string }).action === 'rule') ruled = true;
      return { json: {} };
    },
  });
  await open(page, `#order-${ID}`, '#12 · Maria');
  await expect(page.getByTestId('round-2')).toContainText('Round 2 · in the queue');
  await expect(page.getByTestId('round-1')).toContainText('Round 1 · delivered');
  await expect(page.getByTestId('round-2')).toContainText('Flagged: May be outside a revision');
  // the raw words are collapsed until asked for
  const words = page.getByText('What they said');
  await expect(page.getByText('make the title blue and maybe add a shop page')).toBeHidden();
  await words.click();
  await expect(page.getByText('make the title blue and maybe add a shop page')).toBeVisible();

  const keys = await keyNames(page);
  expect(keys).toEqual(expect.arrayContaining(['Strike', 'Let through', 'Build the changes', 'Close job', "Disconnect the client's app (2 paired)"]));
  for (const absent of ['Delete test order', 'Cancel and refund', 'Deliver', 'Deliver the changes', 'Send to client', 'Stop']) expect(keys).not.toContain(absent);

  await page.getByRole('button', { name: 'Strike', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Strike this line' })).toBeDisabled();
  await page.getByLabel('Why strike it? The client sees this.').fill('No shop');
  await page.getByRole('button', { name: 'Strike this line' }).click();
  await expect(page.getByTestId('ruling')).toHaveText('Struck: No shop');
  expect(fns.filter((c) => c.path === 'owner-build').map((c) => c.body)).toContainEqual({ orderId: ID, action: 'rule', noteId: 3, ruling: 'struck', reason: 'No shop' });

  await page.getByRole('button', { name: "Disconnect the client's app (2 paired)" }).click();
  await expect(page.getByRole('dialog')).toContainText('Disconnect 2 phones?');
  expect(fns.filter((c) => c.path === 'owner-build').map((c) => c.body)).not.toContainEqual({ orderId: ID, action: 'revoke_keys' });
  await page.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click();
  expect(fns.filter((c) => c.path === 'owner-build').map((c) => c.body)).toContainEqual({ orderId: ID, action: 'revoke_keys' });

  await page.getByRole('button', { name: 'Close job', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Close job' }).click();
  await expect.poll(() => fns.filter((c) => c.path === 'owner-build').map((c) => c.body)).toContainEqual({ orderId: ID, action: 'close' });
});

test('a round to check shows Deliver the changes; an unruled round is refused in words', async ({ page }) => {
  await mockAuth(page);
  const fns = await mockFunctions(page, {
    'owner-order': () => ({ json: view({}, { rounds: [{ ...view().rounds[1], status: 'testing' }] }) }),
    'owner-build': (b) => ((b as { action?: string } | null)?.action === 'start' ? { json: {} } : { status: 409, json: { error: 'unruled' } }),
  });
  await open(page, `#order-${ID}`, '#12 · Maria');
  await expect(page.getByTestId('round-2')).toContainText('Round 2 · check it');
  const keys = await keyNames(page);
  expect(keys).toContain('Deliver the changes');
  expect(keys).not.toContain('Build the changes');
  expect(keys).toContain('Send back');
  await page.getByRole('button', { name: 'Send back' }).click();
  await page.getByLabel('What should change?').fill('The title is still red');
  await page.getByRole('button', { name: 'Build again' }).click();
  await expect.poll(() => fns.filter((c) => c.path === 'owner-build').map((c) => c.body)).toContainEqual({ orderId: ID, action: 'start', note: 'The title is still red' });
  await page.getByRole('button', { name: 'Deliver the changes' }).click();
  await expect(page.getByRole('alert')).toContainText('Strike or let through');
});

test('the handover: Open final app, the zip, "Sends by itself at ..." in ET, and Send to client', async ({ page }) => {
  await mockAuth(page);
  const sendAt = new Date(NOW.getTime() + 2 * 3_600_000); // 3:00 pm ET, the same ET day as NOW
  const handover = { readyAt: agoH(5), autoSendAt: sendAt.toISOString(), sentAt: null, zipPath: 'nw-abcdefghij/handover-b4.zip', finalUrl: 'https://final.test/app',
    versions: [{ tag: 'nw-abcdefghij-b1', kind: 'first', round: null, deliveredAt: agoH(100) }, { tag: 'nw-abcdefghij-b3', kind: 'round', round: 1, deliveredAt: agoH(80) }] };
  const fns = await mockFunctions(page, { 'owner-order': () => ({ json: view({}, { closingAt: agoH(6), handover }) }), 'owner-build': () => ({ json: { stage: 'delivered', buildId: 5 } }) });
  await open(page, `#order-${ID}`, '#12 · Maria');
  await expect(page.getByRole('heading', { name: 'Handover' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open final app' })).toHaveAttribute('href', 'https://final.test/app');
  await expect(page.getByText('handover-b4.zip')).toBeVisible();
  await expect(page.getByTestId('zip-versions').getByRole('listitem')).toHaveText([/^First build · delivered /, /^Round 1 · delivered /]);
  // the time the phone's own zone would give (Pacific, say) is not what is shown: ET always
  const et = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit', hour12: true }).format(sendAt).toLowerCase();
  await expect(page.getByTestId('auto-send')).toHaveText(`Sends by itself at ${et} ET`);
  const keys = await keyNames(page);
  expect(keys).toContain('Send to client');
  for (const absent of ['Deliver', 'Deliver the changes', 'Close job', 'Build the changes']) expect(keys).not.toContain(absent);
  await page.getByRole('button', { name: 'Send to client' }).click();
  await expect.poll(() => fns.filter((c) => c.path === 'owner-build').map((c) => c.body)).toContainEqual({ orderId: ID, action: 'send_handover' });
});

test('testing: Deliver beside Send back and Cancel and refund; the refund needs the typed number and offers the fee only when there is one', async ({ page }) => {
  await mockAuth(page);
  const fns = await mockFunctions(page, {
    'owner-order': (b) => ((b as { action?: string }).action ? { json: { stage: 'declined', paymentState: 'refunded', refundedCents: 8400, feeToo: false, cleanup: 'none' } }
      : { json: view({ stage: 'testing', hasFeeIntent: false }, { rounds: [], handover: null, keysActive: 0 }) }),
  });
  await open(page, `#order-${ID}`, '#12 · Maria');
  await unfold(page, 'Money');
  const keys = await keyNames(page);
  expect(keys).toEqual(expect.arrayContaining(['Deliver', 'Send back', 'Cancel and refund']));
  expect(keys).not.toContain('Delete test order');
  await page.getByRole('button', { name: 'Cancel and refund' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('Refund the brief fee too')).toHaveCount(0);
  const go = sheet.getByRole('button', { name: 'Cancel and refund' });
  await expect(go).toBeDisabled();
  await sheet.getByLabel(/Type the order number/).fill('12');
  await expect(go).toBeEnabled();
  await go.click();
  await expect(page.getByText('Cancelled and refunded $84.')).toBeVisible();
  expect(fns.find((c) => (c.body as { action?: string })?.action === 'cancel_refund')?.body).toEqual({ orderId: ID, action: 'cancel_refund', confirm: 12, feeToo: false });
});

test('a test order has Delete test order, behind the typed number', async ({ page }) => {
  await mockAuth(page);
  const fns = await mockFunctions(page, {
    'owner-order': (b) => ((b as { action?: string }).action ? { json: { deleted: true, cleanup: 'none' } }
      : (b as { list?: boolean }).list ? { json: { orders: [] } } : { json: view({}, { test: true }) }),
  });
  await open(page, `#order-${ID}`, '#12 · Maria');
  await unfold(page, 'Money');
  await page.getByRole('button', { name: 'Delete test order' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('button', { name: 'Delete test order' })).toBeDisabled();
  await sheet.getByLabel(/Type the order number/).fill('12');
  await sheet.getByRole('button', { name: 'Delete test order' }).click();
  await expect(page.getByRole('heading', { name: 'Orders' })).toBeVisible();
  expect(fns.some((c) => (c.body as { action?: string })?.action === 'delete_test')).toBe(true);
});

test('the Floor lists the Builds and Changes queues with countdowns; the Orders list badges a delivered order\'s round', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, {
    'owner-floor': () => ({ json: {
      briefsOwed: 0, nextDue: null, line: { submitted: 0, brief: 0, approved: 1, delivered: 2 }, needsYou: [], keys: [],
      queues: {
        builds: [{ orderId: ID, number: 12, firstName: 'Maria', dueAt: inH(20), autoStartsAt: inH(3) }],
        changes: [
          { orderId: ID2, number: 9, firstName: 'Devon', round: 2, status: 'testing', dueAt: inH(5), autoStartsAt: null },
          { orderId: ID2, number: 9, firstName: 'Devon', round: 3, status: 'queued', dueAt: inH(26), autoStartsAt: inH(4) },
        ],
      },
    } }),
    'owner-order': () => ({ json: { orders: [
      { id: ID2, number: 9, firstName: 'Devon', plan: 'two_weeks', stage: 'delivered', paymentState: 'captured', nextDeadline: null, round: { number: 2, status: 'building' } },
      { id: ID, number: 12, firstName: 'Maria', plan: 'starter', stage: 'delivered', paymentState: 'captured', nextDeadline: null },
    ] } }),
  });
  await open(page, '', 'The floor');
  const builds = page.getByTestId('queue-builds');
  await expect(builds).toContainText('#12 · Maria');
  await expect(builds).toContainText('due in 20 h');
  await expect(builds).toContainText('auto-starts in 3 h');
  const changes = page.getByTestId('queue-changes');
  await expect(changes).toContainText('Round 2 · check it');
  await expect(changes).toContainText('Round 3 · in the queue');
  await expect(changes).toContainText('auto-starts in 4 h');
  await page.goto('/floor/#orders');
  await expect(page.getByText('Round 2 · building')).toBeVisible();
  await expect(page.getByText(/Round \d · /)).toHaveCount(1);
});

test('Settings: the handover wait and the handover email extra save', async ({ page }) => {
  await mockAuth(page);
  const fns = await mockFunctions(page, {
    'owner-settings': (b) => ({ json: { smsEnabled: false, keyDates: [], alertSounds: {}, briefHours: 72, handoverAutoHours: 6, handoverExtra: '', ...(b as object ?? {}) } }),
  });
  await open(page, '#settings', 'Settings');
  const hours = page.getByLabel('Handover wait (hours)');
  await expect(hours).toHaveValue('6');
  await hours.fill('48');
  await expect(page.getByText('A whole number from 1 to 47.')).toBeVisible();
  await hours.fill('8');
  await page.locator('div.fl-set').filter({ has: hours }).getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => fns.filter((c) => c.path === 'owner-settings' && c.body).map((c) => c.body)).toContainEqual({ handoverAutoHours: 8 });
  const extra = page.getByLabel('Handover email extra');
  await extra.fill('Call me on the number in your brief.');
  await page.locator('div.fl-set').filter({ has: extra }).getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => fns.filter((c) => c.path === 'owner-settings' && c.body).map((c) => c.body)).toContainEqual({ handoverExtra: 'Call me on the number in your brief.' });
});

// Screenshots for the task report: FLOOR_SHOTS_DIR=/tmp/task17 npm run e2e -w apps/floor -- orderpath
const shotsDir = process.env.FLOOR_SHOTS_DIR;
for (const [w, h] of [[360, 640], [640, 360]] as const) {
  test(`screenshots at ${w}x${h}`, async ({ page }) => {
    test.skip(!shotsDir, 'screenshots only on request');
    await page.setViewportSize({ width: w, height: h });
    await mockAuth(page);
    const handover = { readyAt: agoH(5), autoSendAt: inH(1), sentAt: null, zipPath: 'nw-abcdefghij/handover-b4.zip', finalUrl: 'https://final.test/app' };
    let ready = false;
    await mockFunctions(page, { 'owner-order': () => ({ json: ready ? view({}, { closingAt: agoH(6), handover }) : view() }) });
    await open(page, `#order-${ID}`, '#12 · Maria');
    await page.getByText('What they said').click();
    await page.getByTestId('round-2').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${shotsDir}/rounds-${w}x${h}.png`, fullPage: true });
    ready = true;
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Handover' })).toBeVisible();
    await page.screenshot({ path: `${shotsDir}/handover-${w}x${h}.png`, fullPage: true });
  });
}
