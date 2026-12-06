import { useEffect, useId, useRef, useState } from 'react';
import { QUESTIONS } from '@ninthwindow/shared';
import { go } from '../router.ts';
import { useFlow } from '../state.ts';
import { syncDraft } from '../sync.ts';
import { isShown, nextQuestionId, pickUpRoute, prevQuestionId, stepOf } from '../flow.ts';
import { Key } from '../ui/Key.tsx';
import { Pill } from '../ui/Pill.tsx';
import { Card } from '../ui/Card.tsx';
import { Chevron, FlowFoot, StepBar } from './parts.tsx';
import { SaveSheet } from './SaveSheet.tsx';

export { nextQuestionId } from '../flow.ts';

/** How long typing rests before it is written to this phone's copy. */
const DEBOUNCE_MS = 400;

/** "yes" → "Yes": options double as stored values, so only the label is capitalised. */
const label = (o: string) => o.charAt(0).toUpperCase() + o.slice(1);

/**
 * One question per screen. Typing is kept on this phone 400 ms after the last keystroke (and at once on Next, Back
 * or leaving); Next also saves the draft to the server. Mount with `key={id}` so each question starts fresh.
 */
export function Question({ id }: { id: string }) {
  const q = QUESTIONS.find((x) => x.id === id)!;
  const answers = useFlow((s) => s.answers);
  const setAnswer = useFlow((s) => s.setAnswer);
  const stored = answers[id];
  const [text, setText] = useState(typeof stored === 'string' ? stored : '');
  const [saving, setSaving] = useState(false);
  const pending = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const h1Id = useId();
  const helpId = useId();

  const flush = () => {
    window.clearTimeout(timer.current);
    if (pending.current !== null) {
      setAnswer(id, pending.current);
      pending.current = null;
    }
  };
  // leaving the screen (or the tab being closed) never loses the last keystrokes
  useEffect(() => {
    addEventListener('pagehide', flush);
    return () => { removeEventListener('pagehide', flush); flush(); };
  }, [id]);

  // a question these answers hide (an old link, or a branch turned off) is not the place to be
  useEffect(() => {
    const a = useFlow.getState().answers;
    if (!isShown(id, a)) go(pickUpRoute(a), { replace: true });
  }, [id]);

  const onType = (v: string) => {
    setText(v);
    pending.current = v;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, DEBOUNCE_MS);
  };

  const onNext = () => {
    flush();
    const a = useFlow.getState().answers;
    const nxt = nextQuestionId(id, a);
    void syncDraft();
    go(nxt ? { name: 'q', id: nxt } : { name: 'refs' });
  };
  const onBack = () => {
    flush();
    const prev = prevQuestionId(id, useFlow.getState().answers);
    go(prev ? { name: 'q', id: prev } : { name: 'home' });
  };

  const { step, total } = stepOf(id, answers);
  const choice = q.kind === 'choice' || q.kind === 'multi';
  const picked = (o: string) => (Array.isArray(stored) ? (stored as string[]).includes(o) : stored === o);
  const pick = (o: string) => {
    if (q.kind === 'multi') {
      const cur = Array.isArray(stored) ? (stored as string[]) : [];
      setAnswer(id, cur.includes(o) ? cur.filter((x) => x !== o) : [...cur, o]);
    } else setAnswer(id, o);
  };

  return (
    <section className="nw-screen nw-question">
      <StepBar step={step} total={total} onBack={onBack} text={`Step ${step} of ${total}`} />
      <div className="nw-question__head">
        <h1 id={h1Id} tabIndex={-1}>{q.prompt}</h1>
        {q.help && <p id={helpId} className="nw-body nw-question__help">{q.help}</p>}
      </div>

      {choice ? (
        <div className="nw-options" role={q.kind === 'multi' ? 'group' : 'radiogroup'} aria-labelledby={h1Id}>
          {q.options!.map((o) => (
            <Key
              key={o}
              act="click"
              role={q.kind === 'multi' ? 'checkbox' : 'radio'}
              aria-checked={picked(o)}
              className="nw-option"
              data-on={picked(o) || undefined}
              onPress={() => pick(o)}
            >
              <span className="nw-grow">{label(o)}</span>
              <span className={`nw-led${picked(o) ? ' nw-led--on' : ''}`} aria-hidden="true" />
            </Key>
          ))}
        </div>
      ) : (
        <Card className="nw-answer">
          {q.kind === 'text' ? (
            <input className="nw-field" value={text} onChange={(e) => onType(e.target.value)}
              aria-labelledby={h1Id} aria-describedby={q.help ? helpId : undefined} maxLength={2000} />
          ) : (
            <textarea className="nw-field nw-answer__text" value={text} onChange={(e) => onType(e.target.value)} rows={5}
              aria-labelledby={h1Id} aria-describedby={q.help ? helpId : undefined} maxLength={4000}
              placeholder="Type here, in your own words" />
          )}
        </Card>
      )}

      <FlowFoot onSave={() => { flush(); setSaving(true); }}>
        <Pill tone="dark" className="nw-flowfoot__next" onPress={onNext}>Next <Chevron dir="right" /></Pill>
      </FlowFoot>
      {saving && <SaveSheet onClose={() => setSaving(false)} />}
    </section>
  );
}
