import { useEffect, useState } from 'react';
import { api, ApiError } from '../api.ts';
import { go } from '../router.ts';
import { useFlow } from '../state.ts';
import { useSync } from '../sync.ts';
import { Card } from '../ui/Card.tsx';
import { Key } from '../ui/Key.tsx';
import { Pill } from '../ui/Pill.tsx';
import { Belt } from '../ui/Belt.tsx';
import { Cube } from '../ui/Cube.tsx';

/** How often to ask for the order link, and for how long, before pointing at the inbox. */
const POLL_MS = 2000;
const GIVE_UP_MS = 60_000;

type Phase = 'waiting' | 'ready' | 'inbox';

/** This tab's paid visit: the Checkout Session id (taken out of the address once the link arrives) and the first
 * name (cleared from localStorage by then), so a reload of `#paid` still works. Gone when the tab closes. */
const PAID_KEY = 'nw.paid';
type PaidVisit = { sessionId: string; firstName: string };
function readVisit(): PaidVisit | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(PAID_KEY) ?? 'null') as Partial<PaidVisit> | null;
    return v && typeof v.sessionId === 'string' ? { sessionId: v.sessionId, firstName: String(v.firstName ?? '') } : null;
  } catch { return null; }
}
function keepVisit(v: PaidVisit) {
  try { sessionStorage.setItem(PAID_KEY, JSON.stringify(v)); } catch { /* storage blocked: a reload just shows the inbox note */ }
}

/**
 * Where Stripe Checkout returns (`#paid-<Checkout Session id>`). Thanks the client by name, then asks `order-link`
 * every 2 s, for up to a minute, for the order the webhook makes, and offers **Open my order page**. After that, or
 * with no session id, it points at the inbox (the order email carries the same link).
 *
 * The draft leaves this phone only once the payment is confirmed (order-link answers 200, or 410 for an order made
 * long ago): then `useFlow.reset()` clears the email, name, answers and resume token from storage. A plain or made-up
 * `#paid` link never wipes a draft; a `#paid-<id>` visit marks the draft as paid (`paidSession`) until then, so a slow
 * webhook cannot lead to a second payment unnoticed (Plan). The first name is read into this screen first. Once the link arrives the address
 * becomes plain `#paid` (the session id stays in this tab's sessionStorage), so it is not left in the address bar.
 */
export function Paid({ sessionId: fromRoute }: { sessionId?: string }) {
  const [visit] = useState<PaidVisit | null>(() => {
    const stored = readVisit();
    if (fromRoute) {
      const v = { sessionId: fromRoute, firstName: stored?.sessionId === fromRoute ? stored.firstName : useFlow.getState().firstName.trim() };
      keepVisit(v);
      useFlow.getState().setPaidSession(fromRoute); // Plan blocks a second checkout until this order is confirmed
      return v;
    }
    return stored;
  });
  const sessionId = visit?.sessionId;
  const firstName = visit?.firstName ?? '';
  const [phase, setPhase] = useState<Phase>(sessionId ? 'waiting' : 'inbox');
  const [token, setToken] = useState<string | null>(null);
  const [round, setRound] = useState(0);

  /** The payment is confirmed: forget the draft on this phone. */
  const paid = () => {
    useFlow.getState().reset();
    useSync.setState({ status: 'ok' });
  };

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
        paid();
        setToken(r.orderToken);
        stop('ready');
        go({ name: 'paid' }, { replace: true }); // the session id leaves the address bar
      } catch (e) {
        if (!live) return;
        // 410: too long after the order was made; the email has the link. Anything else (not yet, offline): ask again.
        if (e instanceof ApiError && e.status === 410) { paid(); return stop('inbox'); }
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
      <div className="nw-paid__cube" aria-hidden="true"><Cube variant="pearl" size={150} /></div>
      <div className="nw-question__head">
        <h1 tabIndex={-1}>{firstName ? `Thank you, ${firstName}.` : 'Thank you.'}</h1>
        <p className="nw-body">Your order link is in your inbox.</p>
      </div>
      <Belt stage="submitted" />
      <Card className="nw-paid__card">
        {phase === 'waiting' && (
          <p className="nw-row nw-body" role="status"><span className="nw-spin" aria-hidden="true" />Getting your order page ready…</p>
        )}
        {phase === 'ready' && <p className="nw-body" role="status">Your order page is ready. Your brief arrives in up to 72 hours, often sooner.</p>}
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
