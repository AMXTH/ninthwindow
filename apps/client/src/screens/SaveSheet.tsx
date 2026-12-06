import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api.ts';
import { useFlow } from '../state.ts';
import { isOffline, syncDraft } from '../sync.ts';
import { Key } from '../ui/Key.tsx';
import { Pill } from '../ui/Pill.tsx';

/** Same rule as draft-save (EMAIL_RE): something@something.something, no spaces. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function errorText(e: unknown): string {
  const err = e instanceof ApiError ? e : new ApiError(0, 'network');
  if (err.code === 'bad_email') return 'Check the email address and try again.';
  if (err.status === 429) return 'Too many tries just now. Wait a minute, then try again.';
  if (isOffline(err)) {
    return "You're offline. Your answers are saved on this phone; send the link when you're back.";
  }
  return "We couldn't send the link just now. Your answers are saved on this phone; try again in a moment.";
}

/**
 * "Save for later": a sheet that rises from the bottom, asks for an email and saves the draft with it. The server
 * emails the resume link (at most 3 an hour per address). The resume token is never shown here.
 */
export function SaveSheet({ onClose }: { onClose: () => void }) {
  const [email, setEmail] = useState(() => useFlow.getState().email);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const errId = useId();

  // focus moves into the sheet, Escape closes it, and focus returns to where it was
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    let before = document.activeElement as HTMLElement | null;
    // after the press that opened the sheet has finished focusing its own key (which gets focus back on close)
    const raf = requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) before = document.activeElement as HTMLElement;
      input.current?.focus();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return close.current();
      if (e.key !== 'Tab' || !sheet.current) return;
      // keep Tab inside the sheet
      const items = [...sheet.current.querySelectorAll<HTMLElement>('button:not(:disabled), input, [tabindex="0"]')];
      if (!items.length) return;
      const first = items[0]!, last = items[items.length - 1]!;
      const inside = sheet.current.contains(document.activeElement);
      if (e.shiftKey && (document.activeElement === first || !inside)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !inside)) { e.preventDefault(); first.focus(); }
    };
    addEventListener('keydown', onKey);
    return () => { cancelAnimationFrame(raf); removeEventListener('keydown', onKey); before?.focus?.(); };
  }, []);
  useEffect(() => { if (sentTo) sheet.current?.querySelector<HTMLButtonElement>('[data-done]')?.focus(); }, [sentTo]);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    const addr = email.trim();
    if (!EMAIL.test(addr)) {
      setError('Check the email address and try again.');
      input.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    // through the same queue as every other save, so a save in flight finishes first and there is one draft
    const r = await syncDraft({ email: addr });
    setBusy(false);
    if (r.ok) {
      api.track('save', useFlow.getState().source);
      setSentTo(addr);
    } else setError(errorText(r.error));
  };

  return (
    // closes on click, not pointerdown, so the tap's own click cannot land on the answer underneath
    <div className="nw-sheet-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={sheet} className="nw-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <span className="nw-sheet__grip" aria-hidden="true" />
        <h2 id={titleId}>Save for later</h2>
        {sentTo ? (
          <>
            <p className="nw-body" aria-live="polite">
              We've sent a link to <b>{sentTo}</b>. Open it on any phone to pick up where you left off.
            </p>
            <p className="nw-sm">We'll keep this for 7 days.</p>
            <Pill tone="dark" wide data-done onPress={onClose}>Done</Pill>
          </>
        ) : (
          <form className="nw-sheet__form" onSubmit={submit} noValidate>
            <p className="nw-body">We'll email you a link back to your answers.</p>
            <label className="nw-label" htmlFor={`${titleId}-email`}>Email</label>
            <input
              ref={input}
              id={`${titleId}-email`}
              className="nw-field"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              value={email}
              onChange={(e) => { setEmail(e.target.value); setError(null); }}
              aria-invalid={!!error || undefined}
              aria-describedby={error ? errId : undefined}
              maxLength={254}
            />
            {error && <p id={errId} className="nw-error" role="alert">{error}</p>}
            <p className="nw-sm">We'll keep this for 7 days.</p>
            <div className="nw-row nw-sheet__keys">
              <Key className="nw-pill" act="click" onPress={onClose}>Not now</Key>
              <Pill tone="dark" className="nw-grow" disabled={busy} onPress={() => void submit()}>
                {busy ? 'Sending…' : 'Send me the link'}
              </Pill>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
