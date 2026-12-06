import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api.ts';
import { useFlow } from '../state.ts';
import { isOffline, syncDraft } from '../sync.ts';
import { Key } from '../ui/Key.tsx';
import { Pill } from '../ui/Pill.tsx';
import { Sheet } from '../ui/Sheet.tsx';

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
 * "Save for later": a sheet (ui/Sheet.tsx) that asks for an email and saves the draft with it. The server
 * emails the resume link (at most 3 an hour per address). The resume token is never shown here.
 */
export function SaveSheet({ onClose }: { onClose: () => void }) {
  const [email, setEmail] = useState(() => useFlow.getState().email);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const fieldId = useId();
  const errId = useId();

  useEffect(() => { if (sentTo) body.current?.querySelector<HTMLButtonElement>('[data-done]')?.focus(); }, [sentTo]);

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
    <Sheet title="Save for later" onClose={onClose}>
      <div ref={body} style={{ display: 'contents' }}>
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
            <label className="nw-label" htmlFor={fieldId}>Email</label>
            <input
              ref={input}
              id={fieldId}
              data-autofocus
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
    </Sheet>
  );
}
