import { expect, test } from '@playwright/test';
import { mockBackend, seedFlow, TOKEN } from './mock.ts';

/**
 * Phone screenshots (390×844, scale 1) for visual review, saved to docs/spec/shots/. Off by default:
 * `SHOTS=1 npm run e2e -w apps/client -- shots`.
 */
test.skip(!process.env.SHOTS, 'screenshots only on request (SHOTS=1)');
test.use({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });

const out = (name: string) => `../../docs/spec/shots/task11-${name}.png`;

test('Home', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/');
  await expect(page.locator('main h1')).toBeVisible();
  await page.screenshot({ path: out('home') });
});

test('Question', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/#q-purpose');
  await page.getByRole('textbox').fill('A plant tracker that reminds me to water');
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('radio', { name: 'Me and my family' }).click();
  await page.mouse.move(0, 0);
  await page.screenshot({ path: out('question') });
});

test('References with two photos', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/#refs');
  const files = await page.evaluate(() => [['#cfeee0', '#3ccf9a'], ['#fff1c2', '#f2b92c']].map(([bg, fg]) => {
    const c = document.createElement('canvas');
    c.width = 600; c.height = 600;
    const g = c.getContext('2d')!;
    g.fillStyle = bg!; g.fillRect(0, 0, 600, 600);
    g.fillStyle = '#ffffff'; g.beginPath(); g.roundRect(150, 70, 300, 460, 40); g.fill();
    g.fillStyle = fg!; g.beginPath(); g.roundRect(180, 130, 240, 150, 20); g.fill();
    g.fillStyle = '#141518'; for (let i = 0; i < 3; i++) { g.beginPath(); g.roundRect(180, 310 + i * 50, 240 - i * 60, 24, 12); g.fill(); }
    return c.toDataURL('image/png').split(',')[1]!;
  }));
  await page.getByLabel('Add photos').setInputFiles(files.map((b, i) => ({ name: `ref${i}.png`, mimeType: 'image/png', buffer: Buffer.from(b, 'base64') })));
  await expect(page.getByRole('img', { name: /^Photo \d+$/ })).toHaveCount(2);
  await page.getByLabel('Link', { exact: true }).fill('dribbble.com/shots/plant-journal');
  await page.getByLabel('Note (optional)').fill('This calm green and the rounded cards');
  await page.getByRole('button', { name: 'Add link' }).click();
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.screenshot({ path: out('references') });
});

test('Save sheet', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/#q-look');
  await page.getByRole('textbox').fill('Calm greens, rounded, like a little garden journal.');
  await page.getByRole('button', { name: 'Save for later' }).click();
  await page.getByLabel('Email').fill('maria@example.com');
  await page.screenshot({ path: out('savesheet') });
});

// ---------- Task 12: summary, plan, paid ----------
const out12 = (name: string) => `../../docs/spec/shots/task12-${name}.png`;
const CARDS = [
  { key: 'purpose', title: "What it's for", text: 'A plant-care tracker that reminds me when each houseplant needs water.', flagged: false, note: '' },
  { key: 'main_screen', title: 'Main screen', text: 'A shelf of plant cards, thirstiest first, with a water drop meter on each.', flagged: false, note: '' },
  { key: 'remembers', title: 'What it remembers', text: 'Plant names and last watering date.', flagged: false, note: '' },
  { key: 'look', title: 'Look & feel', text: 'Calm greens, rounded, like a little garden journal.', flagged: false, note: '' },
];
const ANSWERS = { purpose: 'A plant tracker', main_screen: 'A shelf of plants', remembers: 'Plant names', look: 'Calm greens' };

test('Summary with one card flagged and a note', async ({ page }) => {
  const mock = await mockBackend(page);
  mock.on('summarize', () => ({ json: { cards: CARDS, roundsLeft: 2, fallback: false } }));
  await seedFlow(page, { resumeToken: TOKEN, answers: ANSWERS });
  await page.goto('/#summary');
  await page.getByRole('button', { name: "Mark What it's for as right" }).click();
  await page.getByRole('button', { name: 'Mark Main screen as right' }).click();
  await page.getByRole('button', { name: 'Flag What it remembers' }).click();
  await page.getByLabel('Note for What it remembers').fill('Also photos of each plant, and when I repotted it.');
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.screenshot({ path: out12('summary'), fullPage: true });
});

test('Plan with the dial on 2 weeks', async ({ page }) => {
  await mockBackend(page);
  await seedFlow(page, { resumeToken: TOKEN, answers: ANSWERS, summary: { cards: CARDS, fallback: false }, plan: 'two_weeks' });
  await page.goto('/#plan');
  await expect(page.getByTestId('plan-total')).toHaveText('$99');
  await page.getByLabel('First name').fill('Maria');
  await page.getByLabel('Email').fill('maria@example.com');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.screenshot({ path: out12('plan'), fullPage: true });
});

test('Paid with the order link ready', async ({ page }) => {
  const mock = await mockBackend(page);
  mock.on('order-link', () => ({ json: { orderToken: 'order-token-abcdefghijklmnopqrstuvwxyz0123456' } }));
  await seedFlow(page, { firstName: 'Maria' });
  await page.goto('/#paid-cs_test_a1B2c3D4e5F6g7H8i9J0');
  await expect(page.getByRole('button', { name: 'Open my order page' })).toBeVisible();
  await page.screenshot({ path: out12('paid') });
});

// ---------- Task 13: order page ----------
const out13 = (name: string) => `../../docs/spec/shots/task13-${name}.png`;
const ORDER = {
  number: 1001, firstName: 'Maria', stage: 'brief', paymentState: 'held', plan: 'two_weeks', feeCents: 1500, holdCents: 8400,
  holdExpiresAt: '2026-12-11T10:00:00.000Z', createdAt: '2026-12-06T10:00:00.000Z',
  summary: [{ key: 'purpose', title: "What it's for", text: 'Six screens: a shelf of plants, water reminders, a photo diary, and it works offline.', flagged: false, note: '' }],
  briefUrl: 'https://storage.test/storage/v1/object/sign/briefs/orders/o1/brief.pdf?token=t',
};
for (const [name, over] of [
  ['brief', {}],
  ['building', { stage: 'building', paymentState: 'captured' }],
  ['declined', { stage: 'declined', paymentState: 'released' }],
  ['hold-failed', { paymentState: 'hold_failed' }],
] as const) {
  test(`Order: ${name}`, async ({ page }) => {
    const mock = await mockBackend(page);
    mock.on('order-view', () => ({ json: { ...ORDER, ...over } }));
    await page.goto('/#order-order-token-abcdefghijklmnopqrstuvwxyz0123456');
    await expect(page.locator('main h1')).not.toHaveText('Your order');
    await page.mouse.move(0, 0);
    await page.screenshot({ path: out13(name) });
  });
}
