import { useEffect, useState } from 'react';
import { api, ApiError } from '../api.ts';
import { go } from '../router.ts';
import { useFlow } from '../state.ts';
import { useSync } from '../sync.ts';
import { pickUpRoute } from '../flow.ts';
import { Card } from '../ui/Card.tsx';
import { Pill } from '../ui/Pill.tsx';
import { QUESTIONS } from '@ninthwindow/shared';

type Phase = 'loading' | 'gone' | 'offline' | 'error';

/**
 * `#resume-<token>` from the "saved for later" or day-5 email: loads the draft from the server into this phone,
 * then replaces the address with the next unanswered question, so the token leaves the address bar (and history).
 */
export function Resume({ token }: { token: string }) {
  const [phase, setPhase] = useState<Phase>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setPhase('loading');
    api.resumeDraft(token).then((d) => {
      if (!live) return;
      const f = useFlow.getState();
      f.setResumeToken(token);
      f.setAnswers(d.answers ?? {});
      f.setUploads(d.uploads);
      f.setSummary(d.summary ? { cards: d.summary.cards, fallback: false } : null);
      f.setPlan(d.plan);
      useSync.setState({ status: 'ok' });
      go(pickUpRoute(useFlow.getState().answers), { replace: true });
    }, (e: unknown) => {
      if (!live) return;
      const err = e instanceof ApiError ? e : new ApiError(0, 'network');
      setPhase(err.status === 404 || err.status === 410 ? 'gone' : err.status === 0 ? 'offline' : 'error');
    });
    return () => { live = false; };
  }, [token, attempt]);

  const startAgain = () => {
    useFlow.getState().reset();
    go({ name: 'q', id: QUESTIONS[0]!.id }, { replace: true });
  };

  if (phase === 'loading') {
    return (
      <section className="nw-screen" aria-busy="true">
        <h1 tabIndex={-1}>Welcome back</h1>
        <p className="nw-body" role="status">Opening your saved answers…</p>
      </section>
    );
  }
  const gone = phase === 'gone';
  return (
    <section className="nw-screen">
      <h1 tabIndex={-1}>{gone ? 'This link has run out' : "We couldn't open your answers"}</h1>
      <Card>
        <p className="nw-body">
          {gone ? 'Links to saved answers work for 7 days, and we delete the answers within 14 days. It only takes a few minutes to start again.'
            : phase === 'offline' ? "You're offline. Connect and try again." : 'Something went wrong on our side. Please try again.'}
        </p>
      </Card>
      <div className="nw-foot">
        {gone
          ? <Pill tone="dark" wide onPress={startAgain}>Start again</Pill>
          : <Pill tone="dark" wide onPress={() => setAttempt((n) => n + 1)}>Try again</Pill>}
      </div>
    </section>
  );
}
