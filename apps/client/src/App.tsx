import { useEffect, useRef } from 'react';
import { QUESTIONS } from '@ninthwindow/shared';
import { useRoute, go, canonicalHash, hrefOf, type Route } from './router.ts';
import { useFlow } from './state.ts';
import { api } from './api.ts';
import { syncWhenOnline } from './sync.ts';
import { isFresh } from './flow.ts';
import { Wordmark } from './ui/Wordmark.tsx';
import { Cube } from './ui/Cube.tsx';
import { PearlHero } from './ui/PearlHero.tsx';
import { stepOf } from './flow.ts';
import { Home } from './screens/Home.tsx';
import { Question } from './screens/Question.tsx';
import { References } from './screens/References.tsx';
import { Resume } from './screens/Resume.tsx';
import { SyncBanner } from './screens/SyncBanner.tsx';
import { Summary } from './screens/Summary.tsx';
import { Plan } from './screens/Plan.tsx';
import { Paid } from './screens/Paid.tsx';
import { Order } from './screens/Order.tsx';
import { Intro, useIntro } from './screens/Intro.tsx';

const FIRST_QUESTION = QUESTIONS[0]!.id;

function Screen({ route }: { route: Route }) {
  switch (route.name) {
    case 'home': return <Home />;
    case 'q': return <Question key={route.id} id={route.id} />;
    case 'refs': return <References />;
    case 'summary': return <Summary />;
    case 'plan': return <Plan />;
    // one instance across #paid-<id> → #paid (the id leaves the address once the link arrives)
    case 'paid': return <Paid sessionId={route.sessionId} />;
    case 'order': return <Order key={route.token} token={route.token} />;
    case 'resume': return <Resume key={route.token} token={route.token} />;
    case 'start': return null; // redirected below
  }
}

export function App() {
  const route = useRoute();
  const setSource = useFlow((s) => s.setSource);
  const href = hrefOf(route);
  const first = useRef(true);
  const answers = useFlow((s) => s.answers);
  const introOpen = useIntro((s) => s.open);
  const heroStep = route.name === 'q' ? stepOf(route.id, answers).step : route.name === 'refs' ? stepOf('refs', answers).step : null;

  // Unknown or invalid links become #home in the URL bar too (replace: Back does not return to them).
  useEffect(() => {
    const fix = canonicalHash(location.hash);
    if (fix) location.replace(fix);
  }, [route]);

  // A widget app's link skips Home: remember where the client came from, count a start (a fresh questionnaire only),
  // open the first question.
  useEffect(() => {
    if (route.name !== 'start') return;
    setSource(route.app);
    if (isFresh(useFlow.getState().answers)) {
      api.track('start', route.app);
      useIntro.getState().show();
    }
    go({ name: 'q', id: FIRST_QUESTION }, { replace: true });
  }, [route, setSource]);

  // A save that failed offline is retried when the browser comes back online.
  useEffect(() => syncWhenOnline(), []);

  // Each new screen starts at the top and screen readers hear its heading (not on the first load).
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    window.scrollTo(0, 0);
    document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true });
  }, [href]);

  return (
    <div className="nw-app">
      <header className="nw-row">
        <a href="#home" aria-label="NinthWindow, start" className="nw-row nw-lockup" style={{ textDecoration: 'none', borderRadius: 8 }}>
          <Cube variant="line" size={28} /><Wordmark />
        </a>
      </header>
      {heroStep !== null && <PearlHero step={heroStep} />}
      <SyncBanner />
      <main className="nw-screen">
        <Screen route={route} />
      </main>
      {introOpen && <Intro />}
    </div>
  );
}
