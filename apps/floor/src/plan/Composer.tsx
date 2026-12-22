import { useEffect, useId, useRef, useState } from 'react';
import { Key } from '@nw/ui/Key.tsx';
import { Sheet } from '@nw/ui/Sheet.tsx';
import { createRecognizer, type Recognizer } from '@nw/devtools/talk.ts';
import { PRI, type Note, type Win } from './model.ts';
import { tidyNote, usePlan, type NoteWords } from './store.ts';

/** Words not kept yet, on this phone: a closed sheet, a lost signal or an idle sign-out loses nothing. */
export const DRAFT_KEY = 'nw-floor-plan-draft';
type Draft = { text: string; win: string | null; pri: number };
const readDraft = (): Draft | null => {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? 'null') as Partial<Draft> | null;
    return d && typeof d.text === 'string' && d.text ? { text: d.text, win: typeof d.win === 'string' ? d.win : null, pri: [0, 1, 2].includes(d.pri as number) ? d.pri! : 1 } : null;
  } catch { return null; }
};
const saveDraft = (d: Draft | null) => { try { if (d?.text) localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); else localStorage.removeItem(DRAFT_KEY); } catch { /* memory only */ } };
const join = (a: string, b: string) => [a.trimEnd(), b.trim()].filter(Boolean).join(' ');

/** Tidies a kept note and keeps the result beside its words. False when it stays as spoken. */
export async function tidyAndKeep(n: NoteWords): Promise<boolean> {
  try {
    const t = await tidyNote(n.raw, n.points.length ? { title: n.title, points: n.points, asks: n.asks } : null);
    // deleted or changed while Claude was tidying: leave it as it is now
    const now = usePlan.getState().data?.notes.find((x) => x.id === n.id);
    if (!now || now.raw !== n.raw) return false;
    await usePlan.getState().saveNote({ ...n, ...t });
    return true;
  } catch { return false; }
}

/**
 * Leave a note: tap the mic and talk, or type. Keep it saves the words first, then Claude tidies them into a title and
 * points; the words always stay with the note. `add` adds more to a note instead of starting one.
 */
export function Composer({ windows, win, add, onClose, onKept }: {
  windows: Win[]; win: string | null; add?: Note; onClose: () => void; onKept: (id: string, tidied: Promise<boolean>) => void;
}) {
  const draft = useRef(add ? null : readDraft()).current;
  const [text, setText] = useState(draft?.text ?? '');
  const [about, setAbout] = useState<string | null>(win ?? draft?.win ?? null);
  const [pri, setPri] = useState(draft?.pri ?? 1);
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const before = useRef('');
  const area = useRef<HTMLTextAreaElement>(null);
  const id = useId();

  const rec = useRef<Recognizer | null>(null);
  rec.current ??= createRecognizer({
    lang: navigator.language || 'en-US',
    onWords: (w) => {
      setText(join(before.current, w));
      // talking is a sign of life: without this the idle sign-out would cut a long note off (App.tsx listens for scroll)
      window.dispatchEvent(new Event('scroll'));
    },
    onState: (s) => {
      setListening(s === 'listening');
      if (s === 'denied') setMsg("The mic isn't allowed for this app. Type it, or use the mic on your keyboard.");
      if (s === 'error') setMsg('The mic stopped. Your words so far are here.');
    },
  });
  useEffect(() => () => rec.current?.stop(), []);
  useEffect(() => { if (!add) saveDraft({ text, win: about, pri }); }, [text, about, pri, add]);
  useEffect(() => { if (listening && area.current) area.current.scrollTop = area.current.scrollHeight; }, [text, listening]);

  const talk = () => {
    setMsg(null);
    if (listening) { rec.current?.stop(); return; }
    before.current = text;
    rec.current?.start();
  };
  const keep = async () => {
    rec.current?.stop();
    const words = text.trim();
    if (!words) { setMsg('Say or type something first.'); return; }
    if (busy) return;
    setBusy(true);
    setMsg(null);
    const n: NoteWords = add
      ? { id: add.id, win: add.win, pri: add.pri, raw: `${add.raw}\n\n${words}`, title: add.title, points: add.points, asks: add.asks }
      : { id: crypto.randomUUID(), win: about, pri, raw: words, title: null, points: [], asks: [] };
    if (n.raw.length > 24_000) { setMsg('That note is too long. Keep this much and start another.'); setBusy(false); return; }
    try {
      await usePlan.getState().saveNote(n);
    } catch {
      setMsg("Couldn't save it. Your words are still here, so try again when you have signal.");
      setBusy(false);
      return;
    }
    if (!add) saveDraft(null);
    onKept(n.id, tidyAndKeep(n));
  };
  return (
    <Sheet title={add ? 'Add to this note' : 'Leave a note'} onClose={onClose}>
      <textarea ref={area} className="nw-field pl-words" aria-label="Your note" placeholder="Go ahead. Ramble if you like." maxLength={24_000} value={text}
        readOnly={listening} onChange={(e) => setText(e.target.value)} />
      {rec.current.supported
        ? <Key act="click" tone={listening ? 'flag' : 'light'} aria-pressed={listening} onPress={talk}>{listening ? 'Stop' : 'Talk'}</Key>
        : <p className="nw-sm">Use the mic on your keyboard to talk. This browser can't listen by itself.</p>}
      {listening && <p className="nw-sm" role="status">Listening…</p>}
      {!add && (
        <>
          <label className="nw-label" htmlFor={id}>What is it about?</label>
          <select id={id} className="nw-field" value={about ?? ''} onChange={(e) => setAbout(e.target.value || null)}>
            <option value="">The business in general</option>
            {windows.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
          <PriKeys value={pri} onChange={setPri} />
        </>
      )}
      {msg && <p className="nw-error" role="alert">{msg}</p>}
      <Key act="click" tone="dark" disabled={busy} onPress={() => void keep()}>{busy ? 'Keeping…' : 'Keep it'}</Key>
    </Sheet>
  );
}

export function PriKeys({ value, onChange }: { value: number; onChange: (p: number) => void }) {
  return (
    <div className="pl-seg" role="group" aria-label="When">
      {PRI.map((p, i) => <Key key={p} act="click" tone={i === value ? 'dark' : 'light'} aria-pressed={i === value} onPress={() => onChange(i)}>{p}</Key>)}
    </div>
  );
}
