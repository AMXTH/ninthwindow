import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PLAN_NAME, type PlanId } from '@ninthwindow/shared';
import { Belt } from '@nw/ui/Belt.tsx';
import { Card } from '@nw/ui/Card.tsx';
import { HoldButton } from '@nw/ui/HoldButton.tsx';
import { Key } from '@nw/ui/Key.tsx';
import { Sheet } from '@nw/ui/Sheet.tsx';
import { ownerFetch, OwnerError, type OwnerOrder } from '../api.ts';
import { copyForClaude } from '../copyForClaude.ts';
import { attention, nextOpen, type Kept, type Section } from './attention.ts';
import { BriefComposer, pickDraft } from './BriefComposer.tsx';
import { BuildPanel } from './BuildPanel.tsx';
import { Fold } from './Fold.tsx';
import { HandoverPanel } from './HandoverPanel.tsx';
import { MoneyPanel } from './MoneyPanel.tsx';
import { RoundsPanel } from './RoundsPanel.tsx';
import { dollars, dueWords, failWords, Loading, roundBadge, shortDate, stamp, StagePill, useOwner } from './parts.tsx';

/** The payment in one line: "$15 paid · $84 held · approve by Thu 10 Dec", or the problem in plain words. */
export function paymentLine(o: OwnerOrder['order'], now = Date.now()): string {
  const fee = dollars(o.feeCents);
  const hold = dollars(o.holdCents);
  switch (o.paymentState) {
    case 'held':
      if (o.holdExpiresAt && Date.parse(o.holdExpiresAt) <= now) return `${fee} paid · the ${hold} hold has run out: the client must confirm their card again`;
      return `${fee} paid · ${hold} held${o.holdExpiresAt ? ` · approve by ${stamp(o.holdExpiresAt)}` : ''}`;
    case 'fee_paid': return `${fee} paid · no card hold yet`;
    case 'hold_failed': return `${fee} paid · the ${hold} hold failed: the client must confirm their card`;
    case 'hold_expired':
      // spec §13: the one second chance, while it is open
      return o.secondChanceUntil && Date.parse(o.secondChanceUntil) > now
        ? `${fee} paid · the ${hold} hold expired · the client can confirm their card until ${stamp(o.secondChanceUntil)}`
        : `${fee} paid · the ${hold} hold expired`;
    case 'capturing': return `${fee} paid · taking the ${hold} now`;
    case 'captured': return `${dollars(o.feeCents + o.holdCents)} paid in all`;
    case 'releasing': return `${fee} paid · releasing the ${hold} hold`;
    case 'released': return `${fee} paid · the ${hold} hold was released`;
    default: return 'Not paid';
  }
}

/** Downloads each photo (signed URLs, minutes old) as order-<n>-photo-<i>.jpg, for attaching in the Claude app. */
async function savePhotos(number: number, photos: { url: string }[]): Promise<number> {
  let failed = 0;
  for (const [i, p] of photos.entries()) {
    try {
      const res = await fetch(p.url);
      if (!res.ok) throw new Error(String(res.status));
      const href = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement('a'), { href, download: `order-${number}-photo-${i + 1}.jpg` });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 10_000);
    } catch {
      failed++;
    }
  }
  return failed;
}

/** After Close for the client: owner-close answers the payment state the close left (M-5). */
export function closedWords(paymentState: string | undefined): string {
  if (paymentState === 'released') return 'Closed. The hold is released and the client keeps the brief.';
  if (paymentState === 'releasing') return "Closed. The hold is being released (Stripe hasn't confirmed yet) and the client keeps the brief.";
  return 'Closed. Nothing was held on their card, and the client keeps the brief.';
}

/** The Close card's question: only a held order has a hold to release. */
export const closePrompt = (o: OwnerOrder['order']) => o.paymentState === 'held'
  ? 'Close this order? The hold is released and they keep the brief.'
  : 'Close this order? Nothing is held on their card, and they keep the brief.';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The Money row's short status: "$15 paid · $84 held", "Refund needed", "Refund the $20". */
