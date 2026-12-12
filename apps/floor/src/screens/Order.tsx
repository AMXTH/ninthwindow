import { useEffect, useRef, useState } from 'react';
import { PLAN_NAME, type PlanId } from '@ninthwindow/shared';
import { Belt } from '@nw/ui/Belt.tsx';
import { Card } from '@nw/ui/Card.tsx';
import { HoldButton } from '@nw/ui/HoldButton.tsx';
import { Key } from '@nw/ui/Key.tsx';
import { Sheet } from '@nw/ui/Sheet.tsx';
import { ownerFetch, OwnerError, type OwnerOrder } from '../api.ts';
import { copyForClaude } from '../copyForClaude.ts';
import { BriefComposer } from './BriefComposer.tsx';
import { BuildPanel } from './BuildPanel.tsx';
import { HandoverPanel } from './HandoverPanel.tsx';
import { MoneyPanel } from './MoneyPanel.tsx';
import { RoundsPanel } from './RoundsPanel.tsx';
import { dollars, failWords, Loading, shortDate, stamp, StagePill, useOwner } from './parts.tsx';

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

/** How often the order screen looks again while a build is running. */
export const BUILD_POLL_MS = 15_000;

const BUILD_STAGES = ['submitted', 'brief', 'approved', 'building', 'testing'];

const CLOSE_WORDS: Record<string, string> = {
  wrong_stage: "This order can't be closed now: it isn't waiting on the client's approval.",
  in_progress: "The client's approval is being taken right now, so the order can't be closed.",
  card_confirmed: 'The client has just confirmed their card, so the order stays open. Look again in a few minutes.',
};

/**
 * One order, top to bottom: the belt and header, the payment, what the client asked for (cards, photos, links), Copy
 * for Claude and Save photos, the brief composer, Contact client, Close for the client (stage brief only), and the
 * timeline. The client's email and phone are fetched only when Contact client is tapped.
 */
export function Order({ id }: { id: string }) {
  const load = useOwner<OwnerOrder>('owner-order', { orderId: id }, id);
  const [contact, setContact] = useState<OwnerOrder['contact'] | null>(null);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const [closing, setClosing] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const v = load.data;

  // A build or deliver takes a minute or two and only reports back when it is done: while the latest build is starting
  // or running, look again every 15 s, and stop when it ends or the screen goes away.
  const live = (st?: string) => st === 'starting' || st === 'running';
  const buildRunning = live(v?.build?.status) || !!v?.sketches?.some((x) => live(x.status));
  const { reload } = load;
  useEffect(() => {
    if (!buildRunning) return;
    const t = setInterval(() => void reload(), BUILD_POLL_MS);
    return () => clearInterval(t);
  }, [buildRunning, reload]);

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

  const act = async (what: () => Promise<string | null>) => {
    setNote(null);
    try {
      const text = await what();
      if (text) setNote({ text });
    } catch (e) {
      const words = failWords(e);
      if (words) setNote({ text: words, error: true });
    }
  };
  const copy = () => act(async () => {
    await navigator.clipboard.writeText(copyForClaude(v));
    return 'Copied. Paste it into the Claude app.';
  });
  const save = () => act(async () => {
    const failed = await savePhotos(o.number, v.photos);
    if (failed) throw new OwnerError(0, 'photos', `${failed} of ${v.photos.length} photos didn't download. Try again.`);
    return `Saved ${v.photos.length} ${v.photos.length === 1 ? 'photo' : 'photos'}.`;
  });
  const reveal = () => act(async () => {
    const r = await ownerFetch<OwnerOrder>('owner-order', { body: JSON.stringify({ orderId: o.id, reveal: true }) });
    setContact(r.contact ?? { email: null, phone: null });
    return null;
  });
  const close = () => {
    setClosing(true);
    void act(async () => {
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

  return (
    <section className="nw-screen fl-order">
      <a href="#orders" className="fl-link fl-back">‹ Orders</a>
      <Belt stage={o.stage} />
      <header>
        <h1 ref={heading} tabIndex={-1} className="fl-title">#{o.number} · {o.firstName || 'Client'}</h1>
        <p className="nw-sm fl-stageline">{plan} · <StagePill stage={o.stage} />{o.createdAt ? ` · ordered ${shortDate(o.createdAt)}` : ''}</p>
      </header>
      <Card className="fl-pay" data-testid="payment"><p>{paymentLine(o)}</p></Card>
      <Loading error={load.error} loading={false} />

      <h2>What they asked for</h2>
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
      {note && <p className={note.error ? 'nw-error' : 'fl-ok'} role={note.error ? 'alert' : 'status'}>{note.text}</p>}

      {(o.stage === 'submitted' || o.stage === 'brief') && <BriefComposer key={o.id} order={o} onSent={briefSent} onStale={load.reload} />}
      {BUILD_STAGES.includes(o.stage) && <BuildPanel key={`build-${o.id}`} order={v} onChanged={load.reload} />}
      {o.stage === 'delivered' && (v.handover
        ? <HandoverPanel key={`handover-${o.id}`} order={v} onChanged={load.reload} />
        : <RoundsPanel key={`rounds-${o.id}`} order={v} onChanged={load.reload} />)}
      <MoneyPanel key={`money-${o.id}`} order={v} onChanged={load.reload} />
      {v.briefs.length > 0 && (
        <Card className="fl-sent">
          <h2>Briefs sent</h2>
          <ul className="fl-plain">
            {v.briefs.map((b) => (
              <li key={b.version} className="nw-row">
                <span className="nw-grow">Version {b.version} · {stamp(b.createdAt)}{b === latest ? ' · the client sees this' : ''}</span>
                {b.pdfUrl && <a className="fl-link" href={b.pdfUrl} target="_blank" rel="noopener noreferrer">PDF</a>}
              </li>
            ))}
          </ul>
        </Card>
      )}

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
      </Card>

      {o.stage === 'brief' && (
        <Card className="fl-close">
          <p className="nw-body">{closePrompt(o)}</p>
          <HoldButton label="Close for the client" disabled={closing} onHold={close} className="nw-hold--wide" />
        </Card>
      )}

      <Card className="fl-timeline">
        <h2>Timeline</h2>
        {v.timeline.length === 0 ? <p className="nw-sm">Nothing yet.</p> : (
          <ol className="fl-plain">
            {[...v.timeline].reverse().map((t, i) => (
              <li key={`${t.at}-${i}`}><span className="nw-sm">{stamp(t.at)}</span> {t.text}</li>
            ))}
          </ol>
        )}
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
