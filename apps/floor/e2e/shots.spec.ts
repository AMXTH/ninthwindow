import { expect, test, type Page } from '@playwright/test';
import { mockAuth, mockFunctions, mockMockupFiles, MOCKUP } from './mock.ts';

/**
 * Phone screenshots (390×844, scale 2) of the Floor for the owner, saved to docs/spec/shots/. Off by default:
 * `SHOTS=1 npm run e2e -w apps/floor -- shots`.
 */
test.skip(!process.env.SHOTS, 'screenshots only on request (SHOTS=1)');
test.use({ deviceScaleFactor: 2 });

const out = (name: string) => `../../docs/spec/shots/plan2-${name}.png`;
const ID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const inH = (h: number) => new Date(Date.now() + h * 3_600_000 - 60_000).toISOString();
const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

/** The whole page in one shot: the viewport grows to fit, so the sticky bottom bar sits at the foot, not mid-page. */
async function shoot(page: Page, name: string) {
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: 390, height: Math.max(844, height) });
  await page.screenshot({ path: out(name) });
}

async function signIn(page: Page, hash: string) {
  await page.goto(`/floor/${hash}`);
  await page.getByRole('button', { name: 'Sign in with your fingerprint' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByText('Loading…')).toHaveCount(0);
}

test('floor', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, {
    'owner-floor': () => ({ json: {
      briefsOwed: 3, nextDue: { orderId: ID, number: 14, firstName: 'Maria', dueAt: inH(19) },
      line: { submitted: 3, brief: 2, approved: 1, declined: 1 },
      needsYou: [
        { id: 3, kind: 'refund_needed', orderId: ID, number: 11, title: 'Refund needed · #11 · starter', createdAt: ago(3), priority: 2 },
        { id: 2, kind: 'brief_due', orderId: ID, number: 14, title: 'Brief due · #14 · two_weeks', createdAt: ago(1), priority: 1 },
        { id: 1, kind: 'new_order', orderId: ID, number: 16, title: 'New order #16 · thirty_days', createdAt: ago(0.2), priority: 0 },
      ],
      keys: [{ key: 'stripe', label: 'Stripe restricted key', expires: '2026-12-11', doc: '', daysLeft: 3 }],
    } }),
    'owner-order': () => ({ json: { orders: [
      { id: '1', nextDeadline: { kind: 'brief_due', at: inH(19) } }, { id: '2', nextDeadline: { kind: 'brief_due', at: inH(40) } },
      { id: '3', nextDeadline: { kind: 'brief_due', at: inH(6) } },
    ] } }),
  });
  await signIn(page, '#floor');
  await shoot(page, 'floor');
});

test('order', async ({ page }) => {
  await mockAuth(page);
  await page.addInitScript((id) => localStorage.setItem(`nw-floor-brief-${id}`,
    '### Plant Shelf\n\nA calm list of your plants and when each needs water.\n\n- **Today**: what to water now\n- **Shelf**: every plant, with a photo\n- Reminders at 8 am'), ID);
  await mockFunctions(page, {
    'owner-order': () => ({ json: {
      order: {
        id: ID, number: 14, firstName: 'Maria', plan: 'two_weeks', stage: 'submitted', paymentState: 'held', feeCents: 1500, holdCents: 8400,
        holdExpiresAt: inH(24 * 6), createdAt: ago(53), dueAt: inH(19), briefVersion: 0, briefChanges: 0, secondChanceUntil: null,
      },
      summary: [
        { key: 'what', title: 'What it does', text: 'Keeps track of my plants and tells me which ones need water today.', flagged: false, note: '' },
        { key: 'look', title: 'How it looks', text: 'Soft greens, big photos of each plant.', flagged: true, note: 'Darker at night, please' },
      ],
      refLinks: [{ url: 'https://example.com/plant-journal', note: 'like this list' }],
      photos: [],
      briefs: [],
      timeline: [
        { kind: 'paid', at: ago(53), text: 'Brief fee paid' }, { kind: 'held', at: ago(53), text: 'Card hold placed' },
      ],
    } }),
  });
  await signIn(page, `#order-${ID}`);
  await shoot(page, 'order');
});

test('settings', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, {
    'owner-settings': () => ({ json: {
      smsEnabled: false, briefHours: 72, alertSounds: { stuck: 'siren', new_order: 'cashregister' },
      keyDates: [{ key: 'stripe', label: 'Stripe restricted key', expires: '2027-03-01', doc: 'https://docs.example/renew-stripe' }],
    } }),
  });
  await signIn(page, '#settings');
  await shoot(page, 'settings');
});

const build = (o: Record<string, unknown>) => ({ id: 1, status: 'running', kind: 'build', startedBy: 'auto', previewUrl: null, startedAt: ago(2), finishedAt: null, summary: null, ...o });
const buildOrder = (stage: string, extra: Record<string, unknown>) => ({
  order: {
    id: ID, number: 14, firstName: 'Maria', plan: 'two_weeks', stage, paymentState: 'held', feeCents: 1500, holdCents: 8400,
    holdExpiresAt: inH(24 * 5), createdAt: ago(80), dueAt: inH(19), briefVersion: 1, briefChanges: 0, secondChanceUntil: null,
  },
  summary: [{ key: 'what', title: 'What it does', text: 'Keeps track of my plants.', flagged: false, note: '' }],
  refLinks: [], photos: [], briefs: [],
  timeline: [{ kind: 'paid', at: ago(80), text: 'Brief fee paid' }],
  buildPlan: '### Plant Shelf\n\nA calm list of plants and when each needs water.', appSlug: 'plant-shelf', buildDueAt: inH(40), approvedAt: ago(5), autoBuildHours: 6,
  build: null, ...extra,
});

test('order building', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, { 'owner-order': () => ({ json: buildOrder('building', { build: build({}) }) }) });
  await signIn(page, `#order-${ID}`);
  await shoot(page, 'order-building');
});

test('order testing', async ({ page }) => {
  await mockAuth(page);
  await mockFunctions(page, { 'owner-order': () => ({ json: buildOrder('testing', { previewUrl: 'https://plant-shelf.preview.example.test',
    build: build({ status: 'succeeded', previewUrl: 'https://plant-shelf.preview.example.test', finishedAt: ago(0.5), summary: 'Built the plant list.' }) }) }) });
  await signIn(page, `#order-${ID}`);
  await shoot(page, 'order-testing');
});

test('order mockup', async ({ page }) => {
  await mockAuth(page);
  await mockMockupFiles(page);
  const brief = '### Plant Shelf\n\nA calm list of your plants and when each needs water.\n\n- **Today**: what to water now\n- **Shelf**: every plant';
  await mockFunctions(page, { 'owner-order': () => ({ json: {
    ...buildOrder('submitted', { buildPlan: null, appSlug: null, approvedAt: null, buildDueAt: null }),
    order: { ...buildOrder('submitted', {}).order, plan: 'basic', briefVersion: 0 },
    drafts: [{ id: 7, n: 1, status: 'ready', fit: 'fits', fitNote: null, title: 'Plant Shelf', brief, buildPlan: 'Screens (2): Today, Shelf',
      ownerNote: null, createdAt: ago(1), estimateHours: 6, suggestions: [], mockup: MOCKUP.ready }],
    addPreview: false, sketches: [], sketchUrl: null, previewRefund: null,
  } }) });
  await signIn(page, `#order-${ID}`);
  await expect(page.getByText('Mockup ready')).toBeVisible();
  for (const img of await page.locator('.fl-mockup__shots img').all()) {
    await img.scrollIntoViewIfNeeded();
    await expect.poll(() => img.evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await shoot(page, 'order-mockup');
});
