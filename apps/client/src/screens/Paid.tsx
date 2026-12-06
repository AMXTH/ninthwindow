import { useEffect, useState } from 'react';
import { api, ApiError } from '../api.ts';
import { go } from '../router.ts';
import { useFlow } from '../state.ts';
import { useSync } from '../sync.ts';
import { Card } from '../ui/Card.tsx';
import { Key } from '../ui/Key.tsx';
import { Pill } from '../ui/Pill.tsx';

/** How often to ask for the order link, and for how long, before pointing at the inbox. */
const POLL_MS = 2000;
const GIVE_UP_MS = 60_000;

type Phase = 'waiting' | 'ready' | 'inbox';

/**
 * Where Stripe Checkout returns (`#paid-<Checkout Session id>`). Thanks the client by name, then asks `order-link`
 * every 2 s, for up to a minute, for the order the webhook makes, and offers **Open my order page**. After that, or
 * with no session id, it points at the inbox (the order email carries the same link).
 *
 * The draft leaves this phone here: the first name is read once into this screen, then `useFlow.reset()` clears the
 * email, name, answers and resume token from storage.
 */
export function Paid({ sessionId }: { sessionId?: string }) {
  const [firstName] = useState(() => useFlow.getState().firstName.trim());
  const [phase, setPhase] = useState<Phase>(sessionId ? 'waiting' : 'inbox');
  const [token, setToken] = useState<string | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    useFlow.getState().reset();
    useSync.setState({ status: 'ok' });
  }, []);

  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    let next: number | undefined;
    setPhase('waiting');
    const stop = (p: Phase) => {
      if (!live) return;
      live = false;
      window.clearTimeout(next);
      window.clearTimeout(giveUp);
      setPhase(p);
    };
    const giveUp = window.setTimeout(() => stop('inbox'), GIVE_UP_MS);
    const poll = async () => {
      try {
        const r = await api.orderLink(sessionId);
        if (!live) return;
        setToken(r.orderToken);
        stop('ready');
      } catch (e) {
        if (!live) return;
        // 410: too long after the order was made; the email has the link. Anything else (not yet, offline): ask again.
        if (e instanceof ApiError && e.status === 410) return stop('inbox');
        next = window.setTimeout(() => void poll(), POLL_MS);
      }
    };
    void poll();
    return () => {
      live = false;
      window.clearTimeout(next);
      window.clearTimeout(giveUp);
    };
  }, [sessionId, round]);

  return (
    <section className="nw-screen nw-paid">
      <div className="nw-paid__stamp" aria-hidden="true"><span className="nw-led nw-led--on" /></div>
      <div className="nw-question__head">
        <h1 tabIndex={-1}>{firstName ? `Thank you, ${firstName}.` : 'Thank you.'}</h1>
        <p className="nw-body">Your order link is in your inbox.</p>
      </div>
      <Card className="nw-paid__card">
        {phase === 'waiting' && (
          <p className="nw-row nw-body" role="status"><span className="nw-spin" aria-hidden="true" />Getting your order page ready…</p>
        )}
        {phase === 'ready' && <p className="nw-body" role="status">Your order page is ready. Your brief arrives within 72 hours.</p>}
        {phase === 'inbox' && (
          <div className="nw-paid__inbox">
            <p className="nw-body" role="status">Check your inbox — it can take a minute.</p>
            {sessionId && <Key className="nw-pill" act="click" onPress={() => setRound((n) => n + 1)}>Check again</Key>}
          </div>
        )}
      </Card>
      <div className="nw-foot">
        {phase === 'ready' && token && <Pill tone="dark" wide onPress={() => go({ name: 'order', token })}>Open my order page</Pill>}
      </div>
    </section>
  );
}
