import { expect, test, type Page } from '@playwright/test';
import { mockAuth, mockFunctions, mockMockupFiles, MOCKUP } from './mock.ts';

// A phone set to Pacific time: the Floor still shows Eastern (ET), the business's time zone.
test.use({ timezoneId: 'America/Los_Angeles' });

const ID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const DRAFT_KEY = `nw-floor-brief-${ID}`;

const orderView = (o: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  order: {
    id: ID, number: 12, firstName: 'Maria', plan: 'two_weeks', stage: 'submitted', paymentState: 'held',
    feeCents: 1500, holdCents: 8400, holdExpiresAt: '2030-12-10T12:00:00Z', createdAt: '2026-12-08T10:00:00Z',
    dueAt: '2026-12-11T10:00:00Z', briefVersion: 0, briefChanges: 0, secondChanceUntil: null, ...o,
  },
  build: null, buildPlan: null, previewUrl: null, appSlug: null, buildDueAt: null, approvedAt: null, autoBuildHours: 6,
  summary: [
    { key: 'what', title: 'What it does', text: 'Tracks which plants need water.', flagged: false, note: '' },
    { key: 'look', title: 'How it looks', text: 'Green and calm.', flagged: true, note: 'Darker at night' },
  ],
  refLinks: [{ url: 'https://example.com/plants', note: 'like this list' }],
  photos: [],
  briefs: [],
  timeline: [{ kind: 'paid', at: '2026-12-08T10:00:00Z', text: 'Paid the brief fee' }],
  ...extra,
});

const CLAUDE_TEXT = [
  '# Order #12 · 2 weeks',
  '## What they asked for',
  '### What it does',
  'Tracks which plants need water.',
  '### How it looks',
  'Green and calm.',
  '> Client note: Darker at night',
  '## Links',
  '- https://example.com/plants — like this list',
  '## Photos',
  '0 photo(s): saved separately.',
].join('\n');

async function signIn(page: Page) {
  await page.getByRole('button', { name: 'Sign in with your fingerprint' }).click();
}
async function open(page: Page) {
  await page.goto(`/floor/#order-${ID}`);
  await signIn(page);
  await expect(page.getByRole('heading', { name: '#12 · Maria' })).toBeVisible();
}
/** Opens a fold-out section by its title, if it is closed (plan 3a-3 §7). */
async function unfold(page: Page, title: string) {
  const row = page.getByRole('button', { name: new RegExp(`^${title}\\b`) });
  if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
}

test('the order: belt, header, payment line, cards, links and timeline', async ({ page }) => {
  await mockAuth(page);
  const fns = await mockFunctions(page, { 'owner-order': () => ({ json: orderView() }) });
  await open(page);
  expect(fns.find((c) => c.path === 'owner-order')?.body).toEqual({ orderId: ID });
  await expect(page.getByRole('img', { name: 'Order progress: Submitted, step 1 of 5' })).toBeVisible();
  for (const t of ['What they asked for', 'Money', 'Timeline']) await unfold(page, t);
  await expect(page.getByTestId('payment')).toHaveText('$15 paid · $84 held · approve by Tue 10 Dec, 7:00 am ET');
  await expect(page.getByText('Client note: Darker at night')).toBeVisible();
  await expect(page.getByRole('link', { name: 'example.com/plants' })).toBeVisible();
  await expect(page.getByText('Paid the brief fee')).toBeVisible();
  // a submitted order can't be closed for the client (only at stage brief)
  await expect(page.getByRole('button', { name: 'Close for the client' })).toHaveCount(0);
});

