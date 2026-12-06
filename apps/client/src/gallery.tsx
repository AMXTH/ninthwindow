import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './theme.css';
import { Wordmark } from './ui/Wordmark.tsx';
import { Cube } from './ui/Cube.tsx';
import { Belt } from './ui/Belt.tsx';
import { Card } from './ui/Card.tsx';
import { Key } from './ui/Key.tsx';
import { Pill } from './ui/Pill.tsx';
import { Progress } from './ui/Progress.tsx';
import { HoldButton } from './ui/HoldButton.tsx';
import { Slogan } from './ui/Slogan.tsx';

/** Every primitive on one phone screen, for screenshots and visual review (dev server only: /gallery.html). */
function Gallery() {
  const [ok, setOk] = useState(true);
  const [held, setHeld] = useState(false);
  return (
    <div className="nw-app">
      <header className="nw-row">
        <Cube variant="line" size={26} />
        <Wordmark />
      </header>
      <div className="nw-row" style={{ gap: 14 }}>
        <Cube size={92} title="Pearl cube" />
        <Slogan className="nw-grow nw-slogan--sm" />
      </div>
      <div className="nw-row">
        <Key label="Back" style={{ width: 44 }}>‹</Key>
        <div className="nw-grow"><Progress step={4} total={6} /></div>
        <span className="nw-sm">Step 4 of 6</span>
      </div>
      <Card className="nw-row">
        <div className="nw-grow"><h2>What it's for</h2><p className="nw-sm nw-body">A plant-care tracker that reminds me to water.</p></div>
        <Key tone={ok ? 'mint' : 'light'} label="Looks right" aria-pressed={ok} onPress={() => setOk((v) => !v)}>✓</Key>
      </Card>
      <Card tone="flag" className="nw-row">
        <div className="nw-grow"><h2>What it remembers</h2><p className="nw-sm nw-body">Plant names and last watering date.</p></div>
        <Key tone="flag" label="Flag for a rewrite">✎</Key>
      </Card>
      <Belt stage={held ? 'approved' : 'brief'} />
      <div className="nw-row" style={{ justifyContent: 'space-between' }}>
        <span className="nw-chip">● New</span>
        <span className="nw-chip nw-chip--flag">Needs a look</span>
        <span className="nw-row" style={{ gap: 6 }}><span className="nw-led nw-led--on" /><span className="nw-led nw-led--amber" /><span className="nw-led" /></span>
        <Key tone="dark" label="Next">›</Key>
      </div>
      <div className="nw-foot">
        <div className="nw-row" style={{ gap: 12 }}>
          <Pill style={{ flex: 1 }}>Decline</Pill>
          <HoldButton className="nw-hold--wide" label="Hold to approve" onHold={() => setHeld(true)} />
        </div>
        <p className="nw-sm" style={{ textAlign: 'center' }}>Approving charges the $69 hold and starts the build.</p>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><Gallery /></StrictMode>);
