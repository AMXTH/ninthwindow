import { useState } from 'react';
import { Wordmark } from '@nw/ui/Wordmark.tsx';
import { Pill } from '@nw/ui/Pill.tsx';
import { Key } from '@nw/ui/Key.tsx';
import { emailMeALink, signInWithPasskey, useSession } from '../auth.ts';

/**
 * The only screen a signed-out phone sees. The fingerprint (a passkey) is the normal way in; the email link is the
 * recovery for a new or wiped phone, and always goes to the owner's own address.
 */
export function SignIn() {
  const notice = useSession((s) => s.notice);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (act: () => Promise<void>, after?: () => void) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await act();
      after?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="nw-screen" aria-label="Sign in">
      <div style={{ flex: 1, display: 'grid', placeContent: 'center', justifyItems: 'center', gap: 8, padding: '32px 0' }}>
        <Wordmark size={34} />
        <p style={{ margin: 0, font: '600 13px/1.2 var(--font)', color: 'var(--mute)', letterSpacing: '.12em', textTransform: 'uppercase' }}>Floor</p>
      </div>
      {error ? <p className="nw-error" role="alert">{error}</p> : notice && <p role="status" style={{ margin: 0 }}>{notice}</p>}
      <div className="nw-foot">
        <Pill tone="dark" wide disabled={busy} onPress={() => void run(signInWithPasskey)}>Sign in with your fingerprint</Pill>
        <Key disabled={busy || sent} onPress={() => void run(emailMeALink, () => setSent(true))}>
          {sent ? 'Check your email.' : 'Email me a login link'}
        </Key>
      </div>
    </section>
  );
}
