import { useEffect } from 'react';
import { api } from '../api.ts';
import { go } from '../router.ts';
import { useFlow } from '../state.ts';
import { isFresh, pickUpRoute } from '../flow.ts';
import { Factory } from '../art/Factory.tsx';
import { Slogan } from '../ui/Slogan.tsx';
import { Pill } from '../ui/Pill.tsx';

/** Counted once per page load, so React's double effects in development and Back to Home do not inflate the funnel. */
let opened = false;

/** The front door: the factory, the slogan and Begin. */
export function Home() {
  useEffect(() => {
    if (opened) return;
    opened = true;
    api.track('open', useFlow.getState().source);
  }, []);

  const begin = () => {
    const { answers, source } = useFlow.getState();
    if (isFresh(answers)) api.track('start', source); // a client picking up again is not a new start
    go(pickUpRoute(answers));
  };

  return (
    <section className="nw-screen nw-home">
      <div className="nw-home__stage">
        <div className="nw-home__art"><Factory /></div>
        <Slogan />
        <Pill tone="dark" wide className="nw-home__begin" onPress={begin}>Begin</Pill>
      </div>
    </section>
  );
}
