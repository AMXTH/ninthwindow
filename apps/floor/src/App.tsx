import { useEffect, useRef, useState } from 'react';
import './floor.css';
import { Card } from '@nw/ui/Card.tsx';
import { Pill } from '@nw/ui/Pill.tsx';
import { Key } from '@nw/ui/Key.tsx';
import { canonicalHash, useRoute, type Route } from './router.ts';
import { declinePasskey, registerPasskey, signOut, startAuth, useSession } from './auth.ts';
import { ownerFetch, type OwnerSettings } from './api.ts';
import { createIdleTimer, DEFAULT_IDLE_MINUTES, useIdleMinutes } from './idle.ts';
import { useFloorProbe } from './devtools/probe.ts';
import { SignIn } from './screens/SignIn.tsx';
import { Floor } from './screens/Floor.tsx';
import { Orders } from './screens/Orders.tsx';
import { Order } from './screens/Order.tsx';
import { ClientData } from './screens/ClientData.tsx';
import { Plan } from './plan/Plan.tsx';
import { Settings } from './screens/Settings.tsx';
import { BottomBar } from './screens/parts.tsx';
import { StillThere } from './screens/StillThere.tsx';

/**
 * The Floor's shell: sign-in until there is a session, then the screen for the route. A sign-out (or a 401/403 from
 * any owner call) shows SignIn again without touching the address, so the owner comes back to the same screen.
 */
export function App() {
  const status = useSession((s) => s.status);
  const offerPasskey = useSession((s) => s.offerPasskey);
  const route = useRoute();

  useEffect(() => { void startAuth(); }, []);

  // Unknown routes become #floor in the address too, once signed in (an email link's tokens are read first).
  useEffect(() => {
    if (status !== 'signedIn') return;
    const c = canonicalHash(location.hash);
    if (c) location.replace(c);
  }, [status, route]);

  useEffect(() => {
    useFloorProbe.getState().set(status !== 'signedIn' ? { screen: 'signin' }
      : route.name === 'order' ? { screen: 'order', orderId: route.id } : { screen: route.name });
  }, [status, route]);

  const warning = useIdleSignOut(status === 'signedIn');

  return (
    <main className="nw-app" aria-busy={status === 'loading'}>
      {status === 'signedOut' && <SignIn />}
      {status === 'signedIn' && (
        <>
          {offerPasskey && <PasskeyOffer />}
          <Screen route={route} />
          <BottomBar route={route} />
          {warning.warn && <StillThere onHere={warning.here} />}
        </>
      )}
    </main>
  );
}

/**
 * Idle sign-out, only while signed in. Loads settings.idle_minutes (every device follows it), then watches for touches,
 * keys and scrolls; a phone left hidden longer than that signs out when it comes back. `warn` shows "Still there?" for the
 * last 30 seconds; `here` is any sign of life.
 */
function useIdleSignOut(on: boolean) {
  const minutes = useIdleMinutes((s) => s.minutes);
  const [warn, setWarnState] = useState(false);
  const warning = useRef(false);
  const setWarn = (w: boolean) => { warning.current = w; setWarnState(w); };
  const [timer, setTimer] = useState<ReturnType<typeof createIdleTimer> | null>(null);

  // settings.idle_minutes: on sign-in (one retry), and again whenever the page becomes visible, so a change made on
  // another device is picked up.
  useEffect(() => {
    if (!on) return;
    let live = true;
    const load = async () => {
      for (let attempt = 0; attempt < 2 && live; attempt++) {
        try {
          const s = await ownerFetch<OwnerSettings>('owner-settings', { method: 'GET' });
          if (live) useIdleMinutes.getState().set(s.idleMinutes ?? DEFAULT_IDLE_MINUTES);
          return;
        } catch { /* try once more, then keep what we have; a 401 has already signed out */ }
      }
    };
    void load();
    const onVisible = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { live = false; document.removeEventListener('visibilitychange', onVisible); };
  }, [on]);

  useEffect(() => {
    if (!on) return;
    const t = createIdleTimer({
      minutes, warnSeconds: 30, now: Date.now,
      onWarn: () => setWarn(true),
      onSignOut: () => {
        setWarn(false);
        void signOut(`Signed out after ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} without activity.`);
      },
    });
    setTimer(t);
    // While "Still there?" shows, only the sheet's own click (`here`) dismisses it, so the tap's click cannot land underneath.
    const activity = () => { if (warning.current) return; t.activity(); };
    let hiddenAt: number | null = null;
    const visibility = () => {
      if (document.visibilityState === 'hidden') hiddenAt = Date.now();
      else if (hiddenAt !== null) { const since = hiddenAt; hiddenAt = null; t.resume(since); }
    };
    const opts = { passive: true, capture: true } as const;
    // input and composition: dictation and keyboards that type without a keydown
    const events = ['pointerdown', 'keydown', 'input', 'compositionupdate', 'scroll', 'wheel', 'touchmove'] as const;
    for (const e of events) addEventListener(e, activity, opts);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      t.stop();
      setTimer(null);
      setWarn(false);
      for (const e of events) removeEventListener(e, activity, opts);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [on, minutes]);

  return { warn, here: () => { timer?.activity(); setWarn(false); } };
}

/** The screen for the route. Each order gets its own instance, so nothing carries over from the last one. */
function Screen({ route }: { route: Route }) {
  switch (route.name) {
    case 'floor': return <Floor />;
    case 'orders': return <Orders />;
    case 'order': return <Order key={route.id} id={route.id} />;
    case 'clients': return <ClientData />;
    case 'plan': return <Plan view={route.view} />;
    case 'settings': return <Settings />;
  }
}

/** Once, after an email-link sign-in, when the account has no passkey: register this phone's fingerprint. */
function PasskeyOffer() {
  const [phase, setPhase] = useState<'ask' | 'busy' | 'done'>('ask');
  const [error, setError] = useState<string | null>(null);
  const setUp = async () => {
    setPhase('busy');
    setError(null);
    try {
      await registerPasskey();
      setPhase('done');
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work. Try again.");
      setPhase('ask');
    }
  };
  if (phase === 'done') {
    return (
      <Card role="status" style={{ display: 'grid', gap: 10 }}>
        <p style={{ margin: 0 }}>Fingerprint saved. Use it next time.</p>
        <Key onPress={declinePasskey}>OK</Key>
      </Card>
    );
  }
  return (
    <Card style={{ display: 'grid', gap: 10 }}>
      <p style={{ margin: 0 }}>Sign in with your fingerprint next time?</p>
      {error && <p className="nw-error" role="alert">{error}</p>}
      <Pill tone="dark" wide disabled={phase === 'busy'} onPress={() => void setUp()}>Set up fingerprint</Pill>
      <Key disabled={phase === 'busy'} onPress={declinePasskey}>Not now</Key>
    </Card>
  );
}
