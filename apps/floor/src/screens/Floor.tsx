import { useId, useState } from 'react';
import { Card } from '@nw/ui/Card.tsx';
import { Key } from '@nw/ui/Key.tsx';
import { ownerFetch, type FloorView, type OrderRow, type OwnerSettings } from '../api.ts';
import { autoWords, briefOverdue, Chevron, dueWords, failWords, GearIcon, hoursUntil, Loading, longDay, roundBadge, StagePill, titleWords, useOwner } from './parts.tsx';
import { STAGES, STAGE_WORDS } from './stages.ts';

/** On the line always lists these, even at 0; the other stages only when an order sits there. */
const ALWAYS_SHOWN = ['submitted', 'brief', 'approved'];

/** Segments in the briefs-owed meter, and how close a due brief turns its segment amber. */
const SEGMENTS = 8;
const SOON_HOURS = 12;
/** Needs-you kinds whose work happens outside the app, so they carry a Done key (the AI alerts: in the Anthropic Console). */
const DONE_KINDS = new Set(['stuck', 'refund_needed', 'preview_refund', 'ai_limit', 'ai_spend']);

/** Needs-you kinds that are about the brief being owed. */
const BRIEF_KINDS = new Set(['new_order', 'brief_due']);

/** A YYYY-MM-DD date a year on (29 Feb becomes 28 Feb). */
export function yearOn(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const day = m === 2 && d === 29 ? 28 : d;
  return `${y + 1}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const ledFor = (priority: number) => (priority >= 2 ? 'fl-led--red' : priority === 1 ? 'nw-led--amber' : 'nw-led--on');

/**
 * The plan 3a-3 rows (draft_ready, draft_failed, preview_refund): the server's title "<words>: #<n>[ · Fits|Trimmed]"
 * split into the words (bold) and the order line, and each kind's own light: a draft that fits mint, a trimmed one
 * amber, a failed one red, the $20 refund purple (it is done in Stripe, so it carries Done).
 */
const SPLIT_KINDS = new Set(['draft_ready', 'draft_failed', 'preview_refund']);
export function needRow(n: { kind: string; title: string; priority: number }): { head: string; sub: string | null; led: string } {
  const m = SPLIT_KINDS.has(n.kind) ? /^(.*?): (#\d+.*)$/.exec(n.title) : null;
  if (!m) return { head: titleWords(n.title), sub: null, led: ledFor(n.priority) };
  const [, head, line] = m as unknown as [string, string, string];
  if (n.kind === 'draft_failed') return { head, sub: line, led: 'fl-led--red' };
  if (n.kind === 'preview_refund') return { head, sub: `${line} · brief went without the preview`, led: 'fl-led--purple' };
  return { head, sub: line, led: /Trimmed/.test(line) ? 'nw-led--amber' : 'nw-led--on' };
}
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
 * Key dates are not alerts: their Done key means "I renewed it" and asks for the new expiry date (KeyRow).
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
  // orders whose brief is overdue: their Needs you cards turn red (same test as the orders list)
  const lateOrders = new Set((owed.data?.orders ?? []).filter((o) => briefOverdue(o.nextDeadline)).map((o) => o.id));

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
            <ul className="fl-line__counts" aria-label="Orders by stage">
              {STAGES.filter((st) => v.line[st] > 0 || ALWAYS_SHOWN.includes(st)).map((st) => (
                <li key={st}>
                  <a href={`#orders-${st}`} aria-label={`${STAGE_WORDS[st]}: ${v.line[st]}`}>
                    <b>{v.line[st]}</b>
                    <StagePill stage={st} />
                  </a>
                </li>
              ))}
            </ul>
          </Card>

          <Queues queues={v.queues} />

          <div className="fl-head"><h2>Needs you</h2><a href="#orders" className="fl-link">All orders</a></div>
          {doneError && <p className="nw-error" role="alert">{doneError}</p>}
          {rows.length === 0 && v.keys.length === 0 && <p className="nw-sm">Nothing needs you right now.</p>}
          <ul className="fl-needs" aria-label="Needs you">
            {rows.map((n) => {
              const r = needRow(n);
              return (
                <li key={n.id} className={`nw-card fl-need${n.orderId && lateOrders.has(n.orderId) && BRIEF_KINDS.has(n.kind) ? ' fl-overdue' : ''}`}>
                  <a className="fl-need__open" href={n.orderId ? `#order-${n.orderId}` : '#orders'}>
                    <span className={`nw-led ${r.led}`} />
                    {PRIORITY_WORDS[n.priority] && <span className="nw-sr">{PRIORITY_WORDS[n.priority]}: </span>}
                    <span className="nw-grow fl-need__text"><b>{r.head}</b>
                      <span className="nw-sm">{r.sub ? `${r.sub} · ${ago(n.createdAt)}` : ago(n.createdAt)}</span>
                      {n.orderId && lateOrders.has(n.orderId) && BRIEF_KINDS.has(n.kind) && <span className="fl-due">Brief overdue</span>}</span>
                    {!DONE_KINDS.has(n.kind) && <Chevron />}
                  </a>
                  {DONE_KINDS.has(n.kind) && <Key label={`Done: ${titleWords(n.title)}`} onPress={() => void done(n.id)}>Done</Key>}
                </li>
              );
            })}
            {v.keys.map((k) => <KeyRow key={`key-${k.key}`} k={k} onSaved={floor.reload} />)}
          </ul>
        </>
      )}
    </section>
  );
}

