import { useEffect, useId, useMemo, useState } from 'react';
import { MAX_BRIEF_CHARS, parseMarkdown } from '@ninthwindow/shared';
import { Markdown } from '@nw/ui/Markdown.tsx';
import { Key } from '@nw/ui/Key.tsx';
import { Pill } from '@nw/ui/Pill.tsx';
import { safeStorage } from '@nw/lib/storage.ts';
import { ownerFetch, OwnerError, type BriefAnswer, type OwnerOrder } from '../api.ts';
import { failWords } from './parts.tsx';

const MAX_PDF = 8 * 1024 * 1024;
/** A JSON body with an 8 MB PDF in it: as long as a FormData upload may take. */
const UPLOAD_TIMEOUT_MS = 120_000;
export const draftKey = (orderId: string) => `nw-floor-brief-${orderId}`;
/** localStorage (or memory when it is blocked), read synchronously. */
const store = safeStorage() as Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const STALE = 'This brief changed on another device. Check it and send again.';

const ERROR_WORDS: Record<string, string> = {
  wrong_stage: "This order isn't waiting on a brief.",
  not_paid: "This order isn't paid and held, so a brief can't go yet.",
  not_found: 'This order no longer exists.',
  bad_request: "The brief couldn't be read. Check it and try again.",
  limit: 'All 3 changes are used. Confirm to send it beyond the 3 changes.',
};

/** The PDF's bytes as base64, as owner-brief takes them. */
const toBase64 = (f: File) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
  r.onerror = () => reject(r.error);
  r.readAsDataURL(f);
});

/**
 * Writes and sends the brief (owner-brief). Paste the Markdown written in the Claude app, with a live preview of what
 * the client will see, or upload a PDF (at most 8 MB). The pasted draft is kept on this phone under
 * `nw-floor-brief-<orderId>` until it is sent, so a reload or a sign-in in between loses nothing.
 * The first send is "Send brief"; each later one uses one of the client's 3 changes. Past the third it asks first and
 * sends with force. After a send `onSent` runs (the order screen reloads and returns to the top); a brief sent meanwhile
 * from another device answers stale: `onStale` reloads the order to check, and the screen stays where it is.
 */
