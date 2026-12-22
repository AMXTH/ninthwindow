import { describe, expect, it } from 'vitest';
import type { ClientExport, ClientExportOrder } from './api.ts';
import { clientFile } from './clientFile.ts';

const order = (over: Partial<ClientExportOrder> = {}): ClientExportOrder => ({
  number: 1001, firstName: 'Ann', email: 'ann@example.com', phone: null, textsAgreedAt: null, plan: 'basic', stage: 'complete', paymentState: 'captured',
  feeCents: 1500, holdCents: 2400, totalCents: 3900, createdAt: '2026-12-01T15:00:00Z', approvedAt: null, deliveredAt: null, hostedUntil: null, appUrl: null,
  source: null, answers: { purpose: 'Track <b>plants</b>', users: ['Just me'], ref_links: [] }, summary: [{ title: 'Purpose', text: 'Plants', note: 'and "herbs"' }],
  links: [{ url: 'https://example.com/', note: 'like this' }], photos: ['https://f/photo'], missing: 0,
  briefs: [{ version: 1, createdAt: '2026-12-02T15:00:00Z', markdown: '# Plants', pdfUrl: 'https://f/pdf' }],
  drafts: [{ n: 1, createdAt: '2026-12-02T14:00:00Z', brief: 'First go' }], buildPlan: 'Build it', quote: { items: ['Sharing'], totalCents: 34900, state: 'offered' },
  rounds: [{ number: 1, sentAt: '2026-12-05T15:00:00Z', rawWords: 'make it green', notes: [{ text: 'Green', photoUrl: 'https://f/note' }] }],
  builds: [{ at: '2026-12-04T15:00:00Z', summary: 'Built it' }], ...over,
});
const data = (o: ClientExportOrder): ClientExport => ({ orders: [o], drafts: [] });
const load = (url: string) => Promise.resolve(`data:x/y;base64,${btoa(url)}`);

describe('clientFile', () => {
  it('holds everything, the files inside it, with their words escaped and the questions as asked', async () => {
    const { html, missing } = await clientFile(data(order()), load);
    expect(missing).toBe(0);
    for (const t of ['Order #1001', 'ann@example.com', 'What would you like your app to do for you?', 'Just me', 'and &quot;herbs&quot;', 'https://example.com/ (like this)',
      '# Plants', 'First go', 'Build it', 'Sharing', '$349', 'Green', 'make it green', 'Built it', '$39']) expect(html, t).toContain(t);
    expect(html).toContain('Track &lt;b&gt;plants&lt;/b&gt;');
    for (const u of ['https://f/photo', 'https://f/pdf', 'https://f/note']) {
      expect(html).toContain(btoa(u));
      expect(html).not.toContain(u); // the link dies in minutes: the file itself is in the page
    }
    expect(html).not.toContain('<script');
  });

  it('counts the files it could not add, the server\'s and its own, and says so in the page', async () => {
    const { html, missing } = await clientFile(data(order({ missing: 1 })), (u) => (u.endsWith('pdf') ? Promise.reject(new Error('404')) : load(u)));
    expect(missing).toBe(2);
    expect(html).toContain("2 files couldn't be added");
  });

  it('an order already wiped, and answers never ordered with', async () => {
    const bare = order({ firstName: null, email: null, answers: null, summary: [], links: [], photos: [], briefs: [], drafts: [], buildPlan: null, quote: null, rounds: [], builds: [] });
    const { html } = await clientFile({ orders: [bare], drafts: [{ email: 'b@x.co', phone: null, createdAt: null, source: null, answers: { purpose: 'Bees' }, summary: [], links: [], photos: [], missing: 0 }] }, load);
    expect(html).toContain('Order #1001');
    expect(html).not.toContain('Your brief');
    expect(html).toContain('Saved answers, not ordered');
    expect(html).toContain('Bees');
    expect(html).not.toMatch(/undefined|null|NaN/);
  });
});
