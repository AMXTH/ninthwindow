import { useState } from 'react';
import { Key } from '@nw/ui/Key.tsx';
import type { Stage } from '../api.ts';
import { Chevron } from './parts.tsx';
import { STAGES, STAGE_STYLE, STAGE_WORDS } from './stages.ts';

type Props = {
  /** The chosen stage, or null for All. */
  value: Stage | null;
  counts: Partial<Record<Stage, number>>;
  onPick: (stage: Stage | null) => void;
};

const Dot = ({ stage }: { stage: Stage }) => <span className="fl-dot" style={{ background: STAGE_STYLE[stage].dot }} aria-hidden="true" />;

/**
 * The fold-out stage filter: one dark button showing the current choice, which fans out All and the eight stages
 * (each with its dot, word and count) and folds back when one is picked.
 */
export function StageFilter({ value, counts, onPick }: Props) {
  const [open, setOpen] = useState(false);
  const total = STAGES.reduce((n, s) => n + (counts[s] ?? 0), 0);
  const choices: { stage: Stage | null; word: string; n: number }[] = [
    { stage: null, word: 'All', n: total },
    ...STAGES.map((s) => ({ stage: s, word: STAGE_WORDS[s]!, n: counts[s] ?? 0 })),
  ];
  const pick = (s: Stage | null) => {
    setOpen(false);
    onPick(s);
  };
  return (
    <div className="fl-filter" role="group" aria-label="Stage">
      <Key tone="dark" className="fl-filter__toggle" aria-expanded={open} aria-label={`Stage: ${value ? STAGE_WORDS[value] : 'All'}`} onPress={() => setOpen((o) => !o)}>
        <span className="fl-filter__now">{value && <Dot stage={value} />}{value ? STAGE_WORDS[value] : 'All'}</span>
        <Chevron />
      </Key>
      <div className="fl-fan" data-open={open}>
        <div className="fl-fan__in">
          <div className="fl-fan__row">
            {choices.map((c, i) => (
              <Key
                key={c.word}
                tone={c.stage === value ? 'mint' : 'light'}
                className="fl-choice"
                style={{ ['--i' as string]: i }}
                aria-pressed={c.stage === value}
                tabIndex={open ? 0 : -1}
                onPress={() => pick(c.stage)}
              >
                {c.stage && <Dot stage={c.stage} />}
                {c.word} <b>{c.n}</b>
              </Key>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
