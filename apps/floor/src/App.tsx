import { useEffect, useState } from 'react';
import { Card } from '@nw/ui/Card.tsx';
import { Pill } from '@nw/ui/Pill.tsx';
import { Key } from '@nw/ui/Key.tsx';
import { canonicalHash, useRoute, type Route } from './router.ts';
import { declinePasskey, registerPasskey, startAuth, useSession } from './auth.ts';
import { ownerFetch, OwnerError } from './api.ts';
import { useFloorProbe } from './devtools/probe.ts';
import { SignIn } from './screens/SignIn.tsx';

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

  return (
    <main className="nw-app" aria-busy={status === 'loading'}>
      {status === 'signedOut' && <SignIn />}
      {status === 'signedIn' && (
        <>
          {offerPasskey && <PasskeyOffer />}
          <Screen route={route} />
        </>
      )}
    </main>
  );
}

/** Placeholders until the screens arrive (Plan 2 Task 12). The Floor checks the session with the server. */
function Screen({ route }: { route: Route }) {
  switch (route.name) {
    case 'floor': return <FloorCheck />;
    case 'orders': return <section className="nw-screen"><h1>Orders</h1></section>;
    case 'order': return <section className="nw-screen"><h1>Order</h1></section>;
    case 'settings': return <section className="nw-screen"><h1>Settings</h1></section>;
  }
}

function FloorCheck() {
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  useEffect(() => {
    let live = true;
    ownerFetch('owner-floor', { body: '{}' })
      .then(() => live && setState('ready'))
      .catch((e: unknown) => {
        // 401/403 have already signed out
        if (live && !(e instanceof OwnerError && (e.status === 401 || e.status === 403))) setState('failed');
      });
    return () => { live = false; };
  }, []);
  return (
    <section className="nw-screen">
      <h1>Floor</h1>
      <p aria-live="polite">{state === 'loading' ? 'Loading…' : state === 'ready' ? 'Signed in.' : "Couldn't reach the server. Try again in a moment."}</p>
    </section>
  );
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
