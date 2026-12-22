import { endpoint, json, readJson } from '../_shared/http.ts';
import { type ClientHit, dbFromEnv, type Deps, type DraftRow, type OrderRow } from '../_shared/db.ts';
import { requireOwner } from '../_shared/owner.ts';
import { photoPaths, refLinks } from '../_shared/orderRefs.ts';
import { normaliseUsPhone } from '../_shared/phone.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Same rule as draft-save and checkout. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_NAME = 60;
const MAX_QUERY = 254;
/** Orders (and drafts) in one call: more than one person ever has. */
const MAX_IDS = 20;
const MAX_DRAFTS = 5;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const ids = (v: unknown): string[] | null =>
  v === undefined ? [] : Array.isArray(v) && v.length <= MAX_IDS && v.every((x) => typeof x === 'string' && UUID.test(x)) ? [...new Set(v as string[])] : null;

/** The typed confirm, as owner-order takes it: the order's number, or its text (" #1001 "). */
const confirmed = (c: unknown, n: number) =>
  typeof c === 'number' ? c === n : typeof c === 'string' && c.trim().replace(/^#/, '') === String(n);

function cards(summary: unknown) {
  const list = isObj(summary) ? summary.cards : null;
  return Array.isArray(list)
    ? list.filter(isObj).map((c) => ({ title: String(c.title ?? ''), text: String(c.text ?? ''), note: typeof c.note === 'string' ? c.note : '' }))
    : [];
}

/** An order can be erased once it is over and no money is moving (SQL erase_client checks again under the row lock). */
const over = (stage: string | null, payment: string | null) =>
  ['complete', 'declined'].includes(stage ?? '') && !['capturing', 'releasing', 'refunding'].includes(payment ?? '');

/** The hits by person: rows with the same email are one client; an order with none (erased) stands alone. Newest first. */
function byPerson(hits: ClientHit[]) {
  const people = new Map<string, { firstName: string; email: string | null; phone: string | null; orders: unknown[]; drafts: unknown[] }>();
  for (const h of hits) {
    const key = h.email ? h.email.toLowerCase() : h.id;
    const p = people.get(key) ?? { firstName: '', email: h.email, phone: null, orders: [], drafts: [] };
    people.set(key, p);
    if (h.kind === 'draft') {
      p.drafts.push({ id: h.id, createdAt: h.created_at });
      continue;
    }
    p.firstName ||= h.first_name ?? '';
    p.phone ??= h.phone;
    p.orders.push({ id: h.id, number: h.number, stage: h.stage, createdAt: h.created_at, erased: h.erased, canErase: over(h.stage, h.payment_state) });
  }
  return [...people.values()];
}

/**
 * Everything we hold on one order, for the client's copy: the record, their answers and photos, every brief sent, our
 * drafts of it, their notes, the quote and the build summaries. Links to files last minutes: the Floor puts
 * the files into the copy at once. `missing` counts files that could not be linked. Never the owner's own notes (a
 * Redraft or Send back note, a ruling), a token or a Stripe id;
 * the order's log of steps is worded for the owner, so the copy only says that we keep one.
 */
async function exportOrder(deps: Deps, o: OrderRow) {
  let missing = 0;
  const link = (p: Promise<string>) => p.catch(() => (missing++, null));
  const [briefs, drafts, rounds, builds, job] = await Promise.all([
    deps.db.listBriefs(o.id), deps.db.latestBriefDrafts(o.id, MAX_DRAFTS), deps.db.listRounds(o.id), deps.db.listBuilds(o.id),
    deps.db.path2Job(o.id),
  ]);
  const photos = await Promise.all(photoPaths(o).map((p) => link(deps.db.createUploadUrl(p))));
  const out = {
    number: o.number, firstName: o.first_name, email: o.client_email, phone: o.phone ?? null, textsAgreedAt: o.sms_consent_at ?? null,
    plan: o.plan, stage: o.stage, paymentState: o.payment_state, feeCents: o.fee_cents, holdCents: o.hold_cents, totalCents: o.total_cents,
    createdAt: o.created_at ?? null, approvedAt: o.approved_at ?? null, deliveredAt: o.delivered_at ?? null, hostedUntil: o.hosted_until ?? null,
    appUrl: o.app_url ?? job?.appUrl ?? null, source: o.source ?? null,
    answers: o.answers ?? null, summary: cards(o.summary), links: refLinks(o.answers), photos: photos.filter((u) => u !== null),
    briefs: await Promise.all(briefs.map(async (b) => ({
      version: b.version, createdAt: b.created_at, markdown: b.markdown, pdfUrl: await link(deps.db.createBriefUrl(b.pdf_path)),
    }))),
    drafts: drafts.filter((d) => d.brief_md).map((d) => ({ n: d.n, createdAt: d.created_at, brief: d.brief_md })),
    buildPlan: o.build_plan ?? null,
    quote: job ? { items: Array.isArray(job.quote.items) ? job.quote.items : [], totalCents: job.quote.totalCents, state: job.state } : null,
    rounds: await Promise.all(rounds.map(async (r) => ({
      number: r.number, sentAt: r.sent_at, rawWords: r.raw_words,
      notes: await Promise.all((await deps.db.listNotes(r.id)).map(async (n) => ({
        text: n.text,
        photoUrl: n.photo_path && n.photo_path.startsWith(`${o.id}/`) ? await link(deps.db.createNotePhotoUrl(n.photo_path)) : null,
      }))),
    }))),
    builds: builds.filter((b) => b.summary).map((b) => ({ at: b.started_at, summary: b.summary })),
  };
  return { ...out, missing };
}

async function exportDraft(deps: Deps, d: DraftRow) {
  const paths = Array.isArray(d.uploads)
    ? d.uploads.flatMap((u) => (isObj(u) && typeof u.path === 'string' && u.path.startsWith(`drafts/${d.id}/`) ? [u.path] : [])) : [];
  let missing = 0;
  const photos = await Promise.all(paths.map((p) => deps.db.createUploadUrl(p).catch(() => (missing++, null))));
  return {
    email: d.email, phone: d.phone ?? null, createdAt: d.created_at ?? null, source: d.source, answers: d.answers ?? null, summary: cards(d.summary),
    links: refLinks(d.answers), photos: photos.filter((u) => u !== null), missing,
  };
}

/**
 * The Client data screen (owner only): a client asked to see, correct or delete what we hold (privacy policy, "Your
 * choices"). SQL 0046. One of:
 *   { search }                       200 { clients: [{ firstName, email, phone, orders: [{ id, number, stage, createdAt,
 *                                    erased, canErase }], drafts: [{ id, createdAt }] }] }: part of an email or name, or an
 *                                    order number; everything under the same email comes with it. Under 2 characters: none.
 *   { export: { orders, drafts } }   200 { orders, drafts }: exportOrder and exportDraft, at most 20 ids each. Writes
 *                                    client_exported on each order.
 *   { correct: { orders, firstName, email, phone } }   200 { corrected }: how many. 400 bad_name, bad_email, bad_phone.
 *                                    phone '' is none. A new phone drops the text consent.
 *   { erase: { orderId, confirm } }  200 { erased: true }. confirm: the order number, else 400 confirm. 409 open (not
 *                                    finished or closed, or money moving) or busy (a build running), before any file goes;
 *                                    502 storage_failed keeps the rows, to try again.
 *   { eraseDraft: { draftId } }      200 { erased: true }: the photos, then the row. 409 paid when an order was made from it.
 * 400 bad_request, 404 not_found. Logs reason codes only, never the words searched for.
 */
export function makeHandler(deps: Deps) {
  return endpoint('owner-client', async (req, origin) => {
    const owner = await requireOwner(deps, req, origin);
    if (owner instanceof Response) return owner;
    const fail = (error: string, status: number) => json({ error }, status, origin);
    const b = await readJson(req);
    if (!b || Object.keys(b).length !== 1) return fail('bad_request', 400);

    if (typeof b.search === 'string') {
      if (b.search.length > MAX_QUERY) return fail('bad_request', 400);
      return json({ clients: byPerson(await deps.db.searchClients(b.search)) }, 200, origin);
    }

    if (isObj(b.export)) {
      const orderIds = ids(b.export.orders), draftIds = ids(b.export.drafts);
      if (!orderIds || !draftIds || orderIds.length + draftIds.length === 0) return fail('bad_request', 400);
      const orders = await Promise.all(orderIds.map((id) => deps.db.getOrder(id)));
      const drafts = await Promise.all(draftIds.map((id) => deps.db.draftById(id)));
      if (orders.includes(null) || drafts.includes(null)) return fail('not_found', 404); // never a copy with something quietly left out
      const body = {
        orders: await Promise.all(orders.map((o) => exportOrder(deps, o!))),
        drafts: await Promise.all(drafts.map((d) => exportDraft(deps, d!))),
      };
      for (const id of orderIds) await deps.db.addOrderEvent(id, 'client_exported', {});
      return json(body, 200, origin);
    }

    if (isObj(b.correct)) {
      const c = b.correct;
      const orderIds = ids(c.orders);
      if (!orderIds || orderIds.length === 0 || typeof c.firstName !== 'string' || typeof c.email !== 'string' || typeof c.phone !== 'string') {
        return fail('bad_request', 400);
      }
      const firstName = c.firstName.trim(), email = c.email.trim();
      if (!firstName || firstName.length > MAX_NAME) return fail('bad_name', 400);
      if (!EMAIL.test(email) || email.length > 254) return fail('bad_email', 400);
      const phone = c.phone.trim() === '' ? null : normaliseUsPhone(c.phone);
      if (c.phone.trim() !== '' && !phone) return fail('bad_phone', 400);
      let corrected = 0;
      for (const id of orderIds) if (await deps.db.correctClient(id, { firstName, email, phone })) corrected++;
      return corrected === 0 ? fail('not_found', 404) : json({ corrected }, 200, origin);
    }

    if (isObj(b.erase)) {
      if (typeof b.erase.orderId !== 'string' || !UUID.test(b.erase.orderId)) return fail('bad_request', 400);
      const o = await deps.db.getOrder(b.erase.orderId);
      if (!o) return fail('not_found', 404);
      if (!confirmed(b.erase.confirm, o.number)) return fail('confirm', 400);
      // checked before a file goes: a finished or closed order never opens again
      if (!over(o.stage, o.payment_state)) return fail('open', 409);
      const builds = await deps.db.listBuilds(o.id);
      if (builds.some((x) => x.status === 'starting' || x.status === 'running')) return fail('busy', 409);
      try {
        await deps.db.removeOrderObjects(o.id);
      } catch {
        console.warn('erase_client_storage_failed', 'storage_error');
        return fail('storage_failed', 502);
      }
      const out = await deps.db.eraseClient(o.id);
      return out === 'erased' ? json({ erased: true }, 200, origin) : fail(out, out === 'not_found' ? 404 : 409);
    }

    if (isObj(b.eraseDraft)) {
      const id = b.eraseDraft.draftId;
      if (typeof id !== 'string' || !UUID.test(id)) return fail('bad_request', 400);
      if (!(await deps.db.draftById(id))) return fail('not_found', 404);
      try {
        await deps.db.removeDraftObjects(id);
      } catch {
        console.warn('erase_draft_storage_failed', 'storage_error');
        return fail('storage_failed', 502);
      }
      return (await deps.db.deleteDraft(id)) ? json({ erased: true }, 200, origin) : fail('paid', 409);
    }
    return fail('bad_request', 400);
  });
}

if (import.meta.main) {
  Deno.serve(makeHandler({ db: dbFromEnv(), fetch, now: () => new Date(), env: (k) => Deno.env.get(k) }));
}
