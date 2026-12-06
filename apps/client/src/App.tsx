import { useEffect } from 'react';
import { QUESTIONS } from '@ninthwindow/shared';
import { useRoute, go, canonicalHash, type Route } from './router.ts';
import { useFlow } from './state.ts';
import { Wordmark } from './ui/Wordmark.tsx';
import { Cube } from './ui/Cube.tsx';
import { Placeholder } from './screens/Placeholder.tsx';

const FIRST_QUESTION = QUESTIONS[0]!.id;

function Screen({ route }: { route: Route }) {
  switch (route.name) {
    case 'home':
      return (
        <section className="nw-screen" style={{ alignItems: 'center', textAlign: 'center', justifyContent: 'center' }}>
          <Cube size={180} title="NinthWindow" />
          <h1>Your own app, made for you.</h1>
        </section>
      );
    case 'q': return <Placeholder title="A few questions" note={`Question: ${route.id}`} />;
    case 'refs': return <Placeholder title="References" />;
    case 'summary': return <Placeholder title="Here's your app, in brief" />;
    case 'plan': return <Placeholder title="Pick your plan" />;
    case 'paid': return <Placeholder title="Thank you" note="Your order link is in your inbox." />;
    case 'order': return <Placeholder title="Your order" />;
    case 'resume': return <Placeholder title="Welcome back" note="Opening your saved answers." />;
    case 'start': return null; // redirected below
  }
}

export function App() {
  const route = useRoute();
  const setSource = useFlow((s) => s.setSource);

  // Unknown or invalid links become #home in the URL bar too (replace: Back does not return to them).
  useEffect(() => {
    const fix = canonicalHash(location.hash);
    if (fix) location.replace(fix);
  }, [route]);

  // A widget app's link skips Home: remember where the client came from and open the first question.
  useEffect(() => {
    if (route.name !== 'start') return;
    setSource(route.app);
    go({ name: 'q', id: FIRST_QUESTION }, { replace: true });
  }, [route, setSource]);

  return (
    <div className="nw-app">
      <header className="nw-row">
        <a href="#home" aria-label="NinthWindow, start" style={{ textDecoration: 'none', borderRadius: 8 }}><Wordmark /></a>
      </header>
      <main className="nw-screen">
        <Screen route={route} />
      </main>
    </div>
  );
}