export function BriefComposer({ order, onSent, onStale }: { order: OwnerOrder['order']; onSent: () => void; onStale: () => void }) {
  const [tab, setTab] = useState<'text' | 'pdf'>('text');
  const [text, setText] = useState(() => store.getItem(draftKey(order.id)) ?? '');
  const [pdf, setPdf] = useState<File | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const ids = { tabs: useId(), text: useId(), count: useId(), file: useId() };

  useEffect(() => {
    if (text) store.setItem(draftKey(order.id), text);
    else store.removeItem(draftKey(order.id));
  }, [text, order.id]);

  const blocks = useMemo(() => parseMarkdown(text), [text]);
  const beyond = order.briefChanges >= 3;
  const label = order.briefVersion === 0 ? 'Send brief'
    : beyond ? 'Send updated brief (beyond the 3 changes)' : 'Send updated brief (uses 1 of 3)';
  const tooLong = text.length > MAX_BRIEF_CHARS;
  const ready = tab === 'text' ? text.trim() !== '' && !tooLong : pdf !== null;

  const pick = (f: File | undefined) => {
    setPdfError(null);
    setPdf(null);
    if (!f) return;
    if (f.type !== 'application/pdf') return setPdfError('Choose a PDF file.');
    if (f.size > MAX_PDF) return setPdfError('That PDF is over 8 MB. Make it smaller and try again.');
    setPdf(f);
  };

  const send = async (force: boolean) => {
    if (busy || !ready) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const content = tab === 'text' ? { markdown: text } : { pdfBase64: await toBase64(pdf!) };
      const r = await ownerFetch<BriefAnswer>('owner-brief', {
        body: JSON.stringify({ orderId: order.id, expectedVersion: order.briefVersion, ...content, ...(force ? { force: true } : {}) }),
        ...(tab === 'pdf' ? { timeoutMs: UPLOAD_TIMEOUT_MS } : {}),
      });
      setConfirming(false);
      if (tab === 'text') setText('');
      else setPdf(null);
      setDone(`Sent. Emailed ${r.emailed ? '✓' : '—'} · Texted ${r.texted ? '✓' : '—'}`);
      onSent();
    } catch (e) {
      if (e instanceof OwnerError && e.code === 'stale') {
        setConfirming(false);
        setError(STALE);
        onStale();
      } else if (e instanceof OwnerError && e.code === 'limit') {
        setConfirming(true);
        setError(ERROR_WORDS.limit!);
      } else {
        setError(e instanceof OwnerError && ERROR_WORDS[e.code] ? ERROR_WORDS[e.code]! : failWords(e));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="nw-card fl-brief" aria-labelledby={`${ids.tabs}-h`}>
      <h2 id={`${ids.tabs}-h`}>The brief</h2>
      <p className="nw-sm">
        {order.briefVersion === 0 ? 'Not sent yet.' : `Version ${order.briefVersion} sent · ${order.briefChanges} of 3 changes used${beyond ? ' (final)' : ''}.`}
      </p>
      <div className="fl-tabs" role="tablist" aria-label="Brief as">
        <Key role="tab" aria-selected={tab === 'text'} tone={tab === 'text' ? 'dark' : 'light'} onPress={() => setTab('text')}>Paste text</Key>
        <Key role="tab" aria-selected={tab === 'pdf'} tone={tab === 'pdf' ? 'dark' : 'light'} onPress={() => setTab('pdf')}>Upload PDF</Key>
      </div>

      {tab === 'text' ? (
        <div className="fl-brief__pane" role="tabpanel" aria-label="Paste text">
          <label className="nw-label" htmlFor={ids.text}>Brief text (Markdown, as written in the Claude app)</label>
          <textarea id={ids.text} className="nw-field fl-brief__text" value={text} aria-describedby={ids.count}
            onChange={(e) => { setText(e.target.value); setDone(null); }} />
          <p id={ids.count} className={tooLong ? 'nw-error' : 'nw-sm'}>
            {text.length.toLocaleString('en-US')} / {MAX_BRIEF_CHARS.toLocaleString('en-US')} characters{tooLong ? ': too long to send' : ''}
          </p>
          {text.trim() && (
            <div className="fl-preview" aria-label="Preview" role="region">
              <p className="nw-label">Preview: what the client sees</p>
              <Markdown blocks={blocks} />
            </div>
          )}
        </div>
      ) : (
        <div className="fl-brief__pane" role="tabpanel" aria-label="Upload PDF">
          <label className="nw-label" htmlFor={ids.file}>The brief as a PDF (at most 8 MB)</label>
          <input id={ids.file} type="file" accept="application/pdf" className="fl-file" onChange={(e) => pick(e.target.files?.[0])} />
          {pdf && <p className="nw-sm">{pdf.name} · {(pdf.size / 1024 / 1024).toFixed(1)} MB</p>}
          {pdfError && <p className="nw-error" role="alert">{pdfError}</p>}
        </div>
      )}

      {error && <p className="nw-error" role="alert">{error}</p>}
      {done && <p className="fl-ok" role="status">{done}</p>}
      {confirming ? (
        <div className="fl-confirm" role="group" aria-label="Confirm">
          <p>This is beyond the 3 changes. The client's count stays at final. Send it anyway?</p>
          <div className="nw-row">
            <Pill tone="dark" className="nw-grow" disabled={busy || !ready} onPress={() => void send(true)}>Send anyway</Pill>
            <Key disabled={busy} onPress={() => { setConfirming(false); setError(null); }}>Cancel</Key>
          </div>
        </div>
      ) : (
        <Pill tone="dark" wide disabled={busy || !ready} onPress={() => (beyond ? setConfirming(true) : void send(false))}>
          {busy ? 'Sending…' : label}
        </Pill>
      )}
    </section>
  );
}