test('Copy for Claude puts the order on the clipboard', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await mockAuth(page);
  await mockFunctions(page, { 'owner-order': () => ({ json: orderView() }) });
  await open(page);
  await unfold(page, 'What they asked for');
  await page.locator('[data-section=asked]').getByRole('button', { name: 'Copy for Claude' }).click();
  await expect(page.getByText('Copied. Paste it into the Claude app.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(CLAUDE_TEXT);
});

test('Contact client shows the email and phone only after the tap', async ({ page }) => {
  await mockAuth(page);
  const fns = await mockFunctions(page, {
    'owner-order': (b) => ({ json: (b as { reveal?: boolean }).reveal ? { ...orderView(), contact: { email: 'maria@example.test', phone: '+15555550123' } } : orderView() }),
  });
  await open(page);
  await expect(page.getByText('maria@example.test')).toHaveCount(0);
  await page.getByRole('button', { name: 'Contact client' }).click();
  await expect(page.getByRole('link', { name: 'Email maria@example.test' })).toHaveAttribute('href', 'mailto:maria@example.test');
  await expect(page.getByRole('link', { name: 'Call +15555550123' })).toHaveAttribute('href', 'tel:+15555550123');
  await expect(page.getByRole('link', { name: 'Text +15555550123' })).toHaveAttribute('href', 'sms:+15555550123');
  expect(fns.filter((c) => c.path === 'owner-order').map((c) => c.body)).toContainEqual({ orderId: ID, reveal: true });
});

test('Close for the client is a hold at stage brief, and says so if the order moved on', async ({ page }) => {
  await mockAuth(page);
  const fns = await mockFunctions(page, {
    'owner-order': () => ({ json: orderView({ stage: 'brief', briefVersion: 1 }) }),
    'owner-close': () => ({ status: 409, json: { error: 'wrong_stage' } }),
  });
  await open(page);
  await expect(page.getByText('Close this order? The hold is released and they keep the brief.')).toBeVisible();
  const hold = page.getByRole('button', { name: 'Close for the client' });
  await hold.focus();
  await page.keyboard.down('Enter');
  await expect.poll(() => fns.find((c) => c.path === 'owner-close')?.body).toEqual({ orderId: ID });
  await page.keyboard.up('Enter');
  await expect(page.getByRole('alert')).toHaveText("This order can't be closed now: it isn't waiting on the client's approval.");
});

test('the composer previews the Markdown and sends the first brief', async ({ page }) => {
  await mockAuth(page);
  let sent = false;
  const fns = await mockFunctions(page, {
    'owner-order': () => ({ json: orderView(sent ? { stage: 'brief', briefVersion: 1 } : {}) }),
    'owner-brief': () => { sent = true; return { json: { outcome: 'sent', version: 1, changes: 0, emailed: true, texted: false } }; },
  });
  await open(page);
  const box = page.getByRole('textbox', { name: /Brief text/ });
  await box.fill('### The plan\n\n- **Water** reminders');
  const preview = page.getByRole('region', { name: 'Preview' });
  await expect(preview.getByRole('heading', { name: 'The plan' })).toBeVisible();
  await expect(preview.locator('strong')).toHaveText('Water');
  await expect(page.getByText('35 / 60,000 characters')).toBeVisible();
  await page.getByRole('button', { name: 'Send brief' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Sent.' })).toHaveText('Sent. Emailed ✓ · Texted —');
  expect(fns.find((c) => c.path === 'owner-brief')?.body).toEqual({ orderId: ID, expectedVersion: 0, markdown: '### The plan\n\n- **Water** reminders' });
  // sent: the box keeps the sent text (the next update starts from it) and the order is reloaded at its new version
  await expect(box).toHaveValue('### The plan\n\n- **Water** reminders');
  expect(await page.evaluate((k) => localStorage.getItem(k), DRAFT_KEY)).toBe('### The plan\n\n- **Water** reminders');
  await expect(page.getByRole('button', { name: 'Send updated brief (uses 1 of 3)' })).toBeVisible();
});

test('Preview PDF asks for the PDF the send would make, says plain and why, and links it; nothing is sent', async ({ page }) => {
  await mockAuth(page);
  const fns = await mockFunctions(page, {
    'owner-order': () => ({ json: orderView() }),
    'owner-brief': () => ({ json: { pdfBase64: Buffer.from('%PDF-1.7\n%preview').toString('base64'), designed: false, plainWhy: 'old_plan' } }),
  });
  await open(page);
  await page.getByRole('textbox', { name: /Brief text/ }).fill('### The plan');
  await page.getByRole('button', { name: 'Preview PDF' }).click();
  await expect(page.locator('.fl-previewpdf p')).toHaveText("Preview: PLAIN PDF, because this isn't a $39 order (only those get the designed brief)");
  expect(fns.filter((c) => c.path === 'owner-brief').map((c) => c.body))
    .toEqual([{ orderId: ID, expectedVersion: 0, markdown: '### The plan', preview: true }]);
  const href = await page.getByRole('link', { name: 'Open preview PDF' }).getAttribute('href');
  expect(href).toMatch(/^blob:/);
  // the same blob saved (the CSP's connect-src keeps a page fetch off blob: URLs; a download is not a fetch)
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Save it' }).click()]);
  expect(download.suggestedFilename()).toBe('NinthWindow-brief-12-preview.pdf');
  const chunks: Buffer[] = [];
  for await (const c of (await download.createReadStream())!) chunks.push(c as Buffer);
  expect(Buffer.concat(chunks).toString()).toBe('%PDF-1.7\n%preview');
  // the brief is not sent: Send is still the first send
  await expect(page.getByRole('button', { name: 'Send brief' })).toBeVisible();
});

test('after the third change the button says so and asks first, then sends with force', async ({ page }) => {
  await mockAuth(page);
  const fns = await mockFunctions(page, {
    'owner-order': () => ({ json: orderView({ stage: 'brief', briefVersion: 4, briefChanges: 3 }) }),
    'owner-brief': () => ({ json: { outcome: 'updated', version: 5, changes: 3, emailed: true, texted: true } }),
  });
  await open(page);
  await page.getByRole('textbox', { name: /Brief text/ }).fill('A fix on my side.');
  await page.getByRole('button', { name: 'Send updated brief (beyond the 3 changes)' }).click();
  await expect(page.getByText('This is beyond the 3 changes.')).toBeVisible();
  expect(fns.filter((c) => c.path === 'owner-brief')).toHaveLength(0);
  await page.getByRole('button', { name: 'Send anyway' }).click();
  await expect(page.getByText('Sent. Emailed ✓ · Texted ✓')).toBeVisible();
  expect(fns.find((c) => c.path === 'owner-brief')?.body).toEqual({ orderId: ID, expectedVersion: 4, markdown: 'A fix on my side.', force: true });
});

test('a stale send says the brief changed elsewhere and reloads the order', async ({ page }) => {
  await mockAuth(page);
  let version = 0;
  const fns = await mockFunctions(page, {
    'owner-order': () => ({ json: orderView({ stage: version ? 'brief' : 'submitted', briefVersion: version }) }),
    'owner-brief': () => { version = 1; return { status: 409, json: { error: 'stale', version: 1 } }; },
  });
  await open(page);
  const loads = () => fns.filter((c) => c.path === 'owner-order').length;
  const before = loads();
  await page.getByRole('textbox', { name: /Brief text/ }).fill('My brief');
  await page.getByRole('button', { name: 'Send brief' }).click();
  await expect(page.getByRole('alert')).toHaveText('This brief changed on another device. Check it and send again.');
  await expect.poll(loads).toBeGreaterThan(before);
  await expect(page.getByRole('button', { name: 'Send updated brief (uses 1 of 3)' })).toBeVisible();
  // the draft is kept to check and send again
  await expect(page.getByRole('textbox', { name: /Brief text/ })).toHaveValue('My brief');
});

test('the draft survives a reload, and a sign-out (401) and sign-in in between', async ({ page }) => {
  await mockAuth(page);
  let status = 200;
  await mockFunctions(page, {
    'owner-order': () => ({ json: orderView() }),
    'owner-brief': () => ({ status, json: { error: 'signed_out' } }),
  });
  await open(page);
  const box = page.getByRole('textbox', { name: /Brief text/ });
  await box.fill('Half a brief');
  await page.reload();
  await expect(box).toHaveValue('Half a brief');

  status = 401;
  await page.getByRole('button', { name: 'Send brief' }).click();
  await expect(page.getByText('You were signed out. Sign in again.')).toBeVisible();
  await signIn(page);
  await expect(page).toHaveURL(new RegExp(`#order-${ID}$`));
  await expect(box).toHaveValue('Half a brief');
});

test('the PDF tab takes a PDF and sends it as base64', async ({ page }) => {
  await mockAuth(page);
  const fns = await mockFunctions(page, {
    'owner-order': () => ({ json: orderView() }),
    'owner-brief': () => ({ json: { outcome: 'sent', version: 1, changes: 0, emailed: true, texted: false } }),
  });
  await open(page);
  await page.getByRole('tab', { name: 'Upload PDF' }).click();
  const input = page.getByLabel('The brief as a PDF (at most 8 MB)');
  await expect(input).toHaveAttribute('accept', 'application/pdf');
  await input.setInputFiles({ name: 'brief.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') });
  await page.getByRole('button', { name: 'Send brief' }).click();
  await expect(page.getByText('Sent. Emailed ✓ · Texted —')).toBeVisible();
  expect(fns.find((c) => c.path === 'owner-brief')?.body).toEqual({ orderId: ID, expectedVersion: 0, pdfBase64: Buffer.from('%PDF-1.4 test').toString('base64') });
});

test('photos open full size, and Save photos downloads each one', async ({ page }) => {
  await mockAuth(page);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await page.route('https://sb.test/storage/**', (r) => r.fulfill({ status: 200, headers: { 'content-type': 'image/png', 'access-control-allow-origin': '*' }, body: png }));
  await mockFunctions(page, {
    'owner-order': () => ({ json: { ...orderView(), photos: [{ url: 'https://sb.test/storage/v1/object/sign/p1.png?token=a' }, { url: 'https://sb.test/storage/v1/object/sign/p2.png?token=b' }] } }),
  });
  await open(page);
  // the sign-in key swallows the ghost click at its spot for 600 ms, and photo 2 can land right there
  await page.waitForTimeout(700);
  await unfold(page, 'What they asked for');
  await page.getByRole('button', { name: 'Open photo 2 of 2' }).click();
  await expect(page.getByRole('dialog', { name: 'Photo 2 of 2' }).getByRole('img')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();

  const names: string[] = [];
  page.on('download', (d) => names.push(d.suggestedFilename()));
  await page.getByRole('button', { name: 'Save photos' }).click();
  await expect(page.getByText('Saved 2 photos.')).toBeVisible();
  await expect.poll(() => names.sort()).toEqual(['order-12-photo-1.jpg', 'order-12-photo-2.jpg']);
});

const APPROVED = { stage: 'approved', briefVersion: 1 };
const APPROVED_AT = '2026-12-09T15:00:00Z';
const BUILD = { id: 1, status: 'running', kind: 'build', startedBy: 'owner', previewUrl: null, startedAt: '2026-12-09T16:00:00Z', finishedAt: null, summary: null };

test('Build panel: with no plan, Build is disabled and says why', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, { 'owner-order': () => ({ json: orderView(APPROVED, { approvedAt: APPROVED_AT, buildDueAt: '2026-12-11T15:00:00Z' }) }) });
  await open(page);
  await expect(page.getByText('Build due Fri 11 Dec, 10:00 am ET')).toBeVisible();
  await expect(page.getByText('Auto-starts about Wed 9 Dec, 4:00 pm ET')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Build', exact: true })).toBeDisabled();
  await expect(page.getByText('Add a build plan first')).toBeVisible();
});

test('Build panel: Save plan then Build shows Building and Stop, and Stop goes back', async ({ page }) => {
  await mockAuth(page);
  let plan: string | null = null;
  let state: 'idle' | 'building' = 'idle';
  const fns = await mockFunctions(page, {
    'owner-order': () => ({ json: state === 'building'
      ? orderView({ ...APPROVED, stage: 'building' }, { approvedAt: APPROVED_AT, buildPlan: plan, build: BUILD })
      : orderView(APPROVED, { approvedAt: APPROVED_AT, buildPlan: plan }) }),
    'owner-build': (b) => {
      const a = (b as { action: string; text?: string }).action;
      if (a === 'plan') { plan = (b as { text: string }).text; return { json: { saved: true } }; }
      if (a === 'start') { state = 'building'; return { json: { stage: 'building', buildId: 1 } }; }
      state = 'idle'; return { json: { stage: 'approved', cancelled: true } };
    },
  });
  await open(page);
  await page.getByRole('textbox', { name: 'Build plan' }).fill('Make the plant list.');
  await page.getByRole('button', { name: 'Save plan' }).click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  expect(fns.find((c) => c.path === 'owner-build')?.body).toEqual({ orderId: ID, action: 'plan', text: 'Make the plant list.' });
  const build = page.getByRole('button', { name: 'Build', exact: true });
  await expect(build).toBeEnabled();
  await build.click();
  await expect(page.getByText('Building since Wed 9 Dec, 11:00 am ET · started by you')).toBeVisible();
  expect(fns.filter((c) => c.path === 'owner-build').map((c) => c.body)).toContainEqual({ orderId: ID, action: 'start' });
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByRole('button', { name: 'Build', exact: true })).toBeVisible();
  expect(fns.filter((c) => c.path === 'owner-build').map((c) => c.body)).toContainEqual({ orderId: ID, action: 'stop' });
});

test('Build panel: a testing order opens the preview in a new tab, and Send back asks for a note first', async ({ page }) => {
  await mockAuth(page);
  const fns = await mockFunctions(page, {
    'owner-order': () => ({ json: orderView({ stage: 'testing', briefVersion: 1 }, {
      buildPlan: 'Plan', previewUrl: 'https://preview.example.test/plants', build: { ...BUILD, status: 'succeeded', previewUrl: 'https://preview.example.test/plants', finishedAt: '2026-12-09T17:00:00Z' } }) }),
    'owner-build': () => ({ json: { stage: 'building', buildId: 1 } }),
  });
  await open(page);
  const link = page.getByRole('link', { name: 'Open preview' });
  await expect(link).toHaveAttribute('href', 'https://preview.example.test/plants');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(page.getByRole('button', { name: 'Deliver' })).toBeVisible(); // Deliver sits beside Send back at testing (Task 17)
  await page.getByRole('button', { name: 'Send back' }).click();
  await page.getByRole('textbox', { name: 'What should change?' }).fill('Make the header greener');
  await page.getByRole('button', { name: 'Build again' }).click();
  await expect.poll(() => fns.find((c) => c.path === 'owner-build')?.body).toEqual({ orderId: ID, action: 'start', note: 'Make the header greener' });
});

test('Build panel: a dispatch_failed answer shows its words, and a failed last build shows why', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, {
    'owner-order': () => ({ json: orderView(APPROVED, { approvedAt: APPROVED_AT, buildPlan: 'Plan',
      build: { ...BUILD, status: 'failed', summary: 'no_report', finishedAt: '2026-12-09T17:00:00Z' } }) }),
    'owner-build': () => ({ status: 502, json: { error: 'dispatch_failed' } }),
  });
  await open(page);
  await expect(page.getByText("Last build failed: the robot stopped answering")).toBeVisible();
  await page.getByRole('button', { name: 'Build', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The build robot' })).toHaveText("The build robot didn't start. Check the studio token in Settings → Key dates, then try again.");
});

test('Build panel: after a failed Send back the last good preview is still offered', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, { 'owner-order': () => ({ json: orderView({ stage: 'testing', briefVersion: 1 }, {
    buildPlan: 'Plan', previewUrl: 'https://preview.example.test/plants',
    build: { ...BUILD, status: 'failed', summary: 'failed in job: verify', finishedAt: '2026-12-09T17:00:00Z' } }) }) });
  await open(page);
  await expect(page.getByRole('link', { name: 'Open preview' })).toHaveAttribute('href', 'https://preview.example.test/plants');
  await expect(page.getByText('Last build failed: the tests failed')).toBeVisible();
});

