import { useEffect, useRef, useState } from 'react';
import { Key } from '../ui/Key.tsx';
import { Icon } from './icons.tsx';
import { createRecognizer, ownerToken, saveWords, tidyTalk, type RecState, type Recognizer, type TalkItem } from './talk.ts';

export const SIGN_IN_HINT = 'Sign in to the Floor to get an itemized list.';
const DENIED = 'The mic is not allowed for this app. You can type your notes instead.';
const STOPPED = 'The mic stopped. Your words so far are kept in the note.';

/**
 * Talk-through for the notes tab: tap the mic, talk, get an itemized list (owner-tidy), edit it, then save it as one
 * note or one note per line. No audio is recorded, stored or sent: the phone's speech recognition gives words only.
 * Hidden when the phone has no speech recognition. Without the owner's session (or when the tidy fails) the words
 * become the note text instead, and typing carries on as before.
 */
export function TalkBar({ functionsUrl, onRaw, onNotes, setMsg }: {
  functionsUrl: string;
  /** The words as the note's text (no list). */
  onRaw: (words: string) => void;
  /** The checked list, saved as one note or as one note per line. */
  onNotes: (items: TalkItem[], mode: 'one' | 'each') => void;
  setMsg: (m: string) => void;
}) {
  const [listening, setListening] = useState(false);
  const [live, setLive] = useState('');
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState<TalkItem[]>([]);
  const [hint, setHint] = useState('');
  const words = useRef('');
  const itemsRef = useRef<TalkItem[]>([]);
  itemsRef.current = items;
  const latest = useRef({ functionsUrl, onRaw, setMsg });
  latest.current = { functionsUrl, onRaw, setMsg };
  const rec = useRef<Recognizer | null>(null);
  const alive = useRef(true);

  async function finish(state: RecState) {
    if (!alive.current) return; // closed: no tidy call, no state change (the words are already kept by saveWords)
    setListening(false);
    const said = words.current.trim();
    const { onRaw, setMsg, functionsUrl } = latest.current;
    if (state === 'denied' || state === 'error') {
      setMsg(state === 'denied' ? DENIED : STOPPED);
      if (said) onRaw(said);
      return;
    }
    if (!said) return;
    const token = ownerToken();
    if (!token || !functionsUrl) {
      setHint(SIGN_IN_HINT);
      onRaw(said);
      return;
    }
    setBusy(true);
    setHint('');
    const r = await tidyTalk(functionsUrl, token, said, itemsRef.current);
    if (!alive.current) return;
    setBusy(false);
    if (r.ok) {
      setItems((cur) => [...cur, ...r.items.filter((i) => !cur.some((c) => c.text.trim().toLowerCase() === i.text.toLowerCase()))]);
      return;
    }
    onRaw(said);
    setHint(r.reason === 'signed_out' ? SIGN_IN_HINT
      : r.reason === 'limit' ? "That's a lot of tidying for one hour. Your words are in the note."
        : "Couldn't make a list. Your words are in the note.");
  }

  const recognizer = () => rec.current ??= createRecognizer({
    lang: navigator.language || 'en-US',
    onWords: (w) => { words.current = w; setLive(w); saveWords(w); },
    onState: (s) => { if (s === 'listening') setListening(true); else void finish(s); },
  });
  // The recogniser is made on first render so `supported` is known; it is never remade.
  const supported = recognizer().supported;
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; try { rec.current?.stop(); } catch { /* ignore */ } };
  }, []);
  if (!supported) return null;

  const start = () => { words.current = ''; setLive(''); setHint(''); recognizer().start(); };
  const edit = (i: number, text: string) => setItems((l) => l.map((x, j) => (j === i ? { ...x, text } : x)));
  const save = (mode: 'one' | 'each') => {
    const lines = items.map((x) => ({ ...x, text: x.text.trim() })).filter((x) => x.text);
    if (!lines.length) return;
    onNotes(lines, mode);
    setItems([]);
    saveWords('');
  };
  return (
    <div className="nt-talk">
      <div className="nt-row">
        {listening
          ? <Key tone="flag" label="Stop talking" title="Stop talking" act="click" onPress={() => rec.current?.stop()}><Icon name="stop" /></Key>
          : <Key tone="dark" label="Talk it through" title="Talk it through" act="click" disabled={busy} onPress={start}><Icon name="mic" /></Key>}
        {listening && <span className="nt-rec" aria-hidden="true" />}
        {busy && <span className="nt-ctx" role="status">Making a list…</span>}
      </div>
      {listening && <div className="nt-live" aria-live="polite">{live || 'Listening…'}</div>}
      {hint && <div className="nt-msg" role="status">{hint}</div>}
      {items.length > 0 && (
        <div className="nt-card" role="group" aria-label="Your list">
          <h4>Check the list</h4>
          {items.map((it, i) => (
            <div className="nt-line" key={i}>
              <textarea aria-label={`Line ${i + 1}`} value={it.text} onChange={(e) => edit(i, e.target.value)} />
              <Key tone="light" label={`Remove line ${i + 1}`} title={`Remove line ${i + 1}`} act="click" onPress={() => setItems((l) => l.filter((_, j) => j !== i))}><Icon name="trash" size={16} /></Key>
            </div>
          ))}
          <div className="nt-row">
            <Key tone="mint" label="One note" act="click" onPress={() => save('one')}>One note</Key>
            <Key tone="dark" label="One note per line" act="click" onPress={() => save('each')}>One note per line</Key>
            <Key tone="light" label="Add a line" title="Add a line" act="click" onPress={() => setItems((l) => [...l, { text: '', kind: 'change' }])}><Icon name="pencil" size={16} /></Key>
            <Key tone="light" label="Discard list" title="Discard list" act="click" onPress={() => { setItems([]); saveWords(''); }}><Icon name="x" size={16} /></Key>
          </div>
        </div>
      )}
    </div>
  );
}
