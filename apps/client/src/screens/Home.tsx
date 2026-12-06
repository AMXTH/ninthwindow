import { useEffect } from 'react';
import { api } from '../api.ts';
import { go } from '../router.ts';
import { useFlow } from '../state.ts';
import { pickUpRoute } from '../flow.ts';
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
    api.track('start', useFlow.getState().source);
    go(pickUpRoute(useFlow.getState().answers));
  };

  return (
    <section className="nw-screen nw-home">
      <div className="nw-home__stage">
        <div className="nw-home__art"><Factory /></div>
        <Slogan />
      </div>
      <div className="nw-foot">
        <Pill tone="dark" wide onPress={begin}>Begin</Pill>
      </div>
    </section>
  );
}
