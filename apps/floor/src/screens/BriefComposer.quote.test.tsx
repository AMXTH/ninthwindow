import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { BriefDraft, OwnerOrder } from '../api.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetchMock = vi.fn();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), ownerFetch: (...a: unknown[]) => fetchMock(...a) }));
const { BriefComposer } = await import('./BriefComposer.tsx');
const { laterItems } = await import('./QuoteFold.tsx');
const { orderView } = await import('./fixtures.ts');

const TRIMMED = '# Plants\n\nA plant tracker.\n\n## Later, if you want it\n\n- Shared with your family\n- Reminders by text\n  every morning\n\n## Next\n\n- not this';
const draft = (over: Partial<BriefDraft> = {}): BriefDraft => ({
  id: 7, n: 1, status: 'ready', fit: 'trimmed', fitNote: 'Cut sharing', title: 'Plants', brief: TRIMMED, buildPlan: 'plan', ownerNote: null,
  createdAt: '2026-12-10T10:00:00Z', estimateHours: 6, suggestions: [], ...over,
});
const SETTINGS = { rateCents: 2500, marginPct: 5, baseCents: 15000, baseHours: 5, recBaseCents: 7500, recBaseHours: 3, paused: false, slots: 2, busy: 0 };
const view = (x: Partial<OwnerOrder> = {}) =>
  orderView({ stage: 'submitted', paymentState: 'held', briefVersion: 0, plan: 'basic' }, { buildPlan: null, drafts: [draft()], path2: null, path2Settings: SETTINGS, ...x });

let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const render = (v: OwnerOrder) => act(() => root.render(<BriefComposer view={v} onSent={() => {}} onStale={() => {}} onChanged={() => {}} />));
const field = (label: string) => {
  const l = [...host.querySelectorAll('label')].find((x) => x.textContent?.startsWith(label));
  expect(l, label).toBeTruthy();
  return host.querySelector(`#${CSS.escape(l!.htmlFor)}`) as HTMLInputElement | HTMLTextAreaElement;
};
const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => { Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
};
const sendKey = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Send brief') as HTMLButtonElement;
const sentQuote = () => JSON.parse(fetchMock.mock.calls.find((c) => c[0] === 'owner-brief')![1].body).quote;

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue({ outcome: 'sent', version: 1, changes: 0, emailed: true, texted: false });
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('BriefComposer: the full version quote', () => {
  it('a trimmed draft: "Full version quote", hours from the draft, $15 Claude use, $0 hosting, items from "Later, if you want it"', async () => {
    render(view());
    expect(host.textContent).toContain('Full version quote');
    expect(field('Hours').value).toBe('6');
    expect(field('Claude use').value).toBe('15');
    expect(field('Hosting').value).toBe('0');
    expect(field('Items').value).toBe('Shared with your family\nReminders by text every morning');
    // $150 covers 5 hours, 1 more at $25, $15 AI use: (150 + 25 + 15) x 1.05 - 24 = 175.50 -> $176
    expect(host.textContent).toContain('Build, first 5 hours: $150.00');
    expect(host.textContent).toContain('1 extra hour at $25: $25.00');
    expect(host.textContent).toContain("Total: $176.00 (half to start, half at the halfway check)");
    expect(host.textContent).toContain('$150 covers the first 5 hours, then $25 an hour; 5% margin, less the $24 start.');
    act(() => sendKey().click());
    await flush();
    expect(sentQuote()).toEqual({
      hours: 6, claudeCents: 1500, hostingCents: 0, kind: 'full', items: ['Shared with your family', 'Reminders by text every morning'],
    });
  });

  it('the total follows the hours, and Send is off "Past our line" at 40 hours', async () => {
    render(view());
    type(field('Hours'), '10');
    // (150 + 5 x 25 + 15) x 1.05 - 24 = 280.50 -> $281
    expect(host.textContent).toContain('Total: $281.00');
    expect(sendKey().disabled).toBe(false);
    type(field('Hours'), '40');
    expect(host.textContent).toContain('Past our line');
    expect(sendKey().disabled).toBe(true);
    type(field('Hours'), '8');
    expect(host.textContent).not.toContain('Past our line');
    expect(sendKey().disabled).toBe(false);
  });

  it('an idea that fits: "Recommended version quote" with the draft\'s suggestions; the owner can edit the items', async () => {
    render(view({ drafts: [draft({ fit: 'fits', suggestions: ['**Streaks**: a flame each day', 'A weekly chart'], estimateHours: null })] }));
    expect(host.textContent).toContain('Recommended version quote');
    expect(field('Hours').value).toBe('6');
    expect(field('Items').value).toBe('**Streaks**: a flame each day\nA weekly chart');
    // the recommended base: $75 covers 3 hours, 3 more at $25: (75 + 75 + 15) x 1.05 - 24 = 149.25 -> $149
    expect(host.textContent).toContain('Build, first 3 hours: $75.00');
    expect(host.textContent).toContain('Total: $149.00');
    expect(host.textContent).toContain('$75 covers the first 3 hours, then $25 an hour');
    type(field('Items'), 'One\n\n  Two  \n');
    act(() => sendKey().click());
    await flush();
    expect(sentQuote()).toEqual({ hours: 6, claudeCents: 1500, hostingCents: 0, kind: 'recommended', items: ['One', 'Two'] });
  });

  it('there is no tick box to leave the quote out: the quote is always sent unless paused', async () => {
    render(view());
    expect(host.textContent).not.toContain('Send the quote with the brief');
    expect(host.querySelector('.fl-quote input[type="checkbox"]')).toBeNull();
    act(() => sendKey().click());
    await flush();
    expect(sentQuote()).toMatchObject({ kind: 'full' });
  });

  it('a draft with suggestions that does not fit is a full quote; only "fits" is recommended', async () => {
    render(view({ drafts: [draft({ fit: 'trimmed', suggestions: ['Streaks'] })] }));
    expect(host.textContent).toContain('Full version quote');
    act(() => sendKey().click());
    await flush();
    expect(sentQuote().kind).toBe('full');
  });

  it('paused: "Full-version offers are paused" and no quote is sent', async () => {
    render(view({ path2Settings: { ...SETTINGS, paused: true } }));
    expect(host.textContent).toContain('Full-version offers are paused');
    expect(host.querySelector('input[type=number]')).toBeNull();
    act(() => sendKey().click());
    await flush();
    expect(sentQuote()).toBeUndefined();
  });

  it('a job the client already chose keeps its quote: none is sent', async () => {
    render(view({
      path2: { state: 'queued', kind: 'full', items: [], hours: 6, claudeCents: 1500, hostingCents: 0, totalCents: 26900, halfCents: 13500,
        lines: [], eta: null, firstPaidAt: null, secondPaidAt: null },
    }));
    expect(host.textContent).toContain('The client chose the full version');
    act(() => sendKey().click());
    await flush();
    expect(sentQuote()).toBeUndefined();
  });
});

