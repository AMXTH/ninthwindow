import { expect, test, type Page } from '@playwright/test';
import { ACCESS_TOKEN, LINK_HASH, mockAuth, mockFunctions } from './mock.ts';

const FLOOR = { 'owner-floor': () => ({ json: { briefsOwed: 0, nextDue: null, line: { submitted: 0, brief: 0, approved: 0, declined: 0 }, needsYou: [], keys: [] } }) };

async function signIn(page: Page) {
  await page.getByRole('button', { name: 'Sign in with your fingerprint' }).click();
  await expect(page.getByRole('heading', { name: 'Floor' })).toBeVisible();
}

test('signed out, the Floor opens on the sign-in screen', async ({ page }) => {
  await mockAuth(page);
  const fns = await mockFunctions(page, FLOOR);
  await page.goto('/floor/');
  await expect(page.getByRole('img', { name: 'NinthWindow' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in with your fingerprint' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Email me a login link' })).toBeVisible();
  expect(fns).toEqual([]); // nothing asked of the server while signed out
});

test('a fingerprint sign-in opens the Floor, and owner calls carry the session', async ({ page }) => {
  const errors: string[] = []; // a request the CSP blocks shows here
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const auth = await mockAuth(page);
  const fns = await mockFunctions(page, FLOOR);
  await page.goto('/floor/');
  await signIn(page);
  expect(auth.map((c) => c.path)).toEqual(expect.arrayContaining(['/passkeys/authentication/options', '/passkeys/authentication/verify']));
  await expect(page).toHaveURL(/\/floor\/#floor$/);
  await expect.poll(() => fns.find((c) => c.path === 'owner-floor')?.auth).toBe(`Bearer ${ACCESS_TOKEN}`);
  // the session survives a reload
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Floor' })).toBeVisible();
  await expect(page.getByText('Briefs owed')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a 401 from an owner call signs out and returns to sign-in, keeping the screen for after', async ({ page }) => {
  await mockAuth(page);
  let status = 200;
  await mockFunctions(page, { 'owner-floor': () => ({ status, json: status === 200 ? {} : { error: 'signed_out' } }) });
  await page.goto('/floor/#orders');
  await page.getByRole('button', { name: 'Sign in with your fingerprint' }).click();
  await expect(page.getByRole('heading', { name: 'Orders' })).toBeVisible();
  status = 401;
  await page.goto('/floor/#floor');
  await expect(page.getByRole('button', { name: 'Sign in with your fingerprint' })).toBeVisible();
  await expect(page.getByText('You were signed out. Sign in again.')).toBeVisible();
  await expect(page).toHaveURL(/#floor$/);
  // signed out for good: a reload stays on sign-in
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sign in with your fingerprint' })).toBeVisible();
});

test('a 403 (not the owner) returns to sign-in and says so', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, { 'owner-floor': () => ({ status: 403, json: { error: 'not_owner' } }) });
  await page.goto('/floor/');
  await page.getByRole('button', { name: 'Sign in with your fingerprint' }).click();
  await expect(page.getByText("This account can't open the Floor.")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in with your fingerprint' })).toBeVisible();
});

test('fingerprint errors are in plain words', async ({ page }) => {
  await mockAuth(page, { passkey: 'disabled' });
  await mockFunctions(page, FLOOR);
  await page.goto('/floor/');
  await page.getByRole('button', { name: 'Sign in with your fingerprint' }).click();
  await expect(page.getByRole('alert')).toHaveText("Passkeys aren't switched on yet. Email yourself a login link instead.");
});

test('a cancelled fingerprint prompt says so', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, FLOOR);
  await page.goto('/floor/');
  await page.evaluate(() => { (window as unknown as { __passkeyCancel: boolean }).__passkeyCancel = true; });
  await page.getByRole('button', { name: 'Sign in with your fingerprint' }).click();
  await expect(page.getByRole('alert')).toHaveText('Fingerprint sign-in was cancelled. Try again, or email yourself a login link.');
});

