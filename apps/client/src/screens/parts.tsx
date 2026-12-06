import type { ReactNode } from 'react';
import { Key } from '../ui/Key.tsx';
import { Progress } from '../ui/Progress.tsx';

/** Top of a questionnaire screen: the Back key and the progress track, with the step announced politely. */
export function StepBar({ step, total, onBack, text }: { step: number; total: number; onBack: () => void; text: string }) {
  return (
    <div className="nw-row nw-stepbar">
      <Key label="Back" onPress={onBack}><Chevron dir="left" /></Key>
      <div className="nw-grow"><Progress step={step} total={total} label="Your progress" valueText={text} /></div>
      <span className="nw-sm nw-stepbar__count" aria-hidden="true">{step} of {total}</span>
      <span className="nw-sr" aria-live="polite">{text}</span>
    </div>
  );
}

/** The foot of a questionnaire screen: Save for later beside the main Next key. */
export function FlowFoot({ onSave, children }: { onSave: () => void; children: ReactNode }) {
  return (
    <div className="nw-foot nw-flowfoot">
      <Key className="nw-pill nw-flowfoot__save" onPress={onSave} aria-haspopup="dialog">Save for later</Key>
      {children}
    </div>
  );
}

export function Chevron({ dir }: { dir: 'left' | 'right' }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.6"
      strokeLinecap="round" strokeLinejoin="round">
      <path d={dir === 'left' ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7'} />
    </svg>
  );
}
