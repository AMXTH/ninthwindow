import { useState } from 'react';
import { Card } from '@nw/ui/Card.tsx';
import { Key } from '@nw/ui/Key.tsx';
import { ownerFetch, OwnerError } from '../api.ts';
import { failWords } from './parts.tsx';

/** The test ideas owner-order offers ({ sample }); ids mirror SAMPLE_IDEAS in supabase/functions/_shared/testDraft.ts. */
export const SAMPLES: { id: string; label: string; note: string }[] = [
  { id: 'plants', label: 'Plant watering list', note: 'Fits as it is' },
  { id: 'chores', label: 'Family chore chart', note: 'Needs trimming: logins, sync between phones' },
  { id: 'workout', label: 'Workout interval timer', note: 'Has reminders' },
];

type Made = { link: string };

/** Asks owner-order for a fresh questionnaire draft and shows its link (a tap, so no pop-up blocker gets in the way). */
function useMake() {
  const [made, setMade] = useState<Made | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const make = async (body: unknown) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setMade(null);
    try {
      setMade(await ownerFetch<Made>('owner-order', { body: JSON.stringify(body) }));
    } catch (e) {
      setError(e instanceof OwnerError && e.code === 'not_test' ? 'Only test orders can be reused.' : failWords(e));
    } finally {
      setBusy(false);
    }
  };
  return { made, busy, error, make };
}

function Opened({ made, error }: { made: Made | null; error: string | null }) {
  return (
    <>
      {error && <p className="nw-error" role="alert">{error}</p>}
      {made && (
        <>
          <a className="nw-key nw-key--dark" href={made.link} target="_blank" rel="noopener noreferrer">Open the questionnaire</a>
          <p className="nw-sm">Every answer is filled in. Check them, then pay as usual. The link works for 7 days.</p>
        </>
      )}
    </>
  );
}

/**
 * Reuse these answers (test orders only): a fresh questionnaire with this order's answers and summary filled in, so the
 * same idea can be ordered again without typing it. Photos are not copied; link references are.
 */
export function ReuseAnswers({ orderId }: { orderId: string }) {
  const { made, busy, error, make } = useMake();
  return (
    <div className="fl-reuse">
      <Key act="click" disabled={busy} onPress={() => void make({ orderId, action: 'reuse' })}>
        {busy ? 'Making the link…' : 'Reuse these answers'}
      </Key>
      <Opened made={made} error={error} />
    </div>
  );
}

/** Settings: ready-made test ideas, each opening the questionnaire with every answer filled in. */
export function TestIdeasCard() {
  const { made, busy, error, make } = useMake();
  const [picked, setPicked] = useState<string | null>(null);
  return (
    <Card className="fl-set">
      <h2>Test ideas</h2>
      <p className="nw-sm">Start a test order without the questionnaire. Pick an idea, then open it on the client site.</p>
      {SAMPLES.map((x) => (
        <Key key={x.id} act="click" disabled={busy} onPress={() => { setPicked(x.id); void make({ sample: x.id }); }}>
          {busy && picked === x.id ? 'Making the link…' : `${x.label} (${x.note})`}
        </Key>
      ))}
      <Opened made={made} error={error} />
    </Card>
  );
}