/**
 * A key date due for renewal. Done opens a "New expiry date" field (the old date plus a year) with Save and Cancel.
 * Save writes the settings' key dates with only this key's date changed, then reloads the Floor: the row leaves once
 * the new date is more than 5 days away. Failures are said on the row.
 */
function KeyRow({ k, onSaved }: { k: FloorView['keys'][number]; onSaved: () => void }) {
  const [date, setDate] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  const save = async () => {
    if (!date) return setError('Choose the new expiry date.');
    setBusy(true);
    setError(null);
    try {
      const s = await ownerFetch<OwnerSettings>('owner-settings', { method: 'GET' });
      if (!s.keyDates.some((x) => x.key === k.key)) throw new Error('gone');
      const keyDates = s.keyDates.map((x) => (x.key === k.key ? { ...x, expires: date } : x));
      await ownerFetch('owner-settings', { body: JSON.stringify({ keyDates }) });
      setDate(null);
      onSaved();
    } catch (e) {
      setError(e instanceof Error && e.message === 'gone' ? 'This key date was removed in Settings.' : failWords(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="nw-card fl-need fl-need--key">
      <div className="fl-need__row">
        <a className="fl-need__open" href="#settings">
          <span className={`nw-led ${k.daysLeft <= 0 ? 'fl-led--red' : 'nw-led--amber'}`} />
          <span className="nw-grow fl-need__text"><b>{k.label}</b><span className="nw-sm">Key {keyWhen(k.daysLeft)}</span></span>
        </a>
        {date === null && <Key label={`Done: ${k.label}`} onPress={() => { setError(null); setDate(yearOn(k.expires)); }}>Done</Key>}
      </div>
      {date !== null && (
        <div className="fl-renew" role="group" aria-label={`Renewed ${k.label}`}>
          <label className="nw-label" htmlFor={id}>New expiry date</label>
          <input id={id} className="nw-field" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          <div className="nw-row">
            <Key tone="dark" className="nw-grow" disabled={busy} onPress={() => void save()}>Save</Key>
            <Key disabled={busy} onPress={() => { setDate(null); setError(null); }}>Cancel</Key>
          </div>
        </div>
      )}
      {error && <p className="nw-error fl-renew__error" role="alert">{error}</p>}
    </li>
  );
}

/** Builds (approved orders waiting for their first build) and Changes (open rounds, oldest due first); an empty queue is not shown. */
function Queues({ queues }: { queues: FloorView['queues'] }) {
  const builds = queues?.builds ?? [];
  const changes = queues?.changes ?? [];
  return (
    <>
      {builds.length > 0 && <Card className="fl-queue" data-testid="queue-builds">
        <h2>Builds</h2>
        <ul className="fl-plain" aria-label="Builds">
          {builds.map((b) => (
            <li key={b.orderId}>
              <a className="fl-queue__row" href={`#order-${b.orderId}`}>
                <span className="nw-grow fl-need__text">
                  <b>#{b.number} · {b.firstName || 'Client'}</b>
                  <span className="nw-sm">
                    {b.dueAt ? dueWords(b.dueAt) : 'no promise date'}{b.autoStartsAt ? ` · ${autoWords(b.autoStartsAt)}` : ''}
                  </span>
                </span>
                <Chevron />
              </a>
            </li>
          ))}
        </ul>
      </Card>}
      {changes.length > 0 && <Card className="fl-queue" data-testid="queue-changes">
        <h2>Changes</h2>
        <ul className="fl-plain" aria-label="Changes">
          {changes.map((c) => (
            <li key={`${c.orderId}-${c.round}`}>
              <a className="fl-queue__row" href={`#order-${c.orderId}`}>
                <span className="nw-grow fl-need__text">
                  <b>#{c.number} · {c.firstName || 'Client'}</b>
                  <span className="nw-sm">{roundBadge(c.round, c.status)}</span>
                  <span className="nw-sm">
                    {c.dueAt ? dueWords(c.dueAt) : ''}{c.autoStartsAt ? `${c.dueAt ? ' · ' : ''}${autoWords(c.autoStartsAt)}` : ''}
                  </span>
                </span>
                <Chevron />
              </a>
            </li>
          ))}
        </ul>
      </Card>}
    </>
  );
}
