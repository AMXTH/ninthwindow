import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { mockAuth, mockFunctions, mockMockupFiles, MOCKUP_FILES } from './mock.ts';

const ID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const ANN = { firstName: 'Ann', email: 'ann.with.a.long.address@example-company.com', phone: '+12125550100',
  orders: [{ id: ID, number: 1001, stage: 'complete', createdAt: '2026-12-01T00:00:00Z', erased: false, canErase: true }], drafts: [] };
const ORDER = {
  number: 1001, firstName: 'Ann', email: 'ann@example.com', phone: null, textsAgreedAt: null, plan: 'basic', stage: 'complete', paymentState: 'captured',
  feeCents: 1500, holdCents: 2400, totalCents: 3900, createdAt: '2026-12-01T00:00:00Z', approvedAt: null, deliveredAt: null, hostedUntil: null, appUrl: null,
  source: null, answers: { purpose: 'Water my plants' }, summary: [], links: [], photos: [`${MOCKUP_FILES}/o/shot-1.png?token=t`], missing: 0,
  briefs: [{ version: 1, createdAt: '2026-12-02T00:00:00Z', markdown: 'The plan', pdfUrl: `${MOCKUP_FILES}/o/brief.pdf?token=t` }], drafts: [], buildPlan: null,
  quote: null, rounds: [], builds: [],
};

test('Client data: from Orders, search, save a copy with the files inside, then delete', async ({ page }) => {
  const errors: string[] = []; // a request the CSP blocks shows here
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await mockAuth(page);
  await mockMockupFiles(page);
  let gone = false;
  const calls = await mockFunctions(page, {
    'owner-order': () => ({ json: { orders: [] } }),
    'owner-client': (b) => {
      const body = b as Record<string, unknown>;
      if (body.export) return { json: { orders: [ORDER], drafts: [] } };
      if (body.erase) { gone = true; return { json: { erased: true } }; }
      return { json: { clients: gone ? [] : [ANN] } };
    },
  });
  await page.goto('/floor/#orders');
  await page.getByRole('button', { name: 'Sign in with your fingerprint' }).click();
  await page.getByRole('link', { name: /Client data/ }).click();
  await expect(page.getByRole('heading', { name: 'Client data', level: 1 })).toBeVisible();
  await page.getByLabel('Email, name or order number').fill('ann@');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByRole('heading', { name: 'Ann' })).toBeVisible();
  // nothing runs off the side of the phone
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Get a copy' }).click()]);
  expect(file.suggestedFilename()).toMatch(/^ninthwindow-data-\d{4}-\d\d-\d\d\.html$/);
  const html = await readFile(await file.path(), 'utf8');
  expect(html).toContain('Water my plants');
  expect(html).toContain('src="data:image/svg+xml;base64,');
  expect(html).toContain('href="data:application/pdf;base64,');
  await expect(page.getByRole('status')).toContainText('Copy saved');

  await page.getByRole('button', { name: "Delete order 1001's data" }).click();
  const sheet = page.getByRole('dialog', { name: 'Delete the data on #1001?' });
  await expect(sheet.getByRole('button', { name: 'Delete for good' })).toBeDisabled();
  await sheet.getByLabel(/Type the order number/).fill('1001');
  await sheet.getByRole('button', { name: 'Delete for good' }).click();
  await expect(page.getByRole('status')).toContainText('The payment record stays');
  expect(calls.filter((c) => c.path === 'owner-client' && (c.body as { erase?: unknown }).erase).map((c) => c.body)).toEqual([{ erase: { orderId: ID, confirm: 1001 } }]);
  expect(errors).toEqual([]);
});