export function moneySummary(v: OwnerOrder, now = Date.now()): string {
  const o = v.order;
  if (o.paymentState === 'refunding') return 'Refund needed';
  if (v.previewRefund === 'owed') return 'Refund the $20';
  const fee = dollars(o.feeCents);
  const hold = dollars(o.holdCents);
  switch (o.paymentState) {
    case 'held': return o.holdExpiresAt && Date.parse(o.holdExpiresAt) <= now ? `${fee} paid · hold ran out` : `${fee} paid · ${hold} held`;
    case 'fee_paid': return `${fee} paid`;
    case 'hold_failed': return `${fee} paid · hold failed`;
    case 'hold_expired': return `${fee} paid · hold expired`;
    case 'capturing': return `taking ${hold}`;
    case 'captured': return `${dollars(o.feeCents + o.holdCents)} paid`;
    case 'releasing': return `${fee} paid · releasing hold`;
    case 'released': return `${fee} paid · hold released`;
    case 'refunded': return 'Refunded';
    default: return 'Not paid';
  }
}

/** The brief row's short status: the newest draft since the last brief sent, else the due time or the version sent. */
export function briefSummary(v: OwnerOrder, now = Date.now()): string {
  const lastSent = v.briefs.length ? Math.max(...v.briefs.map((b) => Date.parse(b.createdAt))) : -Infinity;
  const d = v.drafts?.[0];
  if (d && Date.parse(d.createdAt) > lastSent) {
    if (d.status === 'ready') return `Draft ${d.n} ready`;
    if (d.status === 'failed') return 'Draft failed';
    return 'Drafting…';
  }
  if (v.order.stage === 'submitted') return v.order.dueAt ? dueWords(v.order.dueAt, now).replace(/^\w/, (c) => c.toUpperCase()) : 'Not sent';
  return `Version ${v.order.briefVersion} sent`;
}

/** The preview row's short status, from the newest sketch. */
export function previewSummary(v: OwnerOrder): string {
  const s = v.sketches?.[0];
  if (!s) return 'Not made yet';
  if (s.status === 'starting' || s.status === 'running') return 'Making…';
  if (s.status === 'ok') return 'Ready to check';
  return 'Last one failed';
}

/** The Build row's short status. */
export function buildSummary(v: OwnerOrder): string {
  const st = v.build?.status;
  if (st === 'starting' || st === 'running') return 'Building…';
  if (v.order.stage === 'testing') return 'Ready to check';
  return v.buildPlan?.trim() ? 'Plan saved' : 'No plan yet';
}

/** The Rounds row's short status: the open round, else how many there have been. */
export function roundsSummary(v: OwnerOrder): string {
  const rounds = v.rounds ?? [];
  const open = rounds.find((r) => r.status === 'testing') ?? rounds.find((r) => r.status === 'building') ?? rounds.find((r) => r.status === 'queued');
  if (open) return roundBadge(open.number, open.status);
  return rounds.length ? plural(rounds.length, 'round') : 'None yet';
}

/** "4 cards · 1 link · 2 photos" */
export function askedSummary(v: OwnerOrder): string {
  return [plural(v.summary.length, 'card'), v.refLinks.length && plural(v.refLinks.length, 'link'), v.photos.length && plural(v.photos.length, 'photo')]
    .filter(Boolean).join(' · ');
}

/** Which sections are open, kept on this phone (sessionStorage) per order until its stage changes. */
const keptKey = (id: string) => `nw-floor-open-${id}`;
function readKept(id: string): Kept | null {
  try {
    const k = JSON.parse(sessionStorage.getItem(keptKey(id)) ?? 'null') as Kept | null;
    return k && typeof k.stage === 'string' && Array.isArray(k.open) && Array.isArray(k.lit) ? k : null;
  } catch {
    return null;
  }
}
function writeKept(id: string, k: Kept) {
  try { sessionStorage.setItem(keptKey(id), JSON.stringify(k)); } catch { /* private mode: kept for this view only */ }
}

/** How often the order screen looks again while a build is running. */
export const BUILD_POLL_MS = 15_000;
/** How often it looks again while Claude writes a draft of the brief (plan 3a-3). */
export const DRAFT_POLL_MS = 10_000;

const BUILD_STAGES = ['submitted', 'brief', 'approved', 'building', 'testing'];

