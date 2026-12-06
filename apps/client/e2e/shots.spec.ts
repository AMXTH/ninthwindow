import { expect, test } from '@playwright/test';
import { mockBackend } from './mock.ts';

/**
 * Phone screenshots (390×844, scale 1) for visual review, saved to docs/spec/shots/. Off by default:
 * `SHOTS=1 npm run e2e -w apps/client -- shots`.
 */
test.skip(!process.env.SHOTS, 'screenshots only on request (SHOTS=1)');
test.use({ reducedMotion: 'reduce' });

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