test('Email me a login link asks the server, then reads "Check your email."', async ({ page }) => {
  await mockAuth(page);
  const fns = await mockFunctions(page, { 'owner-login-link': () => ({ json: { sent: true } }) });
  await page.goto('/floor/');
  await page.getByRole('button', { name: 'Email me a login link' }).click();
  await expect(page.getByRole('button', { name: 'Check your email.' })).toBeVisible();
  const call = fns.find((c) => c.path === 'owner-login-link');
  expect(call?.method).toBe('POST');
  expect(call?.auth).toBe('Bearer e2e-anon-key'); // no session yet: the public key only
});

test('a too-many-links answer is in plain words', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, { 'owner-login-link': () => ({ status: 429, json: { error: 'rate_limited' } }) });
  await page.goto('/floor/');
  await page.getByRole('button', { name: 'Email me a login link' }).click();
  await expect(page.getByRole('alert')).toHaveText('Too many links asked for. Wait ten minutes, then try again.');
});

test('the email link signs in, then offers the fingerprint once when the account has none', async ({ page }) => {
  const auth = await mockAuth(page, { passkeys: [] });
  await mockFunctions(page, FLOOR);
  await page.goto(`/floor/${LINK_HASH}`);
  await expect(page.getByRole('heading', { name: 'Floor' })).toBeVisible();
  await expect(page).not.toHaveURL(/access_token/);
  await page.getByRole('button', { name: 'Set up fingerprint' }).click();
  await expect(page.getByText('Fingerprint saved. Use it next time.')).toBeVisible();
  expect(auth.map((c) => c.path)).toEqual(expect.arrayContaining(['/passkeys/registration/options', '/passkeys/registration/verify']));
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Floor' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Set up fingerprint' })).toHaveCount(0);
});