const CLOSE_WORDS: Record<string, string> = {
  wrong_stage: "This order can't be closed now: it isn't waiting on the client's approval.",
  in_progress: "The client's approval is being taken right now, so the order can't be closed.",
  card_confirmed: 'The client has just confirmed their card, so the order stays open. Look again in a few minutes.',
};

/**
 * One order: the belt and header (always shown), then fold-out sections (plan 3a-3 §7): What they asked for (cards,
 * photos, links, Copy for Claude, Save photos), The brief (with Close for the client at stage brief), Clickable preview
 * (with the add-on), Build, Rounds or Handover, Money, Briefs sent and Timeline; then Contact client. The sections that
 * need the owner are lit amber and open on arrival (`attention`, `nextOpen`). The client's email and phone are fetched
 * only when Contact client is tapped.
 */
export function Order({ id }: { id: string }) {
  const load = useOwner<OwnerOrder>('owner-order', { orderId: id }, id);
  const [contact, setContact] = useState<OwnerOrder['contact'] | null>(null);
  /** A key's answer, shown beside the keys it came from (they sit in different sections). */
  const [note, setNote] = useState<{ text: string; error?: boolean; at: 'asked' | 'brief' | 'contact' } | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const [closing, setClosing] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const v = load.data;
  const lit = useMemo(() => (v ? attention(v) : new Set<Section>()), [v]);
  const [open, setOpen] = useState<Set<Section>>(new Set());

  // On arrival and after each load: what was left open at this stage, plus anything newly lit (else the stage's start).
  useLayoutEffect(() => {
    if (!v) return;
    const next = nextOpen(v, readKept(id));
    setOpen(next);
    writeKept(id, { stage: v.order.stage, open: [...next], lit: [...lit] });
  }, [v, id, lit]);
  const toggle = (s: Section) => {
    if (!v) return;
    const next = new Set(open);
    if (next.has(s)) next.delete(s); else next.add(s);
    setOpen(next);
    writeKept(id, { stage: v.order.stage, open: [...next], lit: [...lit] });
  };
  const fold = (s: Section) => ({ id: s, open: open.has(s), attention: lit.has(s), onToggle: toggle });

  // A build or deliver takes a minute or two and only reports back when it is done: while the latest build is starting
  // or running, look again every 15 s, and stop when it ends or the screen goes away. While Claude writes a draft of
  // the brief, every 10 s instead: one timer either way.
  const live = (st?: string) => st === 'starting' || st === 'running';
  const buildRunning = live(v?.build?.status) || !!v?.sketches?.some((x) => live(x.status));
  const drafting = !!v && (v.order.stage === 'submitted' || v.order.stage === 'brief') && pickDraft(v).pending !== null;
  const pollMs = drafting ? DRAFT_POLL_MS : buildRunning ? BUILD_POLL_MS : null;
  const { reload } = load;
  useEffect(() => {
    if (pollMs === null) return;
    const t = setInterval(() => void reload(), pollMs);
    return () => clearInterval(t);
  }, [pollMs, reload]);

  /** After a brief goes out: reload, and return to the top with the heading focused, so the new stage is first seen. */
  const briefSent = () => {
    load.reload();
    const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
    heading.current?.focus({ preventScroll: true });
  };

  if (!v) {
    const notFound = load.errorCode === 'not_found';
    return (
      <section className="nw-screen">
        <a href="#orders" className="fl-link fl-back">‹ Orders</a>
        <h1 className="fl-title">Order</h1>
        {notFound ? <p role="alert">No such order.</p> : <Loading error={load.error} loading={load.loading} />}
      </section>
    );
  }
  const o = v.order;
  const plan = PLAN_NAME[o.plan as PlanId] ?? o.plan;

  const act = async (at: 'asked' | 'brief' | 'contact', what: () => Promise<string | null>) => {
    setNote(null);
    try {
      const text = await what();
      if (text) setNote({ text, at });
    } catch (e) {
      const words = failWords(e);
      if (words) setNote({ text: words, error: true, at });
    }
  };
  const noteAt = (at: 'asked' | 'brief' | 'contact') => note?.at === at && (
    <p className={note.error ? 'nw-error' : 'fl-ok'} role={note.error ? 'alert' : 'status'}>{note.text}</p>
  );
  const copy = () => act('asked', async () => {
    await navigator.clipboard.writeText(copyForClaude(v));
    return 'Copied. Paste it into the Claude app.';
  });
  const save = () => act('asked', async () => {
    const failed = await savePhotos(o.number, v.photos);
    if (failed) throw new OwnerError(0, 'photos', `${failed} of ${v.photos.length} photos didn't download. Try again.`);
    return `Saved ${v.photos.length} ${v.photos.length === 1 ? 'photo' : 'photos'}.`;
  });
  const reveal = () => act('contact', async () => {
    const r = await ownerFetch<OwnerOrder>('owner-order', { body: JSON.stringify({ orderId: o.id, reveal: true }) });
    setContact(r.contact ?? { email: null, phone: null });
    return null;
  });
  const close = () => {
    setClosing(true);
    void act('brief', async () => {
      let r: { paymentState?: string };
      try {
        r = await ownerFetch<{ paymentState?: string }>('owner-close', { body: JSON.stringify({ orderId: o.id }) });
      } catch (e) {
        if (e instanceof OwnerError && CLOSE_WORDS[e.code]) throw new OwnerError(e.status, e.code, CLOSE_WORDS[e.code]);
        throw e;
      } finally {
        setClosing(false);
      }
      load.reload();
      return closedWords(r.paymentState);
    });
  };

  const latest = v.briefs.length ? v.briefs[v.briefs.length - 1] : null;
  const briefStage = o.stage === 'submitted' || o.stage === 'brief';

  return (
    <section className="nw-screen fl-order">
      <a href="#orders" className="fl-link fl-back">‹ Orders</a>
      <Belt stage={o.stage} />
      <header>
        <h1 ref={heading} tabIndex={-1} className="fl-title">#{o.number} · {o.firstName || 'Client'}</h1>
        <p className="nw-sm fl-stageline">
          {plan} · <StagePill stage={o.stage} />{(v.addPreview || o.createdAt) && ' ·'}
          {(v.addPreview || o.createdAt) && (
            <span>{[v.addPreview && 'Clickable preview', o.createdAt && `ordered ${shortDate(o.createdAt)}`].filter(Boolean).join(' · ')}</span>
          )}
        </p>
      </header>
      <Loading error={load.error} loading={false} />

      <Fold {...fold('asked')} title="What they asked for" summary={askedSummary(v)}>
        {v.summary.length === 0 && <p className="nw-sm">No summary.</p>}
        {v.summary.map((c) => (
          <Card key={c.key || c.title} tone={c.flagged ? 'flag' : 'white'} className="fl-ask">
            <h3>{c.title}</h3>
            <p className="nw-body">{c.text}</p>
            {c.note.trim() && <p className="fl-ask__note"><b>Client note:</b> {c.note}</p>}
          </Card>
        ))}
        {v.photos.length > 0 && (
          <ul className="fl-photos" aria-label="Photos">
            {v.photos.map((p, i) => (
              <li key={p.url}>
                <button type="button" className="fl-photo" aria-label={`Open photo ${i + 1} of ${v.photos.length}`} onClick={() => setViewing(i)}>
                  <img src={p.url} alt="" loading="lazy" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {v.refLinks.length > 0 && (
          <ul className="nw-links fl-reflinks" aria-label="Links">
            {v.refLinks.map((l) => (
              <li key={l.url} className="nw-link">
                <span className="nw-link__text nw-grow">
                  <a href={l.url} target="_blank" rel="noopener noreferrer">{l.url.replace(/^https?:\/\//, '')}</a>
                  {l.note && <span className="nw-sm">{l.note}</span>}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="fl-keys">
          <Key tone="dark" onPress={() => void copy()}>Copy for Claude</Key>
          {v.photos.length > 0 && <Key onPress={() => void save()}>Save photos</Key>}
        </div>
        {noteAt('asked')}
      </Fold>

      {briefStage && (
        <Fold {...fold('brief')} title="The brief" summary={briefSummary(v)}>
          <BriefComposer key={o.id} view={v} onSent={briefSent} onStale={load.reload} onChanged={load.reload} />
          {o.stage === 'brief' && (
            <div className="fl-close">
              <p className="nw-body">{closePrompt(o)}</p>
              <HoldButton label="Close for the client" disabled={closing} onHold={close} className="nw-hold--wide" />
            </div>
          )}
          {noteAt('brief')}
        </Fold>
      )}
      {v.addPreview && briefStage && (
        <Fold {...fold('preview')} title="Clickable preview" summary={previewSummary(v)}>
          {v.sketchUrl
            ? <a className="fl-link" href={v.sketchUrl} target="_blank" rel="noopener noreferrer">Open the sketch</a>
            : <p className="nw-sm">The client added the Clickable preview. No sketch yet.</p>}
        </Fold>
      )}
      {BUILD_STAGES.includes(o.stage) && (
        <Fold {...fold('build')} title="Build" summary={buildSummary(v)}>
          <BuildPanel key={`build-${o.id}`} order={v} onChanged={load.reload} />
        </Fold>
      )}
      {o.stage === 'delivered' && (v.handover
        ? (
          <Fold {...fold('handover')} title="Handover" summary={v.handover.sentAt ? 'Sent' : 'Ready to send'}>
            <HandoverPanel key={`handover-${o.id}`} order={v} onChanged={load.reload} />
          </Fold>
        )
        : (
          <Fold {...fold('rounds')} title="Rounds" summary={roundsSummary(v)}>
            <RoundsPanel key={`rounds-${o.id}`} order={v} onChanged={load.reload} />
          </Fold>
        ))}
      <Fold {...fold('money')} title="Money" summary={moneySummary(v)}>
        <p className="fl-pay" data-testid="payment">{paymentLine(o)}</p>
        {v.previewRefund === 'owed' && <p className="nw-error" role="status">Refund the $20 in Stripe</p>}
        <MoneyPanel key={`money-${o.id}`} order={v} onChanged={load.reload} />
      </Fold>
      {v.briefs.length > 0 && (
        <Fold {...fold('sent')} title="Briefs sent" summary={plural(v.briefs.length, 'version')}>
          <ul className="fl-plain fl-sent">
            {v.briefs.map((b) => (
              <li key={b.version} className="nw-row">
                <span className="nw-grow">Version {b.version} · {stamp(b.createdAt)}{b === latest ? ' · the client sees this' : ''}</span>
                {b.pdfUrl && <a className="fl-link" href={b.pdfUrl} target="_blank" rel="noopener noreferrer">PDF</a>}
              </li>
            ))}
          </ul>
        </Fold>
      )}
      <Fold {...fold('timeline')} title="Timeline" summary={plural(v.timeline.length, 'event')}>
        {v.timeline.length === 0 ? <p className="nw-sm">Nothing yet.</p> : (
          <ol className="fl-plain fl-timeline">
            {[...v.timeline].reverse().map((t, i) => (
              <li key={`${t.at}-${i}`}><span className="nw-sm">{stamp(t.at)}</span> {t.text}</li>
            ))}
          </ol>
        )}
      </Fold>

      <Card className="fl-contact">
        {contact ? (
          <div className="fl-contact__ways">
            {contact.email && <a className="nw-key" href={`mailto:${contact.email}`}>Email {contact.email}</a>}
            {contact.phone && <a className="nw-key" href={`tel:${contact.phone}`}>Call {contact.phone}</a>}
            {contact.phone && <a className="nw-key" href={`sms:${contact.phone}`}>Text {contact.phone}</a>}
            {!contact.email && !contact.phone && <p className="nw-sm">No email or phone on this order.</p>}
          </div>
        ) : (
          <Key onPress={() => void reveal()}>Contact client</Key>
        )}
        {noteAt('contact')}
      </Card>

      {viewing !== null && v.photos[viewing] && (
        <Sheet title={`Photo ${viewing + 1} of ${v.photos.length}`} onClose={() => setViewing(null)}>
          <img className="fl-full" src={v.photos[viewing]!.url} alt={`Photo ${viewing + 1}`} />
          <Key onPress={() => setViewing(null)}>Close</Key>
        </Sheet>
      )}
    </section>
  );
}
