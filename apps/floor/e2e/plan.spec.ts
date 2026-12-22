import { expect, test, type Page } from '@playwright/test';
import { mockAuth, mockFunctions } from './mock.ts';

const PLAN = {
  asOf: '2026-12-21T12:00:00Z', faces: ['Foundation', 'Factory', 'Growth'],
  windows: Array.from({ length: 9 }, (_, i) => ({
    id: `w${i + 1}`, name: `Window ${i + 1}`, sub: 'A line about it', stand: 'Where it stands, in a sentence or two that wraps on a phone.',
    gadgets: i ? [] : [{ kind: 'chain', title: 'Dominoes', rows: [[{ item: 's1a', label: 'First' }, { item: 's1b', label: 'Second' }]] },
      { kind: 'bars', title: 'Runs', bars: Array.from({ length: 14 }, (_, k) => ({ label: String(k + 6), good: k + 1, bad: 2 })), legend: { good: 'Worked', bad: 'Failed' } },
      { kind: 'stops', title: 'Journey', stops: Array.from({ length: 9 }, (_, k) => ({ name: `Stop ${k + 1}`, text: 'What happens' })) }],
    items: [{ id: `s${i + 1}a`, title: `Step A of window ${i + 1}`, state: i % 2 ? 'd' : 'o', minutes: 10 }, { id: `s${i + 1}b`, title: `Step B of window ${i + 1}`, state: 'o', needs: [`s${i + 1}a`] }],
  })),
};
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, PUT, OPTIONS' };

/** The private notes repo, with the plan in it. */
async function mockHub(page: Page) {
  const files = new Map([['plan/plan.json', JSON.stringify(PLAN)]]);
  await page.route('https://api.github.com/**', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const path = new URL(req.url()).pathname.split('/contents/')[1];
    const reply = (status: number, b: unknown) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(b) });
    if (!path) return reply(200, {});
    if (req.method() === 'PUT') { files.set(path, Buffer.from((req.postDataJSON() as { content: string }).content, 'base64').toString()); return reply(201, {}); }
    return files.has(path) ? reply(200, { content: Buffer.from(files.get(path)!).toString('base64'), sha: 'x' }) : reply(404, {});
  });
  return files;
}
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test('Plan: sync brings the plan in, a step is ticked, a note is kept, tidied and sent', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(() => localStorage.setItem('nw.devtools.token', JSON.stringify({ state: { token: 'tok' }, version: 0 })));
  await mockAuth(page);
  const files = await mockHub(page);
  const all = { plan: null as unknown, updatedAt: null, ticks: {} as Record<string, string>, notes: [], dates: [] };
  const calls = await mockFunctions(page, {
    'owner-floor': () => ({ json: { briefsOwed: 0, nextDue: null, line: {}, needsYou: [], keys: [] } }),
    'owner-plan': (b) => {
      const body = b as { plan?: unknown; tick?: { item: string; state: string }; tidy?: unknown } | null;
      if (!body) return { json: all };
      if (body.plan) all.plan = body.plan;
      if (body.tick) all.ticks[body.tick.item] = body.tick.state;
      return { json: body.tidy ? { title: 'Bank fees', points: ['Ask about fees'], asks: ['Which bank?'] } : { ok: true } };
    },
  });
  await page.goto('/floor/#plan');
  await page.getByRole('button', { name: 'Sign in with your fingerprint' }).click();
  await page.getByRole('button', { name: 'Sync' }).click();
  await expect(page.getByRole('heading', { name: 'Window 1', exact: true })).toBeVisible();
  // the plan shows first; the progress file is written just after
  await expect.poll(() => JSON.parse(files.get('plan/progress.json') ?? 'null') as unknown).toMatchObject({ planAsOf: PLAN.asOf, ticks: {} });
  await fits(page);

  // the deck and the cube move together
  await page.getByRole('button', { name: 'Show Window 5' }).click();
  await expect(page.getByText('Window 5, Factory side')).toBeVisible();
  await page.goto('/floor/#plan-w-w1');
  await fits(page);
  await page.getByRole('button', { name: 'Step A of window 1: to do. Tap for in motion.' }).click();
  await page.getByRole('button', { name: 'Step A of window 1: in motion. Tap for done.' }).click();
  await expect(page.getByText('1 of 2 done')).toBeVisible();

  for (const v of ['next', 'dates']) { await page.goto(`/floor/#plan-${v}`); await expect(page.getByRole('heading', { name: 'Plan', level: 1 })).toBeVisible(); await fits(page); }
  await page.goto('/floor/#plan-notes');
  await page.getByRole('button', { name: 'New note' }).click();
  await page.getByLabel('Your note').fill('um ask the bank about fees');
  await page.getByRole('button', { name: 'Keep it' }).click();
  await expect(page.getByRole('heading', { name: 'Bank fees' })).toBeVisible();
  await expect(page.getByText('Which bank?')).toBeVisible();
  await fits(page);
  const hold = page.getByRole('button', { name: 'Hold to send' });
  await hold.focus();
  await page.keyboard.down('Enter');
  await expect(page.getByText(/^Sent to Claude/)).toBeVisible();
  await page.keyboard.up('Enter');
  const sent = [...files.entries()].find(([k]) => k.startsWith('plan/notes/'));
  expect(sent?.[1]).toContain('um ask the bank about fees');
  expect(calls.filter((c) => c.path === 'owner-plan').some((c) => 'sent' in ((c.body ?? {}) as object))).toBe(true);
  expect(errors).toEqual([]);
});
