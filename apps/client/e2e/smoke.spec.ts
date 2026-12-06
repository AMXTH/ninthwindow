import { expect, test, type Page } from '@playwright/test';
import { FUNCTIONS, mockBackend, seedFlow, TOKEN } from './mock.ts';

/**
 * Smoke test: every route (src/router.ts) at both phone sizes, against the built site with every function mocked and
 * Turnstile / Stripe.js stubbed (e2e/mock.ts). Each screen's main control is pressed. Nothing may throw, the
 * Content-Security-Policy may block nothing, and nothing may scroll or reach sideways past the screen.
 */

const ANSWERS = { purpose: 'A plant tracker that reminds me to water', users: 'Just me', remembers: 'Plant names' };
const CARDS = [
  { key: 'purpose', title: "What it's for", text: 'A plant-care tracker that reminds me when each houseplant needs water.', flagged: false, note: '' },
  { key: 'users', title: 'Who uses it', text: 'Just you, on your own phone.', flagged: false, note: '' },
];
const SESSION = 'cs_test_a1B2c3D4e5F6g7H8i9J0_kLmN';
const ORDER_TOKEN = 'order-token-abcdefghijklmnopqrstuvwxyz0123456';
const STRIPE_URL = 'https://checkout.stripe.test/c/pay/cs_test_1';
const VIEW = {
  number: 1001, firstName: 'Maria', stage: 'brief', paymentState: 'held', plan: 'two_weeks', feeCents: 1500, holdCents: 8400,
  holdExpiresAt: '2026-12-11T10:00:00.000Z', createdAt: '2026-12-06T10:00:00.000Z', summary: CARDS,
};

type Mock = Awaited<ReturnType<typeof mockBackend>>;
const h1 = (page: Page) => page.locator('main h1');
const next = (page: Page) => page.getByRole('button', { name: 'Next', exact: true });