test('Build panel: unsaved plan edits disable Build and Build again until the plan is saved', async ({ page }) => {
  await mockAuth(page);
  let plan = 'Plan one';
  let stage = 'approved';
  await mockFunctions(page, {
    'owner-order': () => ({ json: orderView({ stage, briefVersion: 1 }, { approvedAt: APPROVED_AT, buildPlan: plan, previewUrl: stage === 'testing' ? 'https://p.example.test' : null }) }),
    'owner-build': (b) => {
      if ((b as { action: string }).action === 'plan') { plan = (b as unknown as { text: string }).text; return { json: { saved: true } }; }
      return { json: { stage: 'building', buildId: 1 } };
    },
  });
  await open(page);
  const build = page.getByRole('button', { name: 'Build', exact: true });
  await expect(build).toBeEnabled();
  await page.getByRole('textbox', { name: 'Build plan' }).fill('Plan two');
  await expect(build).toBeDisabled();
  await expect(page.getByText('Save the plan first')).toBeVisible();
  await page.getByRole('button', { name: 'Save plan' }).click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await expect(build).toBeEnabled();
  await expect(page.getByText('Save the plan first')).toHaveCount(0);
});

test('Build panel: at testing, Build again also waits for an unsaved plan', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, { 'owner-order': () => ({ json: orderView({ stage: 'testing', briefVersion: 1 }, { buildPlan: 'Plan one', previewUrl: 'https://p.example.test' }) }) });
  await open(page);
  await page.getByRole('button', { name: 'Send back' }).click();
  await page.getByRole('textbox', { name: 'Build plan' }).fill('Plan two');
  await expect(page.getByRole('button', { name: 'Build again' })).toBeDisabled();
  await expect(page.getByText('Save the plan first')).toBeVisible();
});

