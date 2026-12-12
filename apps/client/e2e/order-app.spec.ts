import { expect, test, type Page } from '@playwright/test';
import { mockBackend } from './mock.ts';

test.use({ timezoneId: 'America/Los_Angeles', locale: 'en-US', reducedMotion: 'reduce' });

const TOKEN = 'order-token-abcdefghijklmnopqrstuvwxyz0123456';
const APP_URL = 'https://apps.test/nw-abc1234567/';
const BRIEF_URL = 'https://storage.test/storage/v1/object/sign/briefs/orders/o1/brief.pdf?token=a';
const VIEW = {
  number: 1001, firstName: 'Maria', stage: 'delivered', paymentState: 'captured', plan: 'two_weeks', feeCents: 1500, holdCents: 8400,
  holdExpiresAt: null, createdAt: '2026-12-01T10:00:00.000Z',
  summary: [], briefGist: 'A plant-care tracker that reminds you when each houseplant needs water.',
  brief: { markdown: null, pdfUrl: BRIEF_URL }, briefUrl: BRIEF_URL,
  appUrl: APP_URL, roundsLeft: 12, roundsMax: 14, perDay: false, planEndsAt: '2026-12-20T21:00:00.000Z', paused: false, closing: false,
  rounds: [{ number: 1, status: 'delivered', dueAt: '2026-12-09T21:00:00.000Z' }, { number: 2, status: 'queued', dueAt: '2026-12-10T21:00:00.000Z' }],
  hostedUntil: null, downloadUrl: null,
};
const SIZES = [{ name: '360x640', width: 360, height: 640 }, { name: '640x360', width: 640, height: 360 }];

async function open(page: Page, view: Record<string, unknown>, path = '/') {
  const mock = await mockBackend(page);
  mock.on('order-view', () => ({ json: view }));
  await page.goto(`${path}#order-${TOKEN}`);
  return mock;
}
const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const shot = (page: Page, name: string, size: string) => page.screenshot({ path: `test-results/shots-order-app-${name}-${size}.png`, fullPage: true });

test('building: "We\'re building your app."', async ({ page }) => {
  await open(page, { ...VIEW, stage: 'building', appUrl: null, rounds: [], roundsLeft: null });
  await expect(page.getByText("We're building your app.")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Install' })).toHaveCount(0);
  await expect(page.getByTestId('brief-gist')).toHaveText(VIEW.briefGist);
});

test('delivered: install, connect, rounds, how it works and finish, at both phone sizes', async ({ page }) => {
  const mock = await open(page, VIEW);
  await expect(page.locator('main h1')).toHaveText('Your app is ready');
  await expect(page.getByText('12 of 14 rounds left')).toBeVisible();
  await expect(page.getByText('Round 2: in the queue · back by Thu 10 Dec, 1:00 pm')).toBeVisible(); // the phone's own (Pacific) time
  await expect(page.getByTestId('brief-gist')).toHaveText(VIEW.briefGist);
  mock.on('order-app', () => ({ json: { code: 'K7M2QX', expiresAt: '2026-12-10T10:10:00.000Z' } }));
  await page.getByRole('button', { name: 'Connect my app' }).click();
  await expect(page.getByTestId('pair-code')).toHaveText('K7M2QX');
  await expect(page.getByText('Valid for 10 minutes')).toBeVisible();
  expect(mock.named('order-app')[0]!.body).toEqual({ orderToken: TOKEN, action: 'connect' });
  for (const s of SIZES) {
    await page.setViewportSize({ width: s.width, height: s.height });
    expect(await noSideways(page)).toBe(true);
    for (const b of await page.getByRole('button').all()) {
      const box = await b.boundingBox();
      if (box) expect(box.height).toBeGreaterThanOrEqual(44);
    }
    await shot(page, 'delivered', s.name);
  }
});

test('Install connects, then opens the app with #pair=<code>', async ({ page }) => {
  const mock = await open(page, VIEW);
  mock.on('order-app', () => ({ json: { code: 'AB23CD', expiresAt: '2026-12-10T10:10:00.000Z' } }));
  await page.context().route(`${APP_URL}**`, (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>app</title>' }));
  const popup = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Install' }).click();
  const tab = await popup;
  await tab.waitForURL(`${APP_URL}#pair=AB23CD`);
});

test('finish asks first; only the sheet\'s confirm calls it, then the page says it is closing', async ({ page }) => {
  let closing = false;
  const mock = await mockBackend(page);
  const back = [{ number: 1, status: 'delivered', dueAt: '2026-12-09T21:00:00.000Z' }]; // no round open: finishing is allowed
  mock.on('order-view', () => ({ json: { ...VIEW, rounds: back, closing } }));
  mock.on('order-app', () => { closing = true; return { json: { closing: true } }; });
  await page.goto(`/#order-${TOKEN}`);
  await page.getByRole('button', { name: "I'm happy: finish my app" }).click();
  await expect(page.getByRole('dialog', { name: 'Finish your app?' })).toBeVisible();
  expect(mock.named('order-app')).toHaveLength(0);
  await page.getByRole('button', { name: 'Yes, finish my app' }).click();
  await expect(page.getByText("We're finishing your app.")).toBeVisible();
  expect(mock.named('order-app').map((c) => c.body.action)).toEqual(['finish']);
  await expect(page.getByRole('button', { name: 'Connect my app' })).toHaveCount(0);
  for (const s of SIZES) {
    await page.setViewportSize({ width: s.width, height: s.height });
    await shot(page, 'closing', s.name);
  }
});

test('a round still open: no finish key, the page says the changes are on their way', async ({ page }) => {
  await open(page, VIEW); // round 2 is in the queue
  await expect(page.getByText("Your latest changes are on their way. You can finish once they're in your app.")).toBeVisible();
  await expect(page.getByRole('button', { name: "I'm happy: finish my app" })).toHaveCount(0);
});

test('?how=1 opens the three tutorial cards', async ({ page }) => {
  await open(page, VIEW, '/?how=1');
  await expect(page.getByText('Tap the mic and say everything')).toBeVisible();
  await expect(page.getByText('Each send is one round.')).toBeVisible();
  await expect(page.getByText('Talk it through')).toBeInViewport();
  for (const s of SIZES) {
    await page.setViewportSize({ width: s.width, height: s.height });
    await shot(page, 'how', s.name);
  }
});

test('paused plan says so', async ({ page }) => {
  await open(page, { ...VIEW, paused: true });
  await expect(page.getByText('Paused while we work on your changes')).toBeVisible();
});

test('complete: download link and hosting end', async ({ page }) => {
  await open(page, { ...VIEW, stage: 'complete', closing: true, downloadUrl: 'https://storage.test/handover.zip?token=z', hostedUntil: '2027-01-09T15:00:00.000Z' });
  await expect(page.locator('main h1')).toHaveText('Your app is finished');
  await expect(page.getByRole('link', { name: 'Download your app' })).toHaveAttribute('href', 'https://storage.test/handover.zip?token=z');
  await expect(page.getByText('Hosted by us until Sat 9 Jan')).toBeVisible();
  for (const s of SIZES) {
    await page.setViewportSize({ width: s.width, height: s.height });
    expect(await noSideways(page)).toBe(true);
    await shot(page, 'complete', s.name);
  }
});