/** Nothing scrolls sideways, and nothing in the screen is drawn past its left or right edge (body clips overflow-x). */
async function expectNoSidewaysOverflow(page: Page, label: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label}: scrollWidth`).toBe(true);
  const over = await page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('main *')].map((e) => {
    const r = e.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return 0;
    return Math.max(r.right - innerWidth, -r.left);
  })));
  expect(over, `${label}: drawn past the edge`).toBeLessThanOrEqual(0.5);
}

type Smoke = {
  hash: string;
  setup?: (page: Page, mock: Mock) => Promise<void>;
  /** Checks the screen loaded, then presses its main control and checks what that did. */
  press: (page: Page, mock: Mock) => Promise<void>;
};

const ROUTES: Record<string, Smoke> = {
  home: {
    hash: '#home',
    press: async (page, mock) => {
      await expect(h1(page)).toBeVisible();
      await page.getByRole('button', { name: 'Begin' }).click();
      await expect(page).toHaveURL(/#q-purpose$/);
      await expect.poll(() => mock.named('track').map((c) => c.body.kind)).toContain('start');
    },
  },
  question: {
    hash: '#q-purpose',
    press: async (page, mock) => {
      await expect(h1(page)).toBeVisible();
      await page.getByRole('textbox').fill('A plant tracker');
      await next(page).click();
      await expect(page).toHaveURL(/#q-users$/);
      await expect.poll(() => mock.named('draft-save').length).toBeGreaterThan(0);
    },
  },
  refs: {
    hash: '#refs',
    setup: async (page, mock) => {
      mock.on('summarize', () => ({ json: { cards: CARDS, roundsLeft: 3, fallback: false } }));
      await seedFlow(page, { answers: ANSWERS });
    },
    press: async (page) => {
      await expect(h1(page)).toHaveText('Show us what you like');
      await page.getByLabel('Link', { exact: true }).fill('example.com/look');
      await page.getByRole('button', { name: 'Add link' }).click();
      await expect(page.getByText('example.com', { exact: true })).toBeVisible();
      await next(page).click();
      await expect(page).toHaveURL(/#summary$/);
      await expect(page.getByText(CARDS[0]!.text)).toBeVisible();
    },
  },
  summary: {
    hash: '#summary',
    setup: async (page, mock) => {
      mock.on('summarize', () => ({ json: { cards: CARDS, roundsLeft: 3, fallback: false } }));
      await seedFlow(page, { resumeToken: TOKEN, answers: ANSWERS });
    },
    press: async (page) => {
      await expect(page.getByText(CARDS[0]!.text)).toBeVisible();
      await page.getByRole('button', { name: 'Looks right', exact: true }).click();
      await expect(page).toHaveURL(/#plan$/);
    },
  },
  plan: {
    hash: '#plan',
    setup: async (page, mock) => {
      mock.on('checkout', () => ({ json: { url: STRIPE_URL } }));
      await page.route('https://checkout.stripe.test/**', (r) => r.fulfill({ contentType: 'text/html', body: '<h1>Stripe Checkout</h1>' }));
      await seedFlow(page, { resumeToken: TOKEN, answers: ANSWERS, summary: { cards: CARDS, fallback: false } });
    },
    press: async (page, mock) => {
      await expect(page.getByTestId('plan-total')).toBeVisible();
      await page.getByLabel('First name').fill('Ann');
      await page.getByLabel('Email').fill('ann@example.com');
      await expectNoSidewaysOverflow(page, 'plan, filled in');
      expect(await mock.cspViolations(), 'CSP violations before leaving for Stripe').toEqual([]);
      await page.getByRole('button', { name: /Continue to secure payment/ }).click();
      await expect(page).toHaveURL(STRIPE_URL);
      expect(mock.named('checkout')).toHaveLength(1);
    },
  },
  paid: {
    hash: `#paid-${SESSION}`,
    setup: async (page, mock) => {
      mock.on('order-link', () => ({ json: { orderToken: ORDER_TOKEN } }));
      mock.on('order-view', () => ({ json: { ...VIEW, stage: 'submitted' } }));
      await seedFlow(page, { resumeToken: TOKEN, answers: ANSWERS, firstName: 'Ann', email: 'ann@example.com' });
    },
    press: async (page) => {
      await expect(h1(page)).toHaveText('Thank you, Ann.');
      await page.getByRole('button', { name: 'Open my order page' }).click();
      await expect(page).toHaveURL(new RegExp(`#order-${ORDER_TOKEN}$`));
      await expect(page.getByText('Order #1001 · Maria')).toBeVisible();
    },
  },
  order: {
    hash: `#order-${ORDER_TOKEN}`,
    setup: async (_page, mock) => {
      let view: Record<string, unknown> = VIEW;
      mock.on('order-view', () => ({ json: view }));
      mock.on('order-approve', () => {
        view = { ...VIEW, stage: 'approved', paymentState: 'captured' };
        return { json: { stage: 'approved', paymentState: 'captured' } };
      });
    },
    press: async (page, mock) => {
      const approve = page.getByRole('button', { name: 'Hold to approve' });
      await expect(approve).toBeVisible();
      await expectNoSidewaysOverflow(page, 'order, brief');
      await approve.hover();
      await page.mouse.down();
      await expect.poll(() => mock.named('order-approve').length).toBe(1);
      await page.mouse.up();
      await expect(page.getByText("We're building your app.", { exact: true })).toBeVisible();
    },
  },
  resume: {
    hash: '#resume-emailed-token-123',
    setup: async (_page, mock) => {
      mock.on('draft-resume', () => ({ json: { answers: { purpose: 'Resumed plants', users: 'Me and my family' }, uploads: [],
        summary: null, plan: null, expiresAt: '2026-12-13T10:00:00.000Z' } }));
    },
    press: async (page) => {
      await expect(page).toHaveURL(/#q-frequency$/);
      await expect(h1(page)).toBeVisible();
      await page.getByRole('radio').first().click();
      await next(page).click();
      await expect(page).not.toHaveURL(/#q-frequency$/);
    },
  },
  start: {
    hash: '#start-eight-windows',
    press: async (page, mock) => {
      await expect(page).toHaveURL(/#q-purpose$/);
      await expect(h1(page)).toBeVisible();
      await expect.poll(() => mock.named('track').find((c) => c.body.kind === 'start')?.body.source).toBe('eight-windows');
      await page.getByRole('textbox').fill('A plant tracker');
      await next(page).click();
      await expect(page).toHaveURL(/#q-users$/);
    },
  },
};

test('the smoke test covers every route the router knows', () => {
  // src/router.ts Route names; `question` is the `q` route
  expect(Object.keys(ROUTES).sort()).toEqual(['home', 'order', 'paid', 'plan', 'question', 'refs', 'resume', 'start', 'summary']);
});

for (const size of [{ width: 360, height: 640 }, { width: 640, height: 360 }]) {
  for (const [name, r] of Object.entries(ROUTES)) {
    test(`smoke ${name} at ${size.width}×${size.height}`, async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const unmocked: string[] = [];
      page.on('request', (req) => {
        const u = new URL(req.url());
        if (u.hostname !== 'localhost' && !['fn.test', 'storage.test', 'challenges.cloudflare.com', 'js.stripe.com',
          'checkout.stripe.test'].includes(u.hostname)) unmocked.push(req.url());
      });
      const noMock: string[] = [];
      page.on('response', async (res) => {
        if (res.url().startsWith(FUNCTIONS) && res.status() === 404 && (await res.text()).includes('no_mock')) noMock.push(res.url());
      });
      await page.setViewportSize(size);
      const mock = await mockBackend(page);
      await r.setup?.(page, mock);
      await page.goto(`/${r.hash}`);
      await expect(h1(page)).toBeVisible();
      await expectNoSidewaysOverflow(page, `${name} on arrival`);
      await r.press(page, mock);
      if (!page.url().startsWith('https://checkout.stripe.test')) {
        await expect(h1(page)).toBeVisible();
        await expectNoSidewaysOverflow(page, `${name} after its main control`);
        expect(await mock.cspViolations(), 'CSP violations').toEqual([]);
      }
      expect(noMock, 'functions called without a mock').toEqual([]);
      expect(unmocked, 'requests that left the mocks').toEqual([]);
      expect(errors, 'page errors').toEqual([]);
    });
  }
}