test('Build panel: nothing scrolls sideways at 360×640', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await mockAuth(page);
  await mockFunctions(page, { 'owner-order': () => ({ json: orderView({ stage: 'testing', briefVersion: 1 }, {
    buildPlan: 'A very long plan line '.repeat(30),
    previewUrl: 'https://preview.example.test/a/very/long/path/that/keeps/going/and/going/and/going',
    build: { ...BUILD, status: 'succeeded', previewUrl: 'https://preview.example.test/a/very/long/path/that/keeps/going/and/going/and/going', finishedAt: '2026-12-09T17:00:00Z' } }) }) });
  await open(page);
  await page.getByRole('button', { name: 'Send back' }).click();
  await expect(page.getByRole('textbox', { name: 'What should change?' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});

const SCREENS = { floor: '#floor', orders: '#orders', order: `#order-${ID}`, settings: '#settings' };
for (const size of [{ width: 360, height: 640 }, { width: 640, height: 360 }]) {
  test(`no sideways scroll on any screen at ${size.width}×${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    await mockAuth(page);
    await mockFunctions(page, {
      'owner-floor': () => ({ json: {
        briefsOwed: 9, nextDue: { orderId: ID, number: 12, firstName: 'Maximiliana-Josephine', dueAt: new Date(Date.now() + 5 * 3_600_000).toISOString() },
        line: { submitted: 120, brief: 2, approved: 1, declined: 40 },
        needsYou: [{ id: 1, kind: 'stuck', orderId: ID, number: 12, title: 'Order stuck · #12 · thirty_days · hold_orphaned', createdAt: new Date().toISOString(), priority: 2 }],
        keys: [{ key: 'k', label: 'A rather long key renewal label here', expires: '2026-12-01', doc: '', daysLeft: -7 }],
      } }),
      'owner-order': (b) => ((b as { list?: boolean }).list
        ? { json: { orders: [{ id: ID, number: 12, firstName: 'Maximiliana-Josephine', plan: 'thirty_days', stage: 'brief', paymentState: 'hold_expired', nextDeadline: null }] } }
        : { json: { ...orderView({ stage: 'brief', briefVersion: 2, briefChanges: 1 }), refLinks: [{ url: 'https://example.com/a/very/long/path/that/keeps/going/and/going/and/going', note: 'note' }],
          briefs: [{ version: 1, markdown: 'x', pdfUrl: 'https://sb.test/b.pdf', counted: false, createdAt: '2026-12-08T11:00:00Z' }] } }),
      'owner-settings': () => ({ json: { smsEnabled: true, keyDates: [{ key: 'k', label: 'Stripe restricted key', expires: '2027-03-01', doc: 'https://docs.example/a/long/renewal/page' }], alertSounds: {}, briefHours: 72 } }),
    });
    await page.goto('/floor/');
    await signIn(page);
    for (const [name, hash] of Object.entries(SCREENS)) {
      await page.goto(`/floor/${hash}`);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.getByText('Loading…')).toHaveCount(0);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(over, name).toBe(0);
    }
  });
}

// Plan 3a-3 §7 (owner notes #34, #36): the sections fold, and what needs the owner is lit and open.
const fold = (page: Page, title: string) => page.getByRole('button', { name: new RegExp(`^${title}\\b`) });
const READY_DRAFT = { id: 7, n: 2, status: 'ready', fit: 'fits', fitNote: null, title: 'Plant Shelf', brief: 'A calm shelf.', buildPlan: 'Plan', ownerNote: null,
  createdAt: new Date(Date.now() - 600_000).toISOString() };

test('an order with a ready draft opens on The brief, lit; the other sections start closed', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await mockAuth(page);
  await mockFunctions(page, { 'owner-order': () => ({ json: orderView({ dueAt: '2030-12-20T10:00:00Z' }, {
    drafts: [READY_DRAFT], addPreview: true, sketches: [], sketchUrl: null, previewRefund: null }) }) });
  await open(page);
  await expect(fold(page, 'The brief')).toHaveAttribute('aria-expanded', 'true');
  await expect(fold(page, 'The brief')).toContainText('needs you');
  await expect(page.getByRole('textbox', { name: /Brief text/ })).toBeVisible();
  // Clickable preview is lit too, but only the first one that needs the owner opens by itself
  await expect(fold(page, 'Clickable preview')).toHaveAttribute('aria-expanded', 'false');
  await expect(fold(page, 'Clickable preview')).toContainText('needs you');
  for (const t of ['What they asked for', 'Money', 'Timeline']) await expect(fold(page, t)).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('Client note: Darker at night')).toBeHidden();
  // tap to open, tap again to close
  await fold(page, 'What they asked for').click();
  await expect(page.getByText('Client note: Darker at night')).toBeVisible();
  await fold(page, 'What they asked for').click();
  await expect(page.getByText('Client note: Darker at night')).toBeHidden();
  // the header stays: number, name, plan, stage, belt
  await expect(page.getByRole('img', { name: /Order progress/ })).toBeVisible();
  // the open state is kept on this phone until the stage changes
  await fold(page, 'Timeline').click();
  await page.reload();
  await expect(fold(page, 'Timeline')).toHaveAttribute('aria-expanded', 'true');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});

test('Rounds stays closed on a delivered order with no rounds (#36), and opens itself when a round waits', async ({ page }) => {
  await mockAuth(page);
  let rounds: unknown[] = [];
  await mockFunctions(page, { 'owner-order': () => ({ json: orderView({ stage: 'delivered', paymentState: 'captured', briefVersion: 1 }, {
    previewUrl: 'https://p.example.test', appSlug: 'nw-abcdefghij', rounds, roundsLeft: { left: 12, perDay: false, open: true, reason: null }, handover: null }) }) });
  await open(page);
  await expect(fold(page, 'Rounds')).toHaveAttribute('aria-expanded', 'false');
  await expect(fold(page, 'Rounds')).not.toContainText('needs you');
  rounds = [{ id: 1, number: 1, status: 'queued', sentAt: '2026-12-09T15:00:00Z', dueAt: null, deliveredAt: null, rawWords: null, notes: [] }];
  await page.reload();
  await expect(fold(page, 'Rounds')).toHaveAttribute('aria-expanded', 'true');
  await expect(fold(page, 'Rounds')).toContainText('needs you');
});

// Plan 3a-3 Task 9: Claude's drafts in the brief box.
const DRAFT_2 = { ...READY_DRAFT, n: 2, fit: 'trimmed', fitNote: 'sharing lists with friends needs a server, so it moved to “Later, if you want it”.',
  brief: '### Plant Shelf\n\nA calm shelf of your plants.', buildPlan: 'Screens (3): Today, Shelf, Plant', ownerNote: 'simpler, 3 screens' };
const sentAt = (body: unknown) => body as Record<string, unknown>;

test('a ready draft fills the brief and the build plan; Send brief carries draftId and buildPlan', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await mockAuth(page);
  const fns = await mockFunctions(page, {
    'owner-order': () => ({ json: orderView({}, { drafts: [DRAFT_2] }) }),
    'owner-brief': () => ({ json: { outcome: 'sent', version: 1, changes: 0, emailed: true, texted: true, planSaved: true } }),
  });
  await open(page);
  await expect(page.getByText(/^Draft 2 · written .+ ET · from your note “simpler, 3 screens”$/)).toBeVisible();
  await expect(page.getByText('Trimmed:')).toBeVisible();
  await expect(page.getByRole('textbox', { name: /Brief text/ })).toHaveValue(DRAFT_2.brief);
  await expect(page.getByRole('textbox', { name: /Build plan \(only you/ })).toHaveValue(DRAFT_2.buildPlan);
  await expect(page.getByRole('button', { name: 'Use draft' })).toHaveCount(0);
  for (const name of ['Redraft…', 'Copy for Claude', 'Send brief']) {
    const b = page.locator('.fl-brief').getByRole('button', { name });
    const box = (await b.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await page.getByRole('textbox', { name: /Build plan \(only you/ }).fill('Screens (2): Today, Plant');
  await page.getByRole('button', { name: 'Send brief' }).click();
  await expect(page.getByText('Sent. Emailed ✓ · Texted ✓')).toBeVisible();
  expect(fns.find((c) => c.path === 'owner-brief')?.body).toEqual({
    orderId: ID, expectedVersion: 0, markdown: DRAFT_2.brief, draftId: 7, buildPlan: 'Screens (2): Today, Plant',
  });
});

// Brief mockups (M6): the draft's mockup on the brief card.
test('the mockup: Making the mockup…, then Mockup ready with phone thumbnails and the designed PDF; Goes out as says designed or plain', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await mockAuth(page);
  const asked = await mockMockupFiles(page);
  let mockup: unknown = MOCKUP.running;
  await mockFunctions(page, { 'owner-order': () => ({ json: orderView({ plan: 'basic' }, { drafts: [{ ...DRAFT_2, mockup }] }) }) });
  await page.clock.install();
  await open(page);
  await expect(page.getByText('Making the mockup…')).toBeVisible();
  mockup = MOCKUP.ready;
  await page.clock.runFor(15_000); // the order screen looks again while the mockup is made
  await expect(page.getByText('Mockup ready')).toBeVisible();
  const shots = page.locator('.fl-mockup__shots a');
  await expect(shots).toHaveCount(2);
  await expect(page.getByRole('link', { name: 'Today' })).toHaveAttribute('href', MOCKUP.ready.shots[0]);
  await expect(page.getByRole('img', { name: 'Shelf' })).toHaveAttribute('loading', 'lazy');
  for (const i of [0, 1]) {
    const b = (await shots.nth(i).boundingBox())!;
    expect(b.width).toBeGreaterThanOrEqual(44);
    expect(b.height).toBeGreaterThan(b.width * 2); // phone-shaped
  }
  const pdf = page.getByRole('link', { name: 'Open designed PDF' });
  await expect(pdf).toHaveAttribute('href', MOCKUP.ready.pdfUrl);
  await expect(pdf).toHaveAttribute('target', '_blank');
  expect((await pdf.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.getByRole('img', { name: 'Today' }).scrollIntoViewIfNeeded();
  await expect.poll(() => asked.filter((p) => p.endsWith('.png')).length).toBeGreaterThan(0);
  const goesOut = page.locator('.fl-goesout');
  await expect(goesOut).toHaveText('Goes out as: Designed brief ✓');
  await page.getByRole('textbox', { name: /Brief text/ }).fill(`${DRAFT_2.brief}\n\nOne more line.`);
  await expect(goesOut).toHaveText("Goes out as: PLAIN PDF, because you changed the brief's words (the designed pages would show the old ones)");
  await page.getByRole('textbox', { name: /Brief text/ }).fill(DRAFT_2.brief);
  await expect(goesOut).toHaveText('Goes out as: Designed brief ✓');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});

test('Mockup failed: Try the mockup again asks owner-order, then shows Making the mockup…', async ({ page }) => {
  await mockAuth(page);
  let mockup: unknown = MOCKUP.failed;
  const fns = await mockFunctions(page, {
    'owner-order': (body) => {
      if (sentAt(body).action === 'mockup') {
        mockup = MOCKUP.running;
        return { json: { buildId: 3, draftId: 7 } };
      }
      return { json: orderView({ plan: 'basic' }, { drafts: [{ ...DRAFT_2, mockup }] }) };
    },
  });
  await open(page);
  await expect(page.getByText('Mockup failed')).toBeVisible();
  const retry = page.getByRole('button', { name: 'Try the mockup again' });
  expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await retry.click();
  await expect(page.getByText('Making the mockup…')).toBeVisible();
  expect(fns.find((c) => sentAt(c.body)?.action === 'mockup')?.body).toEqual({ orderId: ID, action: 'mockup' });
  await expect(page.getByRole('button', { name: 'Try the mockup again' })).toHaveCount(0);
});

test('text already on the phone stays; Use draft swaps the draft in', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, { 'owner-order': () => ({ json: orderView({}, { drafts: [DRAFT_2] }) }) });
  await page.addInitScript(([k]) => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem(k!, 'My own words'); sessionStorage.setItem('seeded', '1'); } }, [DRAFT_KEY]);
  await open(page);
  const box = page.getByRole('textbox', { name: /Brief text/ });
  await expect(box).toHaveValue('My own words');
  await page.getByRole('button', { name: 'Use draft' }).click();
  await expect(box).toHaveValue(DRAFT_2.brief);
  await expect(page.getByRole('textbox', { name: /Build plan \(only you/ })).toHaveValue(DRAFT_2.buildPlan);
  await expect(page.getByRole('button', { name: 'Use draft' })).toHaveCount(0);
});

test('Redraft… sends the note, shows Redrafting… and refreshes the box when the new draft is ready', async ({ page }) => {
  await mockAuth(page);
  const DRAFT_1 = { ...READY_DRAFT, n: 1 };
  let drafts: unknown[] = [DRAFT_1];
  let loadsSinceAsk = -1;
  const fns = await mockFunctions(page, {
    'owner-order': (body) => {
      if (sentAt(body).action === 'redraft') {
        loadsSinceAsk = 0;
        return { json: { draftId: 8 } };
      }
      if (loadsSinceAsk >= 0 && ++loadsSinceAsk >= 2) drafts = [{ ...DRAFT_2, id: 8, ownerNote: 'simpler' }, DRAFT_1];
      else if (loadsSinceAsk >= 0) drafts = [{ ...READY_DRAFT, id: 8, n: 2, status: 'queued', brief: null, buildPlan: null, ownerNote: 'simpler' }, DRAFT_1];
      return { json: orderView({}, { drafts }) };
    },
  });
  await open(page);
  await expect(page.getByRole('textbox', { name: /Brief text/ })).toHaveValue('A calm shelf.');
  await page.getByRole('button', { name: 'Redraft…' }).click();
  await page.getByRole('textbox', { name: /What should change/ }).fill('simpler');
  await page.getByRole('button', { name: 'Redraft', exact: true }).click();
  await expect(page.getByText('Redrafting…')).toBeVisible();
  expect(fns.find((c) => sentAt(c.body)?.action === 'redraft')?.body).toEqual({ orderId: ID, action: 'redraft', note: 'simpler' });
  // the 10 s look-again brings draft 2, and the unedited draft 1 in the box gives way to it
  await expect(page.getByRole('textbox', { name: /Brief text/ })).toHaveValue(DRAFT_2.brief, { timeout: 15_000 });
  await expect(page.getByText('Redrafting…')).toHaveCount(0);
  await expect(page.getByText(/^Draft 2 · written/)).toBeVisible();
  // draft 1 is still there, under All drafts (2026-12-19)
  await expect(page.getByText('All drafts (1 not in the box)')).toBeVisible();
});

test('a preview order with no sketch asks "Send without the preview?" before sending', async ({ page }) => {
  await mockAuth(page);
  const fns = await mockFunctions(page, {
    'owner-order': () => ({ json: orderView({}, { drafts: [READY_DRAFT], addPreview: true, sketches: [], sketchUrl: null, previewRefund: null }) }),
    'owner-brief': (body) => (sentAt(body).withoutPreview
      ? { json: { outcome: 'sent', version: 1, changes: 0, emailed: true, texted: false, planSaved: false } }
      : { status: 409, json: { error: 'no_preview' } }),
  });
  await open(page);
  await page.getByRole('button', { name: 'Send brief' }).click();
  const confirm = page.getByRole('group', { name: 'Confirm' });
  await expect(confirm.getByText('Send without the preview?', { exact: true })).toBeVisible();
  await confirm.getByRole('button', { name: 'Send anyway' }).click();
  await expect(page.getByText("Sent. Emailed ✓ · Texted —. The build plan wasn't saved. It's still in the box; send again or try later.")).toBeVisible();
  const sends = fns.filter((c) => c.path === 'owner-brief').map((c) => sentAt(c.body));
  expect(sends.map((b) => b.withoutPreview)).toEqual([undefined, true]);
  expect(sends[1]).toMatchObject({ draftId: 7, buildPlan: 'Plan' });
});

test('a failed draft says to write it in the Claude app, with Copy for Claude and no Redraft', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, { 'owner-order': () => ({ json: orderView({}, { drafts: [{ ...READY_DRAFT, status: 'failed', brief: null, buildPlan: null }] }) }) });
  await open(page);
  await unfold(page, 'The brief');
  await expect(page.getByText('Draft failed: write it in the Claude app')).toBeVisible();
  await expect(page.locator('.fl-brief').getByRole('button', { name: 'Copy for Claude' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Redraft…' })).toHaveCount(0);
});

// Plan 3a-3 Task 10: the Clickable preview panel and Use as example.
const SHOT_DIR = process.env.TASK10_SHOTS;
const SKETCH_URL = 'https://sketch.nw-7k2q9xw4fd.pages.dev';

test('Clickable preview: Make preview sends the brief box plan; a ready sketch shows its link and Make again…', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await mockAuth(page);
  let sketches: { id: number; status: string; createdAt: string }[] = [];
  const fns = await mockFunctions(page, {
    'owner-order': () => ({ json: orderView({ stage: 'brief', briefVersion: 1, dueAt: '2030-12-20T10:00:00Z' }, {
      buildPlan: 'Screens (3): Today, Shelf, Plant', addPreview: true, sketches, sketchUrl: sketches[0]?.status === 'ok' ? SKETCH_URL : null,
      previewRefund: null, drafts: [{ ...READY_DRAFT, createdAt: '2026-12-12T01:00:00Z' }],
      briefs: [{ version: 1, markdown: '# Plan', pdfUrl: 'https://pdf.example.test/1', counted: false, createdAt: '2026-12-13T02:58:00Z', draftId: 7, example: true }],
    }) }),
    'owner-build': () => {
      sketches = [{ id: 4, status: 'ok', createdAt: new Date(Date.now() - 60_000).toISOString() }];
      return { json: { buildId: 4 } };
    },
  });
  await open(page);
  await unfold(page, 'Clickable preview');
  await expect(fold(page, 'Clickable preview')).toContainText('after the brief');
  const make = page.getByRole('button', { name: 'Make preview' });
  expect((await make.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await make.click();
  await expect(page.locator('.fl-sketch').getByText('Sketch 1 ready')).toBeVisible();
  expect(fns.find((c) => c.path === 'owner-build')?.body).toEqual({ orderId: ID, action: 'sketch', plan: 'Screens (3): Today, Shelf, Plant' });
  await expect(page.getByRole('link', { name: 'sketch.nw-7k2q9xw4fd.pages.dev' })).toHaveAttribute('href', SKETCH_URL);
  await expect(page.getByText('It goes out with Send brief. 2 more sketches allowed.')).toBeVisible();
  const again = page.getByRole('button', { name: 'Make again…' });
  expect((await again.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // Briefs sent: the example switch, on, with the reminder
  await unfold(page, 'Briefs sent');
  const sw = page.getByRole('switch', { name: 'Use as example' });
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText('Claude reads your 3 latest examples on every new draft. Check it has no contact details.')).toBeVisible();
  await expect(page.getByText('from Draft 2 · the client sees this')).toBeVisible();
  expect((await sw.boundingBox())!.height).toBeGreaterThanOrEqual(36);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  if (SHOT_DIR) {
    await fold(page, 'The brief').click();
    await page.evaluate(() => document.querySelector('[data-section="preview"]')!.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: `${SHOT_DIR}/task-10-preview-360.png` });
    await page.evaluate(() => document.querySelector('[data-section="sent"]')!.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: `${SHOT_DIR}/task-10-sent-360.png` });
  }
  // Make again… asks for a note
  await again.click();
  await page.getByRole('textbox', { name: 'What should change?' }).fill('bigger buttons');
  await page.getByRole('button', { name: 'Make again', exact: true }).click();
  await expect.poll(() => fns.filter((c) => c.path === 'owner-build').length).toBe(2);
  expect(fns.filter((c) => c.path === 'owner-build')[1]!.body).toMatchObject({ action: 'sketch', note: 'bigger buttons' });
});

test('Clickable preview: nothing scrolls sideways at 640×360', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 360 });
  await mockAuth(page);
  await mockFunctions(page, { 'owner-order': () => ({ json: orderView({}, {
    buildPlan: 'Plan', addPreview: true, sketches: [{ id: 4, status: 'running', createdAt: new Date().toISOString() }], sketchUrl: null, previewRefund: null }) }) });
  await open(page);
  await unfold(page, 'Clickable preview');
  await expect(page.locator('.fl-sketch').getByText('Making sketch 1…')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});

// The halfway check (0038): the owner sends a preview and the plan for the rest, then delivers the finished app.
const P2_JOB = {
  kind: 'full', items: ['Sign-in, synced across devices'], hours: 12, claudeCents: 3000, hostingCents: 0, totalCents: 34900, halfCents: 17500,
  lines: ['Build, first 5 hours: $150.00', 'Total: $349.00 (half to start, half at the halfway check)'], eta: '2026-12-19',
  firstPaidAt: '2026-12-10T15:00:00Z', secondPaidAt: null, halfway: null, appUrl: null, deliveredAt: null, stoppedAt: null,
  stoppedFrom: null,
};
const P2_SETTINGS = { rateCents: 2500, marginPct: 5, baseCents: 15000, baseHours: 5, recBaseCents: 7500, recBaseHours: 3, paused: false, slots: 2, busy: 1 };
/**
 * The fingerprint key acts on pointerdown and guards against its ghost click for 600 ms of page time. In this headless
 * run page time barely moves (performance.now advanced ~160 ms over seconds), so a later tap landing where the sign-in
 * key was can be eaten as that ghost. A click elsewhere first stands the guard down, as a real tap elsewhere would.
 */
const standDownGhostGuard = (page: Page) =>
  page.evaluate(() => document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 0, clientY: 0 })));

test('Full build: in progress, Send the halfway check posts the preview and both lists; no sideways scroll at 360×640', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await mockAuth(page);
  let state = 'in_progress';
  const fns = await mockFunctions(page, {
    'owner-order': (b) => {
      if ((b as { action?: string }).action === 'path2_halfway') {
        state = 'awaiting_second';
        return { json: { state, emailed: true } };
      }
      return { json: orderView({ plan: 'basic', stage: 'full_build', paymentState: 'released', briefVersion: 1 }, {
        path2: { ...P2_JOB, state, ...(state === 'awaiting_second'
          ? { halfway: { previewUrl: 'https://preview.example.com/b1', done: ['Home screen', 'Log a plant'], left: ['Reminders'], at: '2026-12-12T15:00:00Z' } }
          : {}) },
        path2Settings: P2_SETTINGS,
      }) };
    },
  });
  await open(page);
  await standDownGhostGuard(page);
  await unfold(page, 'Full build');
  await expect(page.getByRole('button', { name: 'Ready: ask for the second half' })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Preview link (https)' }).fill('https://preview.example.com/b1');
  await page.getByRole('textbox', { name: /^Built so far/ }).fill('Home screen\nLog a plant');
  await page.getByRole('textbox', { name: /^Still to build/ }).fill('Reminders');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await page.getByRole('button', { name: 'Send the halfway check' }).click();
  await expect(page.getByText('Halfway check sent. The client was emailed the preview and the link to pay the second half.')).toBeVisible();
  expect(fns.find((c) => (c.body as { action?: string } | null)?.action === 'path2_halfway')?.body).toEqual({
    orderId: ID, action: 'path2_halfway', previewUrl: 'https://preview.example.com/b1', done: 'Home screen\nLog a plant', left: 'Reminders',
  });
  await expect(page.getByText('Halfway check sent: waiting on the second half').first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open the halfway preview' })).toHaveAttribute('href', 'https://preview.example.com/b1');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});

test('Full build: finishing shows Deliver the finished app; stopped says to send the client what is built so far', async ({ page }) => {
  await mockAuth(page);
  let state = 'finishing';
  await mockFunctions(page, {
    'owner-order': () => ({ json: orderView({ plan: 'basic', stage: state === 'stopped' ? 'complete' : 'full_build', paymentState: 'released', briefVersion: 1 }, {
      path2: { ...P2_JOB, state, secondPaidAt: '2026-12-12T15:00:00Z', stoppedFrom: state === 'stopped' ? 'finishing' : null },
      path2Settings: P2_SETTINGS,
    }) }),
  });
  await open(page);
  await unfold(page, 'Full build');
  await expect(page.getByRole('textbox', { name: 'App link (https)' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Deliver the finished app' })).toBeVisible();
  state = 'stopped';
  await page.reload();
  await expect(page.getByRole('heading', { name: '#12 · Maria' })).toBeVisible();
  await unfold(page, 'Full build');
  await expect(page.getByText("Client stopped the build while finishing — send them what's built so far").first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Deliver the finished app' })).toHaveCount(0);
});
