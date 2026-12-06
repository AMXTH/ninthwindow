import { Card } from '../ui/Card.tsx';
import { Pill } from '../ui/Pill.tsx';
import { go } from '../router.ts';

/** Stand-in for a screen a later task builds. */
export function Placeholder({ title, note }: { title: string; note?: string }) {
  return (
    <section className="nw-screen">
      <h1 tabIndex={-1}>{title}</h1>
      <Card><p className="nw-body">{note ?? 'This screen is on its way.'}</p></Card>
      <div className="nw-foot">
        <Pill wide onPress={() => go({ name: 'home' })}>Back to start</Pill>
      </div>
    </section>
  );
}
