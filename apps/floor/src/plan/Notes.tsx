import { useRef, useState } from 'react';
import { HoldButton } from '@nw/ui/HoldButton.tsx';
import { Key } from '@nw/ui/Key.tsx';
import { Sheet } from '@nw/ui/Sheet.tsx';
import { Card } from '@nw/ui/Card.tsx';
import { useGhToken } from '@nw/devtools/store.ts';
import { failWords } from '../screens/parts.tsx';
import { Composer, PriKeys, tidyAndKeep } from './Composer.tsx';
import { GitHubError, sendNote } from './github.ts';
import { PRI, shortDay, type Note, type PlanData } from './model.ts';
import { usePlan } from './store.ts';
import { SwipeDeck, type DeckHandle } from './SwipeDeck.tsx';

export const NO_TOKEN = 'Add your GitHub token first: open Dev tools (the tab at the side), then Notes.';
const nameOf = (n: Note) => n.title ?? (n.raw.split(/\s+/).slice(0, 6).join(' ') || 'Note');

/** The notes, a card at a time: what matters now first, then the newest. */
export function Notes({ data }: { data: PlanData }) {
  const [sheet, setSheet] = useState<{ what: 'new' } | { what: 'add' | 'edit' | 'delete'; note: Note } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [own, setOwn] = useState<Record<string, boolean>>({});
  const token = useGhToken((s) => s.token);
  const deck = useRef<DeckHandle>(null);
  const windows = data.plan?.windows ?? [];
  const winName = (n: Note) => windows.find((w) => w.id === n.win)?.name ?? null;
  const notes = [...data.notes].sort((a, b) => a.pri - b.pri || b.createdAt.localeCompare(a.createdAt));

  const settle = async (id: string, tidied: Promise<boolean>) => {
    setBusy(id);
    setMsg('Kept. Tidying your words…');
    setMsg((await tidied) ? 'Tidied. Your own words are still with it.' : "Kept as you said it. Claude couldn't tidy it, so try Tidy it later.");
    setBusy(null);
  };
  const send = async (n: Note) => {
    if (!token) { setMsg(NO_TOKEN); return; }
    setBusy(n.id);
    setMsg(null);
    try {
      await sendNote(n, winName(n), token);
      await usePlan.getState().markSent(n.id);
      setMsg('Sent. In your next chat, say “check my plan notes”.');
    } catch (e) {
      setMsg(e instanceof GitHubError ? e.message : failWords(e) ?? '');
    } finally { setBusy(null); }
  };

  return (
    <>
      <Key act="click" tone="mint" onPress={() => { setMsg(null); setSheet({ what: 'new' }); }}>New note</Key>
      {msg && <p className="nw-sm pl-msg" role="status">{msg}</p>}
      {notes.length === 0 && <Card><p>Nothing yet. Tap New note and talk. Claude turns a ramble into a short list, and keeps your own words with it.</p></Card>}
      {notes.length > 0 && (
        <SwipeDeck ref={deck} label="Notes" count={notes.length} keyOf={(i) => notes[i]!.id} nameOf={(i) => nameOf(notes[i]!)} card={(i) => {
          const n = notes[i]!, reply = data.plan?.replies?.[n.id], tidy = (n.points.length > 0 || n.asks.length > 0) && !own[n.id], held = busy === n.id;
          return (
            <Card className="pl-note">
              <p className="nw-sm">{PRI[n.pri]} · {winName(n) ?? 'General'} · {shortDay(n.createdAt)}</p>
              <h2>{nameOf(n)}</h2>
              <div className="pl-note__body" tabIndex={0} role="group" aria-label="Note">
                {tidy ? (
                  <>
                    <ul>{n.points.map((p, k) => <li key={k}>{p}</li>)}</ul>
                    {n.asks.length > 0 && <><h3>Still open</h3><ul>{n.asks.map((p, k) => <li key={k}>{p}</li>)}</ul></>}
                  </>
                ) : <p className="pl-raw">{n.raw}</p>}
                {reply && <div className="pl-reply"><b>Claude</b><p className="pl-raw">{reply}</p></div>}
              </div>
              <div className="pl-note__keys">
                {n.points.length + n.asks.length > 0
                  ? <Key act="click" onPress={() => setOwn((o) => ({ ...o, [n.id]: !o[n.id] }))}>{tidy ? 'Your words' : 'Tidy version'}</Key>
                  : <Key act="click" disabled={held} onPress={() => void settle(n.id, tidyAndKeep(n))}>Tidy it</Key>}
                <Key act="click" onPress={() => setSheet({ what: 'edit', note: n })}>Edit</Key>
              </div>
              {n.sentAt
                ? <p className="nw-sm pl-sent"><i className="pl-led pl-led--d" /> {reply ? 'Claude answered' : `Sent to Claude ${shortDay(n.sentAt)}`}</p>
                : <HoldButton label={held ? 'Working…' : 'Hold to send'} disabled={held} onHold={() => void send(n)} onShortPress={() => setMsg('Hold the key until the ring closes.')} />}
            </Card>
          );
        }} />
      )}
      {sheet?.what === 'new' && <Composer windows={windows} win={null} onClose={() => setSheet(null)} onKept={(id, t) => { setSheet(null); void settle(id, t); }} />}
      {sheet?.what === 'add' && <Composer windows={windows} win={sheet.note.win} add={sheet.note} onClose={() => setSheet(null)} onKept={(id, t) => { setSheet(null); void settle(id, t); }} />}
      {sheet?.what === 'edit' && <EditNote note={sheet.note} onClose={() => setSheet(null)} onAdd={() => setSheet({ what: 'add', note: sheet.note })} onDelete={() => setSheet({ what: 'delete', note: sheet.note })} />}
      {sheet?.what === 'delete' && (
        <Sheet title="Delete this note?" description={sheet.note.sentAt ? 'It goes from the app. The copy you sent stays in your notes repo.' : 'It goes for good, with your own words.'} onClose={() => setSheet(null)}>
          <Key act="click" tone="flag" onPress={() => { const { id } = sheet.note; setSheet(null); usePlan.getState().deleteNote(id).catch(() => {}); }}>Delete it</Key>
          <Key act="click" onPress={() => setSheet(null)}>Keep it</Key>
        </Sheet>
      )}
    </>
  );
}

