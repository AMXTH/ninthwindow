import { Key } from '@nw/ui/Key.tsx';
import type { OwnerOrder } from '../api.ts';
import { hoursUntil, soonStamp, stamp, useBuildCall } from './parts.tsx';

/** 'handover-b4.zip' from 'nw-abcdefghij/handover-b4.zip' */
const fileName = (path: string) => path.split('/').pop() ?? path;

/**
 * The handover (delivered, ready, not sent): the checked final app to open, the zip, the countdown to the send, and
 * Send to client. The server also sends it by itself once the wait (Settings) has passed.
 */
export function HandoverPanel({ order, onChanged }: { order: OwnerOrder; onChanged: () => void | Promise<void> }) {
  const h = order.handover;
  const { busy, error, call } = useBuildCall(order.order.id, onChanged);
  if (!h) return null;
  const b = order.build;
  const sending = !!h.sentAt || (b?.kind === 'deliver' && (b.status === 'starting' || b.status === 'running'));
  return (
    <section className="nw-card fl-handover" aria-labelledby={`${order.order.id}-handover`}>
      <h2 id={`${order.order.id}-handover`}>Handover</h2>
      <p className="nw-body">Ready {stamp(h.readyAt)}. Check the final app, then send it to the client.</p>
      <div className="fl-keys">
        {h.finalUrl && <a className="nw-key nw-key--dark" href={h.finalUrl} target="_blank" rel="noopener noreferrer">Open final app</a>}
      </div>
      {h.zipPath && <p className="nw-sm">Handover file: {fileName(h.zipPath)} (every delivered version, with the install steps)</p>}
      {h.zipPath && (h.versions?.length ?? 0) > 0 && (
        <>
          <p className="nw-sm">Versions in the file:</p>
          <ul className="fl-plain" aria-label="Versions in the file" data-testid="zip-versions">
            {h.versions!.map((v) => (
              <li key={v.tag} className="nw-sm">
                {v.kind === 'first' ? 'First build' : `Round ${v.round}`}{v.deliveredAt ? ` · delivered ${stamp(v.deliveredAt)}` : ''}
              </li>
            ))}
          </ul>
        </>
      )}
      {sending ? (
        <p className="nw-body" role="status">Sending to the client…</p>
      ) : (
        <>
          {h.autoSendAt && (
            <>
              <p className="nw-body" data-testid="auto-send">Sends by itself at {soonStamp(h.autoSendAt)}</p>
              {hoursUntil(h.autoSendAt) > 0 && <p className="nw-sm">That is in {hoursUntil(h.autoSendAt)} h. A reminder comes an hour before.</p>}
            </>
          )}
          <Key act="click" tone="dark" disabled={busy} onPress={() => void call({ action: 'send_handover' })}>Send to client</Key>
        </>
      )}
      {error && <p className="nw-error" role="alert">{error}</p>}
    </section>
  );
}
