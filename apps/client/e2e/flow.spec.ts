import { expect, test, type Page } from '@playwright/test';
import { mockBackend, seedFlow, TOKEN } from './mock.ts';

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
  await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuetext', /^Step 4 of \d+$/);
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

test('#resume-<token> restores the draft\'s photos ([{path}] from the server), and a hold really removes one', async ({ page }) => {
  const mock = await mockBackend(page);
  const dir = 'drafts/00000000-0000-0000-0000-0000000000e2';
  mock.on('draft-resume', () => ({ json: { answers: { purpose: 'Resumed plants' },
    uploads: [{ path: `${dir}/0.jpg` }, { path: `${dir}/1.jpg` }], summary: null, plan: null, expiresAt: '2026-12-13T10:00:00.000Z' } }));
  await page.goto('/#resume-emailed-token-123');
  await expect(page).toHaveURL(/#q-users$/);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('nw-flow')!).state.uploads))
    .toEqual([{ path: `${dir}/0.jpg` }, { path: `${dir}/1.jpg` }]);
  await page.evaluate(() => { location.hash = '#refs'; });
  await expect(h1(page)).toHaveText('Show us what you like');
  const thumbs = page.getByRole('img', { name: /^Photo \d+$/ });
  await expect(thumbs).toHaveCount(2);
  await page.getByRole('button', { name: 'Remove photo 1' }).hover();
  await page.mouse.down();
  await expect.poll(() => mock.named('upload-remove').length).toBe(1);
  await page.mouse.up();
  await expect(thumbs).toHaveCount(1);
  expect(mock.named('upload-remove')[0]!.body).toEqual({ resumeToken: 'emailed-token-123', path: `${dir}/0.jpg` });
});

test('an expired resume link says so and offers a fresh start', async ({ page }) => {
  const mock = await mockBackend(page);
  mock.on('draft-resume', () => ({ status: 410, json: { error: 'expired' } }));
  await page.goto('/#resume-old-token');
  await expect(h1(page)).toHaveText('This link has run out');
  await expect(page.getByText('Links to saved answers work for 7 days, and we delete the answers within 14 days.')).toBeVisible();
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
  await expect.poll(() => mock.named('draft-save').length).toBeGreaterThanOrEqual(2); // the next Next retried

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
  await expect(sheet).toContainText("The link works for 7 days. If you don't order, we delete your answers within 14 days.");
  const email = sheet.getByLabel('Email');
  await expect(email).toBeFocused();
  await email.fill('not-an-email');
  await sheet.getByRole('button', { name: 'Send me the link' }).click();
  await expect(sheet.getByText('Check the email address')).toBeVisible();
  expect(mock.named('draft-save')).toHaveLength(0);
  await email.fill('bee@example.com');
  await sheet.getByRole('button', { name: 'Send me the link' }).click();
  await expect(page.getByRole('dialog', { name: /answers are saved/ })).toContainText('bee@example.com');
  const save = mock.named('draft-save').at(-1)!;
  expect(save.body).toMatchObject({ email: 'bee@example.com', answers: { purpose: 'An app for my bees' } });
  await expect.poll(() => mock.named('track').map((c) => c.body.kind)).toContain('save');
  const bye = page.getByRole('dialog', { name: 'Thank you — your answers are saved.' });
  await expect(bye).toBeVisible();
  await expect(sheet).toHaveCount(0);
  await expect(bye).toContainText("We've sent a link to bee@example.com");
  await expect(bye).toContainText('We look forward to seeing you soon.');
  await expect(bye.getByRole('heading')).toBeFocused();
  // the resume token is never shown on screen
  await expect(page.locator('body')).not.toContainText(TOKEN);
  await bye.getByRole('button', { name: 'Keep going now' }).click();
  await expect(bye).toHaveCount(0);
  await expect(h1(page)).toHaveText('What would you like your app to do for you?');
});

test('after Save for later, See you soon goes back to the start and Begin picks up where they left off', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/#q-purpose');
  await page.getByRole('textbox').fill('An app for my bees');
  await page.getByRole('button', { name: 'Save for later' }).click();
  const sheet = page.getByRole('dialog', { name: 'Save for later' });
  await sheet.getByLabel('Email').fill('bee@example.com');
  await sheet.getByRole('button', { name: 'Send me the link' }).click();
  await page.getByRole('button', { name: 'See you soon' }).click();
  await expect(page).toHaveURL(/#home$/);
  await page.getByRole('button', { name: 'Begin' }).click();
  await expect(page).toHaveURL(/#q-users$/);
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
  expect(await mock.cspViolations()).toEqual([]); // Turnstile, the functions host, the upload PUT and blob thumbnails
  // no draft yet: it was created first so the upload had a token
  expect(mock.calls.map((c) => c.name).filter((n) => n !== 'track').slice(0, 2)).toEqual(['draft-save', 'upload-url']);
  expect(mock.named('upload-url')[0]!.body).toMatchObject({ resumeToken: TOKEN, count: 2 });

  const remove = page.getByRole('button', { name: 'Remove photo 1' });
  await remove.hover();
  await page.mouse.down();
  await expect.poll(() => mock.named('upload-remove').length).toBe(1); // fires when the ring closes
  await page.mouse.up();
  await expect(thumbs).toHaveCount(1);
  expect(mock.named('upload-remove')[0]!.body).toEqual({ resumeToken: TOKEN, path: 'drafts/00000000-0000-0000-0000-0000000000e2/0.jpg' });

  await page.getByLabel('Link', { exact: true }).fill('http://example.com/look');
  await page.getByRole('button', { name: 'Add link' }).click();
  await expect(page.getByText('Use a full link that starts with https://')).toBeVisible();
  await page.getByLabel('Link', { exact: true }).fill('https:////evil.example');
  await page.getByRole('button', { name: 'Add link' }).click();
  await expect(page.getByText('evil.example', { exact: true })).toBeVisible(); // kept as the browser reads it
  await page.getByRole('button', { name: 'Remove link 1' }).hover();
  await page.mouse.down();
  await expect(page.getByText('evil.example', { exact: true })).toHaveCount(0);
  await page.mouse.up();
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

test('a real loss of signal after a good save shows the offline note at once and syncs when back', async ({ page, context }) => {
  const mock = await mockBackend(page);
  await page.goto('/#q-purpose');
  await page.getByRole('textbox').fill('First answer');
  await next(page).click();
  await expect.poll(() => mock.named('draft-save').length).toBe(1); // Turnstile is loaded now
  await context.setOffline(true);
  await page.getByRole('radio', { name: 'Just me' }).click();
  await next(page).click();
  await expect(h1(page)).toHaveText('How often do you picture opening it?');
  const banner = page.getByRole('status').filter({ hasText: 'Saved on this phone' });
  await expect(banner).toHaveText("Saved on this phone — we'll sync when you're back", { timeout: 2000 });
  await context.setOffline(false); // the browser fires online
  await expect(banner).toHaveCount(0);
  expect(mock.named('draft-save').at(-1)!.body.answers).toMatchObject({ purpose: 'First answer', users: 'Just me' });
});

test('Save for later waits for a save in flight, so there is only ever one draft', async ({ page }) => {
  const mock = await mockBackend(page);
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let n = 0;
  mock.on('draft-save', async () => {
    if (n++ === 0) await gate; // the first (Next) save is slow
    return { json: { resumeToken: TOKEN, expiresAt: '2026-12-13T10:00:00.000Z' } };
  });
  await page.goto('/#q-purpose');
  await page.getByRole('textbox').fill('Bees');
  await next(page).click();
  await page.getByRole('button', { name: 'Save for later' }).click();
  const sheet = page.getByRole('dialog', { name: 'Save for later' });
  await sheet.getByLabel('Email').fill('bee@example.com');
  await sheet.getByRole('button', { name: 'Send me the link' }).click();
  await page.waitForTimeout(150);
  expect(mock.named('draft-save')).toHaveLength(1); // the email save is queued behind it
  release();
  await expect(page.getByRole('dialog', { name: /answers are saved/ })).toContainText('bee@example.com');
  const saves = mock.named('draft-save');
  expect(saves).toHaveLength(2);
  expect(saves[0]!.body.resumeToken).toBeUndefined();
  expect(saves[1]!.body).toMatchObject({ resumeToken: TOKEN, email: 'bee@example.com' });
});

test('Save for later recovers a draft the server no longer has', async ({ page }) => {
  const mock = await mockBackend(page);
  mock.on('draft-save', (b) => b.resumeToken === 'stale-token'
    ? { status: 410, json: { error: 'expired' } }
    : { json: { resumeToken: TOKEN, expiresAt: '2026-12-13T10:00:00.000Z' } });
  await page.goto('/#home');
  await page.evaluate(() => localStorage.setItem('nw-flow', JSON.stringify({ version: 1,
    state: { resumeToken: 'stale-token', answers: { purpose: 'Old' }, uploads: [{ path: 'drafts/x/0.jpg' }], summary: null,
      roundsLeft: 3, plan: null, email: '', firstName: '', source: null } })));
  await page.goto('/#q-users');
  await page.reload();
  await page.getByRole('button', { name: 'Save for later' }).click();
  const sheet = page.getByRole('dialog', { name: 'Save for later' });
  await sheet.getByLabel('Email').fill('old@example.com');
  await sheet.getByRole('button', { name: 'Send me the link' }).click();
  await expect(page.getByRole('dialog', { name: /answers are saved/ })).toContainText('old@example.com');
  const saves = mock.named('draft-save');
  expect(saves.map((c) => c.body.resumeToken ?? null)).toEqual(['stale-token', null]);
  expect(saves[1]!.body).toMatchObject({ email: 'old@example.com', answers: { purpose: 'Old' } });
});

test('the sheet keeps focus inside, closes on Escape, and a tap outside changes nothing underneath', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/#q-users');
  await page.getByRole('button', { name: 'Save for later' }).click();
  const sheet = page.getByRole('dialog', { name: 'Save for later' });
  await expect(sheet.getByLabel('Email')).toBeFocused();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    expect(await sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Shift+Tab');
  expect(await sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save for later' })).toBeFocused();

  await page.getByRole('button', { name: 'Save for later' }).click();
  await expect(sheet).toBeVisible();
  const box = (await page.getByRole('radio', { name: 'Just me' }).boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); // on the backdrop, over an option
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('radio', { name: 'Just me' })).toHaveAttribute('aria-checked', 'false');
});

test('a hidden question opened directly goes to where the client should pick up', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/#q-remembers_what');
  await expect(page).toHaveURL(/#q-purpose$/);
});

test('answers to a branch the client turned off are not sent', async ({ page }) => {
  const mock = await mockBackend(page);
  await page.goto('/#q-remembers');
  await page.getByRole('radio', { name: 'Yes' }).click();
  await next(page).click();
  await page.getByRole('textbox').fill('My plant list');
  await next(page).click();
  await expect(h1(page)).toHaveText('Will you use it on more than one phone or device?');
  await back(page).click();
  await back(page).click();
  await page.getByRole('radio', { name: 'No' }).click();
  await next(page).click();
  await expect(h1(page)).toHaveText('Should it send you reminders or notifications?');
  await expect.poll(() => mock.named('draft-save').length).toBe(3);
  const last = mock.named('draft-save').at(-1)!.body.answers as Record<string, unknown>;
  expect(last.remembers).toBe('no');
  expect(last).not.toHaveProperty('remembers_what');
});

test('start is counted only for a fresh questionnaire', async ({ page }) => {
  const mock = await mockBackend(page);
  await page.goto('/#q-purpose');
  await page.getByRole('textbox').fill('Something');
  await next(page).click();
  await page.goto('/#home');
  await page.getByRole('button', { name: 'Begin' }).click();
  await expect(page).toHaveURL(/#q-users$/);
  await page.waitForTimeout(100);
  expect(mock.named('track').map((c) => c.body.kind)).not.toContain('start');
});

test('the remove key explains itself on a tap', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/#refs');
  await page.getByLabel('Link', { exact: true }).fill('example.com');
  await page.getByRole('button', { name: 'Add link' }).click();
  await page.getByRole('button', { name: 'Remove link 1' }).click();
  await expect(page.getByText('Hold to remove')).toBeVisible();
  await expect(page.getByText('example.com', { exact: true })).toBeVisible();
});

test('the pearl cube sits above the step bar on questions, not on Home, and hops forward on Next', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/');
  await expect(page.locator('.nw-hero')).toHaveCount(0);
  await page.goto('/#q-purpose');
  await expect(page.locator('.nw-hero svg')).toBeVisible();
  await page.getByRole('textbox').fill('Something');
  await next(page).click();
  await expect(h1(page)).toHaveText('Who will use it?');
  await expect(page.locator('.nw-hero')).toHaveClass(/nw-hero--fwd/);
  await back(page).click();
  await expect(page.locator('.nw-hero')).toHaveClass(/nw-hero--back/);
});

test('Paid shows the pearl cube, not the old stamp', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/#paid');
  await expect(page.locator('.nw-paid__stamp')).toHaveCount(0);
  await expect(page.locator('.nw-paid__cube svg')).toBeVisible();
});

const intro = (page: Page) => page.getByRole('dialog', { name: 'A few quick questions.' });

test('the intro shows after Begin on a fresh start, Let\'s go opens question 1, and it does not come back', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Begin' }).click();
  await expect(intro(page)).toBeVisible();
  await expect(intro(page)).toContainText("Answer as best you can — you'll review and edit everything with us before you submit.");
  await expect(page.getByRole('button', { name: "Let's go" })).toBeFocused();
  await page.getByRole('button', { name: "Let's go" }).click();
  await expect(intro(page)).toHaveCount(0);
  await expect(h1(page)).toHaveText('What would you like your app to do for you?');
  await page.getByRole('textbox').fill('Something');
  await back(page).click();
  await expect(page).toHaveURL(/#home$/);
  await page.getByRole('button', { name: 'Begin' }).click();
  await expect(h1(page)).toHaveText('Who will use it?');
  await page.waitForTimeout(200);
  await expect(intro(page)).toHaveCount(0);
});

test('the intro moves on by itself, and Escape closes it', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Begin' }).click();
  await expect(intro(page)).toBeVisible();
  await expect(intro(page)).toBeVisible();
  await page.waitForTimeout(4000);
  await expect(intro(page)).toBeVisible(); // still there at 4 s: slow readers get 5
  await expect(intro(page)).toHaveCount(0, { timeout: 3000 });
  await back(page).click();
  await page.getByRole('button', { name: 'Begin' }).click();
  await expect(intro(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(intro(page)).toHaveCount(0);
});

test('a widget link shows the intro on a fresh start', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/#start-eight-windows');
  await expect(intro(page)).toBeVisible();
});

test('no intro for a client picking up where they left off', async ({ page }) => {
  await mockBackend(page);
  await seedFlow(page, { answers: { purpose: 'A plant tracker' } });
  await page.goto('/');
  await page.getByRole('button', { name: 'Begin' }).click();
  await expect(page).toHaveURL(/#q-users$/);
  await page.waitForTimeout(200);
  await expect(intro(page)).toHaveCount(0);
});

test('while the intro is open the page behind is inert; closing it puts focus on the question', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Begin' }).click();
  await expect(intro(page)).toBeVisible();
  await expect(page.locator('main')).toHaveAttribute('inert', '');
  await expect(page.locator('header')).toHaveAttribute('inert', '');
  // the intro moves focus to "Let's go" on the next frame; Enter before then lands nowhere
  await expect(intro(page).getByRole('button', { name: "Let's go" })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(intro(page)).toHaveCount(0);
  await expect(page.locator('main')).not.toHaveAttribute('inert', '');
  await expect(h1(page)).toBeFocused();
});

test('References: Next with no photo or link suggests one, with inspiration links; the client may leave the design to us', async ({ page }) => {
  await mockBackend(page);
  await seedFlow(page, { resumeToken: TOKEN, answers: { purpose: 'A plant tracker' } });
  await page.goto('/#refs');
  await next(page).click();
  const ask = page.getByRole('dialog', { name: 'A picture helps us get it right' });
  await expect(ask).toBeVisible();
  await expect(ask).toContainText('fewer rounds of changes');
  // it fits the phone: nothing runs off to the side
  const rightmost = await ask.evaluate((d) => Math.max(...[...d.querySelectorAll('*')].map((e) => e.getBoundingClientRect().right)));
  expect(rightmost).toBeLessThanOrEqual(page.viewportSize()!.width);
  const pin = ask.getByRole('link', { name: /Pinterest/ });
  await expect(pin).toHaveAttribute('href', /^https:\/\/www\.pinterest\.com\//);
  await expect(pin).toHaveAttribute('target', '_blank');
  await expect(pin).toHaveAttribute('rel', 'noopener noreferrer');
  for (const site of [/Instagram/, /Dribbble/, /Google Images/]) await expect(ask.getByRole('link', { name: site })).toBeVisible();
  await ask.getByRole('button', { name: 'Add a photo or link' }).click();
  await expect(ask).toHaveCount(0);
  await expect(page).toHaveURL(/#refs$/);
  await next(page).click();
  await page.getByRole('button', { name: 'Leave the design to you' }).click();
  await expect(page).toHaveURL(/#summary$/);
});

test('References: with a link, Next goes straight on', async ({ page }) => {
  await mockBackend(page);
  await seedFlow(page, { resumeToken: TOKEN, answers: { purpose: 'A plant tracker', ref_links: [{ url: 'https://x.co/', note: '' }] } });
  await page.goto('/#refs');
  await next(page).click();
  await expect(page).toHaveURL(/#summary$/);
});