test('no fingerprint offer when the account already has a passkey', async ({ page }) => {
  await mockAuth(page, { passkeys: [{ id: 'pk-1' }] });
  await mockFunctions(page, FLOOR);
  await page.goto(`/floor/${LINK_HASH}`);
  await expect(page.getByRole('heading', { name: 'Floor' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Set up fingerprint' })).toHaveCount(0);
});

test('an expired email link says so on the sign-in screen', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, FLOOR);
  await page.goto('/floor/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired');
  await expect(page.getByText('That login link has expired or was already used. Ask for a new one.')).toBeVisible();
  await expect(page).not.toHaveURL(/error/);
});

test('the Dev tools tab is always there, signed in or out', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, FLOOR);
  await page.goto('/floor/');
  await expect(page.getByRole('button', { name: 'Dev tools' })).toBeVisible();
  await signIn(page);
  await page.getByRole('button', { name: 'Dev tools' }).click();
  await expect(page.getByRole('dialog', { name: 'Dev tools' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Dev tools' })).toContainText('#floor');
});

test("the Floor's Dev tools keep their own notes: the client /dev/ build's queue is not sent from here", async ({ page }) => {
  await mockAuth(page);
  await page.addInitScript(() => {
    localStorage.setItem('nw.notes.v1', JSON.stringify({ state: { notes: [{ id: 'c1', text: 'client dev note', tag: 'bug', at: 1,
      context: { route: '#home', ua: 'ua', viewport: '1x1' } }] }, version: 0 }));
  });
  await page.goto('/floor/');
  await page.getByRole('button', { name: 'Dev tools' }).click();
  const panel = page.getByRole('dialog', { name: 'Dev tools' });
  await expect(panel.getByRole('button', { name: 'Send to GitHub' })).toHaveText('0');
  await expect(panel).not.toContainText('client dev note');
  await panel.getByRole('textbox', { name: 'Note' }).fill('floor note');
  await panel.getByRole('button', { name: 'Save note' }).click();
  await expect(panel.getByRole('button', { name: 'Send to GitHub' })).toHaveText('1');
  const stored = await page.evaluate(() => [localStorage.getItem('nw.notes.v1'), localStorage.getItem('nw.floor.notes.v1')]);
  expect(stored[0]).not.toContain('floor note');
  expect(stored[1]).toContain('floor note');
});

test('a note can carry photos and files: they go to the private notes repo first, and the issue links them', async ({ page }) => {
  await mockAuth(page);
  await page.addInitScript(() => localStorage.setItem('nw.devtools.token', JSON.stringify({ state: { token: 'tok' }, version: 0 })));
  const gh: { method: string; url: string; body: Record<string, unknown> }[] = [];
  await page.route('https://api.github.com/**', async (route) => {
    const req = route.request();
    gh.push({ method: req.method(), url: req.url(), body: req.postDataJSON() as Record<string, unknown> });
    await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ number: 42 }) });
  });
  await page.goto('/floor/');
  await page.getByRole('button', { name: 'Dev tools' }).click();
  const panel = page.getByRole('dialog', { name: 'Dev tools' });
  await panel.getByRole('textbox', { name: 'Note' }).fill('The total looks wrong');
  await panel.getByLabel('Attach photos or files: choose').setInputFiles([
    { name: 'Screen 1.png', mimeType: 'image/png', buffer: Buffer.from('png-bytes') },
    { name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') },
  ]);
  const picked = panel.getByRole('list', { name: 'Attachments' });
  await expect(picked).toContainText('Screen 1.png');
  await panel.getByRole('button', { name: 'Remove notes.pdf' }).click();
  await expect(picked).not.toContainText('notes.pdf');
  await panel.getByRole('button', { name: 'Save note' }).click();
  await expect(panel.getByRole('button', { name: 'Send to GitHub' })).toHaveText('1');

  await panel.getByRole('button', { name: 'Send to GitHub' }).click();
  await expect(panel.getByText('Sent 1')).toBeVisible();
  expect(gh.map((c) => c.method)).toEqual(['PUT', 'POST']);
  expect(gh[0]!.url).toMatch(/^https:\/\/api\.github\.com\/repos\/AMXTH\/ninthwindow-notes\/contents\/notes\/\d{4}-\d{2}-\d{2}\/n\d+-f\w+-screen-1\.png$/);
  expect(gh[0]!.body.content).toBe(Buffer.from('png-bytes').toString('base64'));
  expect(gh[1]!.url).toBe('https://api.github.com/repos/AMXTH/ninthwindow/issues');
  expect(String(gh[1]!.body.body)).toContain('[Screen 1.png](https://github.com/AMXTH/ninthwindow-notes/blob/main/notes/');

  // once sent, the note links its file and keeps no copy on the phone
  await panel.getByRole('button', { name: /The total looks wrong/ }).click();
  await expect(panel.getByRole('link', { name: 'Screen 1.png' })).toHaveAttribute('href', /ninthwindow-notes\/blob\/main\/notes\//);
  const kept = await page.evaluate(() => new Promise<number>((resolve) => {
    const req = indexedDB.open('nw.devtools.files', 1);
    req.onsuccess = () => { const c = req.result.transaction('files').objectStore('files').count(); c.onsuccess = () => resolve(c.result); };
  }));
  expect(kept).toBe(0);
});

test('installs as NinthWindow Floor, with its own icon and scope', async ({ page, request }) => {
  await mockAuth(page);
  await page.goto('/floor/');
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  const manifest = await (await request.get(new URL(href!, page.url()).href)).json();
  expect(manifest).toMatchObject({ name: 'NinthWindow Floor', short_name: 'Floor', id: '/floor/', scope: '/floor/', start_url: '/floor/' });
  expect((await request.get('/floor/icons/icon-192.png')).ok()).toBe(true);
  await expect(page).toHaveTitle('NinthWindow Floor');
});

for (const size of [{ width: 360, height: 640 }, { width: 640, height: 360 }]) {
  test(`no sideways scroll at ${size.width}×${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    await mockAuth(page);
    await mockFunctions(page, FLOOR);
    await page.goto('/floor/');
    await expect(page.getByRole('button', { name: 'Sign in with your fingerprint' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await signIn(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  });
}
