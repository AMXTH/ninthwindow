import { expect, test, type Page } from '@playwright/test';
import { mockBackend, TOKEN } from './mock.ts';

const h1 = (page: Page) => page.locator('main h1');
const next = (page: Page) => page.getByRole('button', { name: 'Next', exact: true });
const back = (page: Page) => page.getByRole('button', { name: 'Back', exact: true });

/** Answers the first three questions: a text one and two choices. */
async function answerThree(page: Page) {
  await page.getByRole('textbox').fill('A plant tracker that reminds me to water');
  await next(page).click();
  await expect(h1(page)).toHaveText('Who will use it?');
  await page.getByRole('radio', { name: 'Just me' }).click();
  await next(page).click();
  await expect(h1(page)).toHaveText('How often do you picture opening it?');
  await page.getByRole('radio', { name: 'Once a day' }).click();
  await next(page).click();
}

test('Home: slogan on two lines, Begin opens the first question; open and start are counted', async ({ page }) => {
  const mock = await mockBackend(page);
  await page.goto('/');
  await expect(h1(page)).toHaveText('Your app. Your way.');
  await expect(page.locator('h1')).toHaveCount(1);
  const lines = await h1(page).locator('span').evaluateAll((s) => s.map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(lines).toHaveLength(2);
  expect(lines[1]!).toBeGreaterThan(lines[0]!);
  await page.getByRole('button', { name: 'Begin' }).click();
  await expect(page).toHaveURL(/#q-purpose$/);
  await expect(h1(page)).toHaveText('What would you like your app to do for you?');
  await expect.poll(() => mock.named('track').map((c) => c.body.kind)).toEqual(['open', 'start']);
});

test('a widget link (#start-<app>) records the source and opens the first question', async ({ page }) => {
  const mock = await mockBackend(page);
  await page.goto('/#start-eight-windows');
  await expect(page).toHaveURL(/#q-purpose$/);
  await expect.poll(() => mock.named('track').map((c) => c.body)).toEqual([{ kind: 'start', source: 'eight-windows' }]);
  await page.getByRole('textbox').fill('Something');
  await next(page).click();
  await expect.poll(() => mock.named('draft-save')[0]?.body.source).toBe('eight-windows');
});

test('answer 3 questions, reload, land on question 4 with answers 1-3 intact', async ({ page }) => {
  const mock = await mockBackend(page);
  await page.goto('/#q-purpose');
  await answerThree(page);
  await expect(page).toHaveURL(/#q-main_screen$/);
  // each Next saved to the server, with a fresh Turnstile token; the first created the draft
  await expect.poll(() => mock.named('draft-save').length).toBe(3);
  const saves = mock.named('draft-save');
  expect(saves[0]!.body.resumeToken).toBeUndefined();
  expect(saves[2]!.body).toMatchObject({ resumeToken: TOKEN, turnstile: 'e2e-turnstile-token',
    answers: { purpose: 'A plant tracker that reminds me to water', users: 'Just me', frequency: 'Once a day' } });

  await page.reload();
  await expect(h1(page)).toHaveText('When you open it, what should you see first?');
  await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuetext', /^Question 4 of \d+$/);
  await back(page).click();
  await expect(page.getByRole('radio', { name: 'Once a day' })).toHaveAttribute('aria-checked', 'true');
  await back(page).click();
  await expect(page.getByRole('radio', { name: 'Just me' })).toHaveAttribute('aria-checked', 'true');
  await back(page).click();
  await expect(page.getByRole('textbox')).toHaveValue('A plant tracker that reminds me to water');
});

test('#resume-<token> restores the answers from the server and takes the token out of the address bar', async ({ page }) => {
  const mock = await mockBackend(page);
  mock.on('draft-resume', (b) => b.resumeToken === 'emailed-token-123'
    ? { json: { answers: { purpose: 'Resumed plants', users: 'Me and my family' }, uploads: [], summary: null, plan: null,
        expiresAt: '2026-12-13T10:00:00.000Z' } }
    : { status: 404, json: { error: 'not_found' } });
  await page.goto('/#resume-emailed-token-123');
  await expect(page).toHaveURL(/#q-frequency$/);
  await expect(h1(page)).toHaveText('How often do you picture opening it?');
  await back(page).click();
  await expect(page.getByRole('radio', { name: 'Me and my family' })).toHaveAttribute('aria-checked', 'true');
  await back(page).click();
  await expect(page.getByRole('textbox')).toHaveValue('Resumed plants');
  expect(page.url()).not.toContain('emailed-token-123');
});

test('an expired resume link says so and offers a fresh start', async ({ page }) => {
  const mock = await mockBackend(page);
  mock.on('draft-resume', () => ({ status: 410, json: { error: 'expired' } }));
  await page.goto('/#resume-old-token');
  await expect(h1(page)).toHaveText('This link has run out');
  await page.getByRole('button', { name: 'Start again' }).click();
  await expect(page).toHaveURL(/#q-purpose$/);
});

test('offline on Next keeps the answer here, says so, lets the client go on, and syncs when back', async ({ page }) => {
  const mock = await mockBackend(page);
  let offline = true;
  mock.on('draft-save', () => offline ? 'abort' : { json: { resumeToken: TOKEN, expiresAt: '2026-12-13T10:00:00.000Z' } });
  await page.goto('/#q-purpose');
  await page.getByRole('textbox').fill('Offline answer');
  await next(page).click();
  await expect(h1(page)).toHaveText('Who will use it?');
  const banner = page.getByRole('status').filter({ hasText: 'Saved on this phone' });
  await expect(banner).toHaveText("Saved on this phone — we'll sync when you're back");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('nw-flow')!).state.answers.purpose)).toBe('Offline answer');

  // still offline: the next Next retries and the client keeps going
  await page.getByRole('radio', { name: 'Just me' }).click();
  await next(page).click();
  await expect(h1(page)).toHaveText('How often do you picture opening it?');
  await expect(banner).toBeVisible();
  const tries = mock.named('draft-save').length;
  expect(tries).toBeGreaterThanOrEqual(2);

  // back online: the browser's online event syncs everything
  offline = false;
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await expect(banner).toHaveCount(0);
  const last = mock.named('draft-save').at(-1)!;
  expect(last.body.answers).toMatchObject({ purpose: 'Offline answer', users: 'Just me' });
});

test('Save for later: checks the email, saves it with the draft and counts a save', async ({ page }) => {
  const mock = await mockBackend(page);
  await page.goto('/#q-purpose');
  await page.getByRole('textbox').fill('An app for my bees');
  await page.getByRole('button', { name: 'Save for later' }).click();
  const sheet = page.getByRole('dialog', { name: 'Save for later' });
  await expect(sheet).toContainText("We'll keep this for 7 days.");
  const email = sheet.getByLabel('Email');
  await expect(email).toBeFocused();
  await email.fill('not-an-email');
  await sheet.getByRole('button', { name: 'Send me the link' }).click();
  await expect(sheet.getByText('Check the email address')).toBeVisible();
  expect(mock.named('draft-save')).toHaveLength(0);
  await email.fill('bee@example.com');
  await sheet.getByRole('button', { name: 'Send me the link' }).click();
  await expect(sheet).toContainText('bee@example.com');
  const save = mock.named('draft-save').at(-1)!;
  expect(save.body).toMatchObject({ email: 'bee@example.com', answers: { purpose: 'An app for my bees' } });
  await expect.poll(() => mock.named('track').map((c) => c.body.kind)).toContain('save');
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(sheet).toHaveCount(0);
  // the resume token is never shown on screen
  await expect(page.locator('body')).not.toContainText(TOKEN);
});

test('References: photos upload through signed URLs and a hold really removes one; links are checked and saved', async ({ page }) => {
  const mock = await mockBackend(page);
  await page.goto('/#refs');
  await expect(h1(page)).toHaveText('Show us what you like');
  await page.getByLabel('Add photos').setInputFiles([await png(page, '#3ccf9a'), await png(page, '#ffcf4a')]);
  const thumbs = page.getByRole('img', { name: /^Photo \d+$/ });
  await expect(thumbs).toHaveCount(2);
  expect(mock.puts).toHaveLength(2);
  expect(mock.puts.every((p) => p.contentType === 'image/jpeg' && p.size > 0)).toBe(true);
  // no draft yet: it was created first so the upload had a token
  expect(mock.calls.map((c) => c.name).filter((n) => n !== 'track').slice(0, 2)).toEqual(['draft-save', 'upload-url']);
  expect(mock.named('upload-url')[0]!.body).toMatchObject({ resumeToken: TOKEN, count: 2 });

  const remove = page.getByRole('button', { name: 'Remove photo 1' });
  await remove.hover();
  await page.mouse.down();
  await page.waitForTimeout(1100);
  await page.mouse.up();
  await expect(thumbs).toHaveCount(1);
  await page.waitForTimeout(700); // a hold swallows the next click for 600 ms (ghost-click guard, ui/press.ts)
  expect(mock.named('upload-remove')[0]!.body).toEqual({ resumeToken: TOKEN, path: 'drafts/00000000-0000-0000-0000-0000000000e2/0.jpg' });

  await page.getByLabel('Link', { exact: true }).fill('http://example.com/look');
  await page.getByRole('button', { name: 'Add link' }).click();
  await expect(page.getByText('Use a full link that starts with https://')).toBeVisible();
  await page.getByLabel('Link', { exact: true }).fill('example.com/look');
  await page.getByLabel('Note (optional)').fill('This calm green');
  await page.getByRole('button', { name: 'Add link' }).click();
  await expect(page.getByText('example.com', { exact: true })).toBeVisible();
  await next(page).click();
  await expect(page).toHaveURL(/#summary$/);
  await expect.poll(() => (mock.named('draft-save').at(-1)!.body.answers as Record<string, unknown>).ref_links)
    .toEqual([{ url: 'https://example.com/look', note: 'This calm green' }]);
});

/** A small PNG made in the page, as a file for setInputFiles. */
async function png(page: Page, color: string) {
  const b64 = await page.evaluate((c) => {
    const cv = document.createElement('canvas');
    cv.width = 240; cv.height = 320;
    const g = cv.getContext('2d')!;
    g.fillStyle = c; g.fillRect(0, 0, 240, 320);
    g.fillStyle = '#141518'; g.fillRect(40, 60, 160, 40);
    return cv.toDataURL('image/png').split(',')[1]!;
  }, color);
  return { name: `ref-${color.slice(1)}.png`, mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') };
}

for (const size of [{ width: 360, height: 640 }, { width: 640, height: 360 }]) {
  test(`no sideways scroll at ${size.width}x${size.height}`, async ({ page }) => {
    await mockBackend(page);
    await page.setViewportSize(size);
    for (const hash of ['#home', '#q-purpose', '#q-users', '#refs']) {
      await page.goto(`/${hash}`);
      await expect(page.locator('main h1')).toBeVisible();
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(over, hash).toBe(0);
    }
    await page.getByRole('button', { name: 'Save for later' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  });
}
