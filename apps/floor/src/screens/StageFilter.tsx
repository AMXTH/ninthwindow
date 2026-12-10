import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { Key } from '@nw/ui/Key.tsx';
import type { Stage } from '../api.ts';
import { Chevron } from './parts.tsx';
import { STAGES, STAGE_STYLE, STAGE_WORDS } from './stages.ts';

type Props = {
  /** The chosen stage, or null for All. */
  value: Stage | null;
  /** Orders per stage. Undefined while the list is loading or after an error: the counts show a dash, not 0. */
  counts?: Partial<Record<Stage, number>>;
  onPick: (stage: Stage | null) => void;
};

const Dot = ({ stage }: { stage: Stage }) => <span className="fl-dot" style={{ background: STAGE_STYLE[stage].dot }} aria-hidden="true" />;

/**
 * The fold-out stage filter: one dark button showing the current choice, which fans out All and the eight stages
 * (each with its dot, word and count) and folds back when one is picked or Escape is pressed.
 */
export function StageFilter({ value, counts, onPick }: Props) {
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const fanId = useId();
  // a stage missing from a loaded list has 0 orders; no list at all gives no count
  const countOf = (s: Stage) => (counts ? (counts[s] ?? 0) : undefined);
  const total = counts ? STAGES.reduce((n, s) => n + (counts[s] ?? 0), 0) : undefined;
  const choices: { stage: Stage | null; word: string; n: number | undefined }[] = [
    { stage: null, word: 'All', n: total },
    ...STAGES.map((s) => ({ stage: s, word: STAGE_WORDS[s]!, n: countOf(s) })),
  ];
  // the fan folds under the finger or key, so focus moves back to the toggle rather than dropping to the body
  const fold = () => {
    setOpen(false);
    toggleRef.current?.focus();
  };
  const pick = (s: Stage | null) => {
    fold();
    onPick(s);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' && open) {
      e.stopPropagation();
      fold();
    }
  };
  return (
    <div className="fl-filter" role="group" aria-label="Stage" onKeyDown={onKeyDown}>
      <Key
        ref={toggleRef}
        tone="dark"
        className="fl-filter__toggle"
        aria-expanded={open}
        aria-controls={fanId}
        aria-label={`Stage: ${value ? STAGE_WORDS[value] : 'All'}`}
        onPress={() => setOpen((o) => !o)}
      >
        <span className="fl-filter__now">{value && <Dot stage={value} />}{value ? STAGE_WORDS[value] : 'All'}</span>
        <Chevron />
      </Key>
      <div className="fl-fan" id={fanId} data-open={open}>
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
                act="click"
                onPress={() => pick(c.stage)}
              >
                {c.stage && <Dot stage={c.stage} />}
                {c.word} <b>{c.n ?? '–'}</b>
              </Key>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