describe('BriefComposer: no quote where it cannot go', () => {
  it('an order on an old plan has no quote fold and sends no quote', async () => {
    render(view({ order: { ...view().order, plan: 'two_weeks' } }));
    expect(host.textContent).not.toContain('version quote');
    expect(host.querySelector('.fl-quote')).toBeNull();
    act(() => sendKey().click());
    await flush();
    expect(sentQuote()).toBeUndefined();
  });

  it('a total under $2 turns Send off', async () => {
    render(view({ path2Settings: { ...SETTINGS, rateCents: 2200, marginPct: 0, baseCents: 0, baseHours: 0 } }));
    // no base, 1 hour at $22 + $3 Claude use, no margin, less the $24 start: $1
    type(field('Hours'), '1');
    type(field('Claude use'), '3');
    expect(host.textContent).toContain('Total: $1.00');
    expect(host.textContent).toContain('The total must be at least $2.');
    expect(sendKey().disabled).toBe(true);
    type(field('Claude use'), '4');
    expect(sendKey().disabled).toBe(false);
  });
});

describe('BriefComposer: a brief update keeps the quote already offered', () => {
  it('prefills from the offered job (same kind), so the update sends what the client read', async () => {
    render(view({
      order: { ...view().order, stage: 'brief', briefVersion: 1 },
      path2: { state: 'offered', kind: 'full', items: ['Sharing'], hours: 9, claudeCents: 2000, hostingCents: 500, totalCents: 0, halfCents: 0,
        lines: [], eta: null, firstPaidAt: null, secondPaidAt: null },
    }));
    expect([field('Hours').value, field('Claude use').value, field('Hosting').value, field('Items').value]).toEqual(['9', '20', '5', 'Sharing']);
  });
});

describe('laterItems', () => {
  it('the bullets under "Later, if you want it" up to the next heading, one line each', () => {
    expect(laterItems(TRIMMED)).toEqual(['Shared with your family', 'Reminders by text every morning']);
    expect(laterItems('# App\n\nNo later section.')).toEqual([]);
  });

  it('cuts a bullet longer than 120 characters with an ellipsis, as the auto-send does, so the prefill always sends', () => {
    const long = 'A '.repeat(100).trim();
    const [item] = laterItems(`## Later, if you want it\n\n- ${long}\n`);
    expect(item!.length).toBe(120);
    expect(item!.endsWith('…')).toBe(true);
  });
});
