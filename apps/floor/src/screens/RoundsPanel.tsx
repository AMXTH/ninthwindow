import { useId, useState } from 'react';
import { Card } from '@nw/ui/Card.tsx';
import { Key } from '@nw/ui/Key.tsx';
import { Sheet } from '@nw/ui/Sheet.tsx';
import type { OwnerOrder, Round, RoundNote } from '../api.ts';
import { phoneCheckOpen, PhoneCheck } from './PhoneCheck.tsx';
import { dueWords, roundBadge, stamp, useBuildCall } from './parts.tsx';

const MAX_REASON = 500;
const MAX_NOTE = 2_000;
const OPEN = new Set(['queued', 'building', 'testing']);

/** 'round 2', 'rounds 1 and 2', 'rounds 1, 2 and 3' */
export function roundWords(numbers: number[]): string {
  const n = [...numbers].sort((a, b) => a - b);
  if (n.length <= 1) return `round ${n[0] ?? ''}`.trim();
  return `rounds ${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
}

const TAG_WORDS: Record<string, string> = {
  style: 'Style', layout: 'Layout', wording: 'Wording', feature: 'Feature', bug: 'Bug', praise: 'Praise', complaint: 'Complaint', other: 'Other',
};

/** One flagged line's Strike (with a reason) and Let through keys, or the ruling already made. */
function Ruling({ note, canRule, rule, busy }: {
  note: RoundNote; canRule: boolean; busy: boolean; rule: (ruling: 'struck' | 'let_through', reason?: string) => void;
}) {
  const [striking, setStriking] = useState(false);
  const [reason, setReason] = useState('');
  const id = useId();
  if (note.ruling) {
    return (
      <p className="nw-sm" data-testid="ruling">
        {note.ruling === 'struck' ? 'Struck' : 'Let through'}{note.rulingReason ? `: ${note.rulingReason}` : ''}
      </p>
    );
  }
  if (!canRule) return null;
  return (
    <div className="fl-rule">
      <div className="fl-keys">
        <Key act="click" disabled={busy} onPress={() => setStriking((s) => !s)}>Strike</Key>
        <Key act="click" disabled={busy} onPress={() => rule('let_through')}>Let through</Key>
      </div>
      {striking && (
        <div className="fl-rule__reason">
          <label className="nw-label" htmlFor={id}>Why strike it? The client sees this.</label>
          <input id={id} className="nw-field" value={reason} maxLength={MAX_REASON} onChange={(e) => setReason(e.target.value)} />
          <Key act="click" tone="dark" disabled={busy || reason.trim() === ''} onPress={() => rule('struck', reason.trim())}>Strike this line</Key>
        </div>
      )}
    </div>
  );
}

function RoundCard({ round, busy, rule }: {
  round: Round; busy: boolean; rule: (noteId: number, ruling: 'struck' | 'let_through', reason?: string) => void;
}) {
  const open = OPEN.has(round.status);
  const canRule = round.status === 'queued' || round.status === 'testing';
  return (
    <Card className="fl-round" data-testid={`round-${round.number}`}>
      <div className="nw-row">
        <h3 className="nw-grow">{roundBadge(round.number, round.status)}</h3>
      </div>
      <p className="nw-sm">
        Sent {stamp(round.sentAt)}
        {open && round.dueAt ? ` · back by ${stamp(round.dueAt)} (${dueWords(round.dueAt)})` : ''}
        {round.status === 'delivered' && round.deliveredAt ? ` · Delivered ${stamp(round.deliveredAt)}` : ''}
      </p>
      <ul className="fl-plain fl-notes" aria-label={`Round ${round.number} lines`}>
        {round.notes.map((n) => (
          <li key={n.id} className={`fl-note${n.flagged ? ' fl-note--flag' : ''}`}>
            <p className="nw-body">{n.text}</p>
            <p className="nw-sm">
              {n.kind === 'question' ? 'Question' : 'Change'}{n.tag ? ` · ${TAG_WORDS[n.tag] ?? n.tag}` : ''}
              {n.flagged && <b className="fl-flagword"> · Flagged{n.reason ? `: ${n.reason}` : ''}</b>}
            </p>
            {n.photoUrl && (
              <a href={n.photoUrl} target="_blank" rel="noopener noreferrer" className="fl-note__photo">
                <img src={n.photoUrl} alt="The client's photo for this line" loading="lazy" />
              </a>
            )}
            {n.flagged && <Ruling note={n} canRule={canRule} busy={busy} rule={(r, why) => rule(n.id, r, why)} />}
          </li>
        ))}
      </ul>
      {round.rawWords?.trim() && (
        <details className="fl-words">
          <summary>What they said</summary>
          <p className="nw-body fl-words__text">{round.rawWords}</p>
        </details>
      )}
    </Card>
  );
}

/**
 * A delivered order: the client's rounds (number, status, due countdown, lines with tag and amber flag, Strike with a
 * reason or Let through on flagged lines, the raw words collapsed), the keys that move them on (Build the changes, Stop,
 * Deliver the changes), Close job and Disconnect the client's app. Once the handover is ready, HandoverPanel takes over.
 */
export function RoundsPanel({ order, onChanged }: { order: OwnerOrder; onChanged: () => void | Promise<void> }) {
  const o = order.order;
  const { busy, error, call } = useBuildCall(o.id, onChanged);
  const [closing, setClosing] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [sendingBack, setSendingBack] = useState(false);
  const [sendNote, setSendNote] = useState('');
  const sendId = useId();
  const rounds = order.rounds ?? [];
  const queued = rounds.filter((r) => r.status === 'queued');
  const building = rounds.some((r) => r.status === 'building');
  const testing = rounds.some((r) => r.status === 'testing');
  const keys = order.keysActive ?? 0;
  const handoverBuilding = !!order.closingAt && !order.handover;
  const lastHandoverFailed = order.build?.kind === 'handover' && (order.build.status === 'failed' || order.build.status === 'stopped');
  const running = order.build?.status === 'starting' || order.build?.status === 'running';
  const handoverRunning = order.build?.kind === 'handover' && running;
  const deliverRunning = order.build?.kind === 'deliver' && running;
  const testingNumbers = rounds.filter((r) => r.status === 'testing').map((r) => r.number);
  const openNumbers = rounds.filter((r) => r.status === 'queued' || r.status === 'building').map((r) => r.number);
  // what the closed job is waiting for, in plain words (the handover starts only when no round is open)
  const closedLine = `Job closed ${order.closingAt ? stamp(order.closingAt) : ''}.`;
  const waitingWords = lastHandoverFailed && !running
    ? `The handover build ${order.build?.status === 'stopped' ? 'was stopped' : 'failed'}.`
    : openNumbers.length > 0 ? `The handover starts once ${roundWords([...openNumbers, ...testingNumbers])} ${openNumbers.length + testingNumbers.length > 1 ? 'are' : 'is'} built and delivered.`
    : testingNumbers.length > 0 ? `Deliver ${roundWords(testingNumbers)} to start the handover.`
    : 'The handover starts shortly.';

  const rule = (noteId: number, ruling: 'struck' | 'let_through', reason?: string) =>
    void call({ action: 'rule', noteId, ruling, ...(reason ? { reason } : {}) });
  const disconnect = () => {
    setDisconnecting(false);
    void call<{ revoked: number }>({ action: 'revoke_keys' }, (r) => setNote(`Disconnected ${r.revoked} ${r.revoked === 1 ? 'phone' : 'phones'}.`));
  };
  const closeJob = () => {
    setClosing(false);
    void call<{ handover: string }>({ action: 'close' }, (r) => setNote(
      r.handover === 'rounds_open' ? 'Closing. The handover starts when the open rounds are delivered.' : 'Closing. The handover is being built and checked.'));
  };

  return (
    <section className="nw-card fl-rounds" aria-labelledby={`${o.id}-rounds`}>
      <h2 id={`${o.id}-rounds`}>Rounds of changes</h2>
      {rounds.length === 0 && <p className="nw-sm">No rounds yet.</p>}
      {order.roundsLeft && <p className="nw-sm">{order.roundsLeft.perDay ? `${order.roundsLeft.left} left today` : `${order.roundsLeft.left} left on the plan`}</p>}
      {rounds.map((r) => <RoundCard key={r.id} round={r} busy={busy} rule={rule} />)}

      <div className="fl-keys">
        {queued.length > 0 && !building && !running && (
          <Key act="click" tone="dark" disabled={busy} onPress={() => void call({ action: 'start' })}>Build the changes</Key>
        )}
        {(building || handoverRunning) && <Key disabled={busy} onPress={() => void call({ action: 'stop' })}>Stop</Key>}
        {testing && order.previewUrl && (
          <a className="nw-key nw-key--dark" href={order.previewUrl} target="_blank" rel="noopener noreferrer">Open preview</a>
        )}
        {testing && !running && <Key act="click" tone="mint" disabled={busy || phoneCheckOpen(order)} onPress={() => void call({ action: 'deliver' })}>Deliver the changes</Key>}
        {testing && !running && <Key act="click" disabled={busy} onPress={() => setSendingBack((s) => !s)}>Send back</Key>}
      </div>
      {testing && !running && <PhoneCheck order={order} onChanged={onChanged} />}
      {deliverRunning && testingNumbers.length > 0 && <p className="nw-body" role="status">Delivering {roundWords(testingNumbers)}…</p>}
      {testing && !running && sendingBack && (
        <div className="fl-build__plan">
          <label className="nw-label" htmlFor={sendId}>What should change?</label>
          <textarea id={sendId} className="nw-field fl-build__note" value={sendNote} maxLength={MAX_NOTE} onChange={(e) => setSendNote(e.target.value)} />
          <p className="nw-sm">{sendNote.length.toLocaleString('en-US')} / {MAX_NOTE.toLocaleString('en-US')} characters</p>
          <Key act="click" tone="dark" disabled={busy} onPress={() => void call({ action: 'start', ...(sendNote.trim() ? { note: sendNote } : {}) }, () => { setSendingBack(false); setSendNote(''); })}>
            Build again
          </Key>
        </div>
      )}

      {handoverBuilding && (
        <div className="fl-build__state">
          {handoverRunning
            ? <p className="nw-body" role="status">{closedLine} Building the handover…</p>
            : <p className="nw-body">{closedLine} {waitingWords}</p>}
          {lastHandoverFailed && !running && (
            <Key disabled={busy} onPress={() => void call({ action: 'close' })}>Try the handover again</Key>
          )}
        </div>
      )}
      {!order.closingAt && (
        <Key disabled={busy} onPress={() => setClosing(true)}>Close job</Key>
      )}
      {keys > 0 && (
        <Key act="click" disabled={busy} onPress={() => setDisconnecting(true)}>
          Disconnect the client's app ({keys} paired)
        </Key>
      )}
      {note && <p className="fl-ok" role="status">{note}</p>}
      {error && <p className="nw-error" role="alert">{error}</p>}

      {disconnecting && (
        <Sheet title={keys > 0 ? `Disconnect ${keys} ${keys === 1 ? 'phone' : 'phones'}?` : "Disconnect the client's app?"} onClose={() => setDisconnecting(false)}
          description="The client can't send notes from those phones until they pair again.">
          <Key act="click" tone="dark" onPress={disconnect}>Disconnect</Key>
          <Key act="click" onPress={() => setDisconnecting(false)}>Not yet</Key>
        </Sheet>
      )}
      {closing && (
        <Sheet title="Close this job?" onClose={() => setClosing(false)}
          description="The client can't send more rounds. The app is packed up, checked by you, then sent to them. Open rounds are delivered first.">
          <Key tone="dark" onPress={closeJob}>Close job</Key>
          <Key onPress={() => setClosing(false)}>Not yet</Key>
        </Sheet>
      )}
    </section>
  );
}
