import { useState } from 'react';
import { Card } from '@nw/ui/Card.tsx';
import { Key } from '@nw/ui/Key.tsx';
import { ownerFetch, type FloorView, type OrderRow } from '../api.ts';
import { Chevron, failWords, GearIcon, hoursUntil, Loading, longDay, titleWords, useOwner } from './parts.tsx';

/** Segments in the briefs-owed meter, and how close a due brief turns its segment amber. */
const SEGMENTS = 8;
const SOON_HOURS = 12;
/** Needs-you kinds whose work happens outside the app, so they carry a Done key. */
const DONE_KINDS = new Set(['stuck', 'refund_needed']);

const ledFor = (priority: number) => (priority >= 2 ? 'fl-led--red' : priority === 1 ? 'nw-led--amber' : 'nw-led--on');
const PRIORITY_WORDS = ['', 'High', 'Emergency'];

function ago(iso: string): string {
  const h = Math.floor((Date.now() - Date.parse(iso)) / 3_600_000);
  if (h < 1) return 'just now';
  if (h < 48) return `${h} h ago`;
  return `${Math.floor(h / 24)} days ago`;
}

function keyWhen(daysLeft: number): string {
  if (daysLeft < 0) return `expired ${-daysLeft} ${-daysLeft === 1 ? 'day' : 'days'} ago`;
  if (daysLeft === 0) return 'expires today';
  return `expires in ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}`;
}

/**
 * The owner's first screen (docs/spec/shots/floor.jpg): briefs owed with its meter, what is on the line, and what needs
 * the owner. Each needs-you row opens its order; stuck and refund rows carry a Done key (the work is outside the app).
 * Key dates show as rows without Done: they are not alerts, and leave when the date passes or is changed in Settings.
 */
export function Floor() {
  const floor = useOwner<FloorView>('owner-floor', null, 'floor', { method: 'GET' });
  // the owed orders' due times, for the meter's amber segments (the floor itself only names the first)
  const owed = useOwner<{ orders?: OrderRow[] }>('owner-order', { list: true, stage: 'submitted' }, 'owed');
  const [gone, setGone] = useState<Set<number>>(new Set());
  const [doneError, setDoneError] = useState<string | null>(null);

  const done = async (id: number) => {
    setDoneError(null);
    setGone((g) => new Set(g).add(id));
    try {
      await ownerFetch('owner-alerts', { body: JSON.stringify({ dismiss: id }) });
      floor.reload();
    } catch (e) {
      setGone((g) => { const n = new Set(g); n.delete(id); return n; });
      setDoneError(failWords(e));
    }
  };

  const v = floor.data;
  const dueTimes = (owed.data?.orders ?? []).flatMap((o) => (o.nextDeadline?.kind === 'brief_due' && o.nextDeadline.at ? [o.nextDeadline.at] : []));
  if (!dueTimes.length && v?.nextDue) dueTimes.push(v.nextDue.dueAt);
  const owedCount = v?.briefsOwed ?? 0;
  const lit = Math.min(owedCount, SEGMENTS);
  const soon = Math.min(lit, dueTimes.filter((t) => hoursUntil(t) <= SOON_HOURS).length);
  const next = v?.nextDue;
  const nextH = next ? hoursUntil(next.dueAt) : 0;
  const rows = (v?.needsYou ?? []).filter((n) => !gone.has(n.id));

  return (
    <section className="nw-screen fl-floor">
      <header className="fl-top">
        <div className="nw-grow">
          <p className="nw-sm">{longDay(new Date().toISOString())}</p>
          <h1 className="fl-title">The floor</h1>
        </div>
        <a href="#settings" className="nw-key fl-gear" aria-label="Settings"><GearIcon /></a>
      </header>

      <Loading error={floor.error} loading={floor.loading && !v} />
      {v && (
        <>
          <Card tone="ink" className="fl-owed">
            <div className="fl-owed__top">
              <div>
                <p className="fl-owed__label">Briefs owed</p>
                <p className="fl-owed__n" data-testid="briefs-owed">{owedCount}</p>
              </div>
              <div className="fl-meter" role="img"
                aria-label={`${owedCount} ${owedCount === 1 ? 'brief' : 'briefs'} owed${soon ? `, ${soon} due within ${SOON_HOURS} hours` : ''}`}>
                {Array.from({ length: SEGMENTS }, (_, i) => (
                  <i key={i} className={i >= lit ? '' : i >= lit - soon ? 'fl-seg--amber' : 'fl-seg--on'} />
                ))}
              </div>
            </div>
            <p className="fl-owed__next">
              {next
                ? <a href={`#order-${next.orderId}`}>Next due: {next.firstName || 'Client'} · #{next.number} {nextH > 0 ? `in ${nextH} h` : 'now: overdue'}</a>
                : 'Nothing owed. All briefs are out.'}
            </p>
          </Card>

          <Card className="fl-line">
            <h2>On the line</h2>
            <dl className="fl-line__counts">
              <div><dt>New</dt><dd>{v.line.submitted}</dd></div>
              <div><dt>Brief</dt><dd>{v.line.brief}</dd></div>
              <div><dt>Approved</dt><dd>{v.line.approved}</dd></div>
            </dl>
            <p className="nw-sm fl-line__fine">Declined {v.line.declined}</p>
          </Card>

          <div className="fl-head"><h2>Needs you</h2><a href="#orders" className="fl-link">All orders</a></div>
          {doneError && <p className="nw-error" role="alert">{doneError}</p>}
          {rows.length === 0 && v.keys.length === 0 && <p className="nw-sm">Nothing needs you right now.</p>}
          <ul className="fl-needs" aria-label="Needs you">
            {rows.map((n) => (
              <li key={n.id} className="nw-card fl-need">
                <a className="fl-need__open" href={n.orderId ? `#order-${n.orderId}` : '#orders'}>
                  <span className={`nw-led ${ledFor(n.priority)}`} />
                  {PRIORITY_WORDS[n.priority] && <span className="nw-sr">{PRIORITY_WORDS[n.priority]}: </span>}
                  <span className="nw-grow fl-need__text"><b>{titleWords(n.title)}</b><span className="nw-sm">{ago(n.createdAt)}</span></span>
                  {!DONE_KINDS.has(n.kind) && <Chevron />}
                </a>
                {DONE_KINDS.has(n.kind) && <Key label={`Done: ${titleWords(n.title)}`} onPress={() => void done(n.id)}>Done</Key>}
              </li>
            ))}
            {v.keys.map((k) => (
              <li key={`key-${k.key}`} className="nw-card fl-need">
                <a className="fl-need__open" href="#settings">
                  <span className={`nw-led ${k.daysLeft <= 0 ? 'fl-led--red' : 'nw-led--amber'}`} />
                  <span className="nw-grow fl-need__text"><b>{k.label}</b><span className="nw-sm">Key {keyWhen(k.daysLeft)}</span></span>
                  <Chevron />
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