function EditNote({ note, onClose, onAdd, onDelete }: { note: Note; onClose: () => void; onAdd: () => void; onDelete: () => void }) {
  const tidy = note.points.length > 0;
  const [title, setTitle] = useState(note.title ?? '');
  const [body, setBody] = useState(tidy ? note.points.join('\n') : note.raw);
  const [asks, setAsks] = useState(note.asks.join('\n'));
  const [pri, setPri] = useState(note.pri);
  const [error, setError] = useState<string | null>(null);
  const lines = (t: string) => t.split('\n').map((x) => x.trim().slice(0, 1000)).filter(Boolean).slice(0, 50);
  const save = async () => {
    try {
      await usePlan.getState().saveNote({
        id: note.id, win: note.win, pri, title: title.trim() || null, raw: tidy ? note.raw : body.trim() || note.raw, points: tidy ? lines(body) : [], asks: lines(asks),
      });
      onClose();
    } catch { setError("Couldn't save it. Try again when you have signal."); }
  };
  return (
    <Sheet title="Edit note" onClose={onClose}>
      <label className="nw-label">Title<input className="nw-field" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <label className="nw-label">{tidy ? 'Points, one a line' : 'Your words'}<textarea className="nw-field pl-words" maxLength={24_000} value={body} onChange={(e) => setBody(e.target.value)} /></label>
      {note.asks.length > 0 && <label className="nw-label">Still open, one a line<textarea className="nw-field" value={asks} onChange={(e) => setAsks(e.target.value)} /></label>}
      <PriKeys value={pri} onChange={setPri} />
      {error && <p className="nw-error" role="alert">{error}</p>}
      <Key act="click" tone="dark" onPress={() => void save()}>Save</Key>
      <div className="pl-note__keys"><Key act="click" onPress={onAdd}>Add more</Key><Key act="click" onPress={onDelete}>Delete</Key></div>
    </Sheet>
  );
}
