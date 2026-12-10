import { useRef, useState, type ReactNode } from 'react';
import './notes.css';
import { devKeys, notesStore, useGhToken, type Note, type NoteTag } from './store.ts';
import type { ProbeCtx } from './probe.ts';
import { sendQueued, notesAsText, needsUpdate, nailIssue, reviseIssue, sendRating, fileLink, NOTES_REPO, REPO, type FileSource } from './github.ts';
import { ACCEPT, dropFile, keepFile, keptFile, pickable, sizeWords, type NoteFile } from './attachments.ts';
import type { ReviewItem } from './reviews.ts';
import { METRICS, averages, ratingsStore, type MetricKey } from './ratings.ts';
import { Icon, type IconName } from './icons.tsx';
import { Key } from '../ui/Key.tsx';
import { TalkBar } from './TalkBar.tsx';
import { keptWords, saveWords, type TalkItem } from './talk.ts';

/**
 * What the panel needs from the app it sits in (the client site's /dev/ build, mount.tsx; or the Floor). The panel
 * itself knows nothing of either app's routes.
 */
export type DevApp = {
  /** Keeps this app's notes, ratings and reviewed marks apart from another app's on the same origin (store.ts
   * `devKeys`). Left out by the client site's /dev/ build, which keeps its original keys. */
  namespace?: string;
  /** Where a note is written: the route with any token blanked (notes go to a public repo). */
  here(): string;
  /** The app's probe: extra context attached to every note (a hook, called on every render). */
  useCtx(): ProbeCtx;
  /** Edits Claude finished, waiting for the owner's review. */
  reviews: readonly ReviewItem[];
  /** The screens and gadgets offered in the Rate tab. */
  gadgets: readonly { id: string; name: string }[];
  /** The gadget for the screen on show. */
  gadget(): string;
  /** Where the functions live (talk-through's `owner-tidy`). Left out, talking still works but gives raw words only. */
  functionsUrl?: string;
};

const TAGS: { tag: NoteTag; icon: IconName; label: string }[] = [
  { tag: 'bug', icon: 'bug', label: 'Bug' },
  { tag: 'idea', icon: 'bulb', label: 'Idea' },
  { tag: 'question', icon: 'question', label: 'Question' },
];
const tagIcon = (t: NoteTag): IconName => TAGS.find((x) => x.tag === t)?.icon ?? 'pencil';

/** Keeps picked files on this device and returns what the note records about them. */
async function keepAll(noteId: string, files: File[]): Promise<NoteFile[]> {
  const out: NoteFile[] = [];
  for (const [i, f] of files.entries()) {
    const id = `f${Date.now().toString(36)}${i}`;
    await keepFile(noteId, id, f);
    out.push({ id, name: f.name, type: f.type, size: f.size });
  }
  return out;
}

/** The "Attach" key: opens the phone's picker (camera, photos or files). `have` files are already on the note. */
function AttachKey({ have, onPick, label = 'Attach photos or files' }: { have: number; onPick: (ok: File[], refused: string) => void; label?: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input} type="file" multiple accept={ACCEPT} hidden aria-label={`${label}: choose`}
        onChange={(e) => { const r = pickable([...(e.target.files ?? [])], have); e.target.value = ''; onPick(r.ok, r.refused); }}
      />
      <Pad label={label} tone="black" onPress={() => input.current?.click()}><Icon name="clip" /></Pad>
    </>
  );
}

/** A note's files: a link once uploaded (to the private repo), else "waiting", with a remove key. */
function FileList({ files, onRemove }: { files: readonly { id: string; name: string; size: number; path?: string }[]; onRemove?: (id: string) => void }) {
  if (!files.length) return null;
  return (
    <ul className="nt-files" aria-label="Attachments">
      {files.map((f) => (
        <li key={f.id}>
          <Icon name="clip" size={14} />
          {f.path ? <a href={fileLink(f.path)} target="_blank" rel="noreferrer">{f.name}</a> : <span>{f.name}</span>}
          <small>{sizeWords(f.size)}{f.path ? '' : ' · waiting'}</small>
          {onRemove && !f.path && <button type="button" aria-label={`Remove ${f.name}`} onClick={() => onRemove(f.id)}><Icon name="x" size={14} /></button>}
        </li>
      ))}
    </ul>
  );
}
type Tab = 'notes' | 'review' | 'rate';

/** The harness's pad, mapped onto the app's rubber keys: the selected/primary tone is mint, the rest dark. */
type PadTone = 'red' | 'black' | 'grey' | 'amber';
function Pad({ label, tone, onPress, children }: { label: string; tone: PadTone; onPress: () => void; children: ReactNode }) {
  const t = tone === 'red' ? 'mint' : tone === 'amber' ? 'flag' : tone === 'grey' ? 'light' : 'dark';
  return <Key tone={t} label={label} title={label} act="click" onPress={onPress}>{children}</Key>;
}

/** Developer tools: notes, review of finished edits, gadget ratings. */
export function NotesTab({ app }: { app: DevApp }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('notes');
  const keys = devKeys(app.namespace);
  const unsent = notesStore(keys.notes)((s) => s.notes.filter((n) => !n.sent || needsUpdate(n)).length);
  const reviewed = useReviewed(keys.reviews);
  const pendingReviews = app.reviews.filter((r) => !reviewed.map[r.issue]).length;
  const badge = unsent + pendingReviews;
  return (
    <>
      {!open && (
        <button className="nt-tab" aria-label="Dev tools" onClick={() => setOpen(true)}>
          <Icon name="pencil" size={18} />
          {badge > 0 && <b>{badge}</b>}
        </button>
      )}
      {open && (
        <div className="nt-panel" role="dialog" aria-label="Dev tools">
          <div className="nt-tabs" role="tablist">
            <Pad label="Notes" tone={tab === 'notes' ? 'red' : 'black'} onPress={() => setTab('notes')}><Icon name="pencil" />{unsent > 0 && <small style={{ marginLeft: 4 }}>{unsent}</small>}</Pad>
            <Pad label="Review edits" tone={tab === 'review' ? 'red' : 'black'} onPress={() => setTab('review')}><Icon name="nail" />{pendingReviews > 0 && <small style={{ marginLeft: 4 }}>{pendingReviews}</small>}</Pad>
            <Pad label="Rate" tone={tab === 'rate' ? 'red' : 'black'} onPress={() => setTab('rate')}><Icon name="star" /></Pad>
            <Pad label="Close" tone="grey" onPress={() => setOpen(false)}><Icon name="x" /></Pad>
          </div>
          {tab === 'notes' && <NotesPane app={app} />}
          {tab === 'review' && <ReviewPane reviews={app.reviews} reviewed={reviewed} onSee={() => setOpen(false)} />}
          {tab === 'rate' && <RatePane app={app} />}
        </div>
      )}
    </>
  );
}

function NotesPane({ app }: { app: DevApp }) {
  const here = app.here;
  const [text, setText] = useState(keptWords); // words kept from a talk that never became a note
  const [tag, setTag] = useState<NoteTag>('idea');
  const [hi, setHi] = useState(false);
  const [msg, setMsg] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [picked, setPicked] = useState<File[]>([]);
  const { notes, add, markSent, remove, edit, attach, detach, markFile } = notesStore(devKeys(app.namespace).notes)();
  const probe = app.useCtx();
  const token = useGhToken((s) => s.token);
  const pending = notes.filter((n) => !n.sent || needsUpdate(n)).length;
  const save = async () => {
    if (!text.trim() && !picked.length) return;
    const id = `n${Date.now()}`;
    const files = picked.length ? await keepAll(id, picked) : undefined;
    add({ id, text: text.trim() || `${picked.length} attached`, tag, priority: hi || undefined, at: Date.now(), files, context: { route: here(), ...probe, ua: navigator.userAgent, viewport: `${innerWidth}x${innerHeight}` } });
    setText('');
    saveWords('');
    setHi(false);
    setPicked([]);
    setMsg('Saved');
  };
  /** The talked-through list, as one note or one note per line (a question line is tagged Question). */
  const saveTalk = (lines: TalkItem[], mode: 'one' | 'each') => {
    const at = Date.now();
    const context = { route: here(), ...probe, ua: navigator.userAgent, viewport: `${innerWidth}x${innerHeight}` };
    const make = (i: number, t: string, tg: NoteTag): Note => ({ id: `n${at}${i}`, text: t, tag: tg, priority: hi || undefined, at: at + i, context });
    if (mode === 'one') add(make(0, lines.map((l) => l.text).join('\n'), tag));
    else lines.forEach((l, i) => add(make(i, l.text, l.kind === 'question' ? 'question' : tag)));
    setMsg(mode === 'one' ? 'Saved' : `Saved ${lines.length}`);
  };
  const files: FileSource = {
    blob: keptFile,
    uploaded: (noteId, fileId, path) => { markFile(noteId, fileId, path); void dropFile(noteId, fileId); },
  };
  const send = async () => {
    if (!token) return setMsg('Add a GitHub token below first');
    setMsg('Sending…');
    const r = await sendQueued(notes, token, markSent, fetch, files);
    setMsg(r.failed ? `Sent ${r.sent}. Stopped: check token or connection` : `Sent ${r.sent}`);
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(notesAsText(notes)); setMsg('Copied'); } catch { setMsg('Copy blocked by the browser'); }
  };
  const sorted = [...notes].sort((a, b) => Number(!!b.priority) - Number(!!a.priority) || b.at - a.at);
  return (
    <>
      <div className="nt-ctx">{[here(), ...Object.values(probe)].filter(Boolean).join(' · ')}</div>
      <div className="nt-row">
        {TAGS.map((t) => <Pad key={t.tag} label={t.label} tone={tag === t.tag ? 'red' : 'black'} onPress={() => setTag(t.tag)}><Icon name={t.icon} /></Pad>)}
        <span style={{ flex: 1 }} />
        <Pad label="High priority" tone={hi ? 'red' : 'black'} onPress={() => setHi((v) => !v)}><Icon name="flag" /></Pad>
      </div>
      <textarea id="dev-note-text" aria-label="Note" value={text} onChange={(e) => setText(e.target.value)} placeholder="What did you notice?" />
      <TalkBar functionsUrl={app.functionsUrl ?? ''} onRaw={(w) => setText((t) => [t.trim(), w].filter(Boolean).join('\n'))} onNotes={saveTalk} setMsg={setMsg} />
      <FileList files={picked.map((f, i) => ({ id: String(i), name: f.name, size: f.size }))} onRemove={(i) => setPicked((p) => p.filter((_, j) => String(j) !== i))} />
      <div className="nt-row">
        <Pad label="Save note" tone="red" onPress={() => void save()}><Icon name="check" /></Pad>
        <AttachKey have={picked.length} onPick={(ok, refused) => { setPicked((p) => [...p, ...ok]); setMsg(refused); }} />
        <span style={{ flex: 1 }} />
        <Pad label="Send to GitHub" tone="black" onPress={() => void send()}><span style={{ display: 'flex', gap: 6, alignItems: 'center' }}><Icon name="send" size={16} />{pending}</span></Pad>
        <Pad label="Copy all" tone="grey" onPress={() => void copy()}><Icon name="copy" size={16} /></Pad>
      </div>
      <div className="nt-msg" aria-live="polite">{msg}</div>
      <div className="nt-list">
        {sorted.map((n) => (
          <NoteRow
            key={n.id} n={n} open={openId === n.id} toggle={() => setOpenId(openId === n.id ? null : n.id)} onEdit={edit}
            onRemove={(id) => { for (const f of n.files ?? []) void dropFile(id, f.id); remove(id); }}
            onAttach={async (ok, refused) => { if (ok.length) attach(n.id, await keepAll(n.id, ok)); setMsg(refused); }}
            onDetach={(fileId) => { void dropFile(n.id, fileId); detach(n.id, fileId); }}
          />
        ))}
      </div>
      <TokenBox />
    </>
  );
}

function NoteRow({ n, open, toggle, onEdit, onRemove, onAttach, onDetach }: {
  n: Note; open: boolean; toggle: () => void; onEdit: (id: string, p: Partial<Note>) => void; onRemove: (id: string) => void;
  onAttach: (ok: File[], refused: string) => void; onDetach: (fileId: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(n.text);
  const status = !n.sent ? '#ff7a66' : needsUpdate(n) ? '#f2b632' : '#6fd68a';
  return (
    <div className={`nt-item ${n.priority ? 'hi' : ''}`}>
      <button className="nt-head" aria-expanded={open} onClick={toggle}>
        <Icon name={tagIcon(n.tag)} size={18} />
        <span className="sum">{n.text.split('\n')[0]}</span>
        <span className="nt-marks">{n.files?.length ? <><Icon name="clip" size={14} />{n.files.length}</> : null}{n.priority ? <Icon name="flag" size={14} /> : null}</span>
        <i className="nt-dot" style={{ background: status }} title={!n.sent ? 'Not sent' : needsUpdate(n) ? 'Edited since sent' : `Sent #${n.sent.issue}`} />
      </button>
      {open && (
        <div className="nt-body">
          {editing ? <textarea aria-label="Edit note" value={draft} onChange={(e) => setDraft(e.target.value)} /> : <div style={{ whiteSpace: 'pre-wrap' }}>{n.text}</div>}
          <FileList files={n.files ?? []} onRemove={onDetach} />
          <small>{new Date(n.at).toLocaleString()} · {n.context.route}{n.context.screen ? ` · ${n.context.screen}` : ''}{n.sent ? ` · #${n.sent.issue}` : ''}</small>
          <div className="nt-row">
            {editing ? (
              <Pad label="Save edit" tone="red" onPress={() => { onEdit(n.id, { text: draft.trim() || n.text }); setEditing(false); }}><Icon name="check" /></Pad>
            ) : (
              <Pad label="Edit note" tone="black" onPress={() => { setDraft(n.text); setEditing(true); }}><Icon name="pencil" /></Pad>
            )}
            {TAGS.map((t) => <Pad key={t.tag} label={`Mark as ${t.label}`} tone={n.tag === t.tag ? 'amber' : 'black'} onPress={() => onEdit(n.id, { tag: t.tag })}><Icon name={t.icon} size={16} /></Pad>)}
            <Pad label="High priority" tone={n.priority ? 'red' : 'black'} onPress={() => onEdit(n.id, { priority: !n.priority })}><Icon name="flag" size={16} /></Pad>
            <AttachKey have={n.files?.length ?? 0} onPick={onAttach} label="Attach to this note" />
            <span style={{ flex: 1 }} />
            <Pad label="Delete note" tone="black" onPress={() => onRemove(n.id)}><Icon name="trash" size={16} /></Pad>
          </div>
        </div>
      )}
    </div>
  );
}

type Reviewed = { map: Record<number, 'nailed' | 'revise'>; set(issue: number, v: 'nailed' | 'revise'): void };
function useReviewed(key: string): Reviewed {
  const read = () => { try { return JSON.parse(localStorage.getItem(key) ?? '{}'); } catch { return {}; } };
  const [map, setMap] = useState<Record<number, 'nailed' | 'revise'>>(read);
  return {
    map,
    set(issue, v) {
      const next = { ...map, [issue]: v };
      setMap(next);
      try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* memory only */ }
    },
  };
}

function ReviewPane({ reviews, reviewed, onSee }: { reviews: readonly ReviewItem[]; reviewed: Reviewed; onSee: () => void }) {
  const token = useGhToken((s) => s.token);
  const [msg, setMsg] = useState('');
  const [revising, setRevising] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [showDone, setShowDone] = useState(false);
  const items = reviews.filter((r) => showDone || !reviewed.map[r.issue]);
  const act = async (issue: number, v: 'nailed' | 'revise', text = '') => {
    if (!token) { reviewed.set(issue, v); return setMsg('Saved on this device. Add a token to send it.'); }
    try {
      setMsg('Sending…');
      if (v === 'nailed') await nailIssue(issue, token);
      else await reviseIssue(issue, text, token);
      reviewed.set(issue, v);
      setMsg(v === 'nailed' ? `#${issue} closed` : `#${issue} sent back`);
    } catch {
      setMsg('Could not reach GitHub');
    }
  };
  return (
    <>
      <div className="nt-row" style={{ justifyContent: 'space-between' }}>
        <span className="nt-ctx">{reviews.filter((r) => !reviewed.map[r.issue]).length} to review</span>
        <Pad label="Show reviewed" tone={showDone ? 'amber' : 'black'} onPress={() => setShowDone((v) => !v)}><Icon name="list" size={16} /></Pad>
      </div>
      <div className="nt-msg" aria-live="polite">{msg}</div>
      {items.length === 0 && <div className="nt-ctx">Nothing waiting.</div>}
      <div className="nt-list">
        {items.map((r) => (
          <div key={r.issue} className="nt-card" style={{ opacity: reviewed.map[r.issue] ? 0.55 : 1 }}>
            <h4>#{r.issue} · {r.title}</h4>
            <div style={{ color: '#9ea2aa' }}>{r.summary}</div>
            {revising === r.issue ? (
              <>
                <textarea aria-label="What should change" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="What still needs work?" />
                <div className="nt-row">
                  <Pad label="Send back" tone="red" onPress={() => { void act(r.issue, 'revise', draft); setRevising(null); setDraft(''); }}><Icon name="send" /></Pad>
                  <Pad label="Cancel" tone="black" onPress={() => setRevising(null)}><Icon name="x" /></Pad>
                </div>
              </>
            ) : (
              <div className="nt-row">
                <Pad label="See it" tone="grey" onPress={() => { location.hash = r.route; onSee(); }}><Icon name="eye" /></Pad>
                <span style={{ flex: 1 }} />
                <Pad label="Nailed it" tone="amber" onPress={() => void act(r.issue, 'nailed')}><Icon name="nail" /></Pad>
                <Pad label="More edits" tone="black" onPress={() => setRevising(r.issue)}><Icon name="pencil" /></Pad>
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

/** The owner's GitHub token, kept on this device only. */
function TokenBox() {
  const { token, setToken } = useGhToken();
  const [open, setOpen] = useState(!token);
  const [draft, setDraft] = useState(token);
  return (
    <div className="nt-card">
      <button className="nt-head" style={{ padding: 0, minHeight: 32 }} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Icon name="key" size={18} />
        <span className="sum">GitHub token {token ? '(saved on this device)' : '(not set)'}</span>
        <span />
        <i className="nt-dot" style={{ background: token ? '#3ccf9a' : '#ff7a66' }} />
      </button>
      {open && (
        <>
          <input type="password" aria-label="GitHub token" autoComplete="off" placeholder="github_pat_…" value={draft} onChange={(e) => setDraft(e.target.value)} />
          <div className="nt-row">
            <Pad label="Save token" tone="red" onPress={() => { setToken(draft); setOpen(false); }}><Icon name="check" /></Pad>
            {token && <Pad label="Forget token" tone="black" onPress={() => { setToken(''); setDraft(''); }}><Icon name="trash" size={16} /></Pad>}
          </div>
          <div className="nt-help">
            In a browser (the GitHub app lacks these settings): profile picture → <b>Settings</b> → <b>Developer settings</b> →
            <b> Personal access tokens → Fine-grained tokens → Generate new token</b>, or open{' '}
            <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">the new-token page</a>.
            <ol>
              <li>Repository access: only <b>{REPO}</b> and <b>{NOTES_REPO}</b> (private: it keeps the photos and files).</li>
              <li>Permissions: <b>Issues: Read and write</b> and <b>Contents: Read and write</b>.</li>
            </ol>
            Already have a token? Edit it on the same page: add {NOTES_REPO} and Contents, then save. The token itself stays the same.
          </div>
        </>
      )}
    </div>
  );
}

function RatePane({ app }: { app: DevApp }) {
  const token = useGhToken((s) => s.token);
  const { ratings, rater, add, setRater, markSent } = ratingsStore(devKeys(app.namespace).ratings)();
  const opts = app.gadgets;
  const [gadget, setGadget] = useState(() => (opts.some((o) => o.id === app.gadget()) ? app.gadget() : opts[0]!.id));
  const [scores, setScores] = useState<Partial<Record<MetricKey, number>>>({});
  const [comment, setComment] = useState('');
  const [msg, setMsg] = useState('');
  const name = opts.find((o) => o.id === gadget)?.name ?? gadget;
  const avg = averages(ratings, gadget);
  const save = () => {
    if (!Object.keys(scores).length) return setMsg('Tap a few lights first');
    add({ id: `r${Date.now()}`, gadget, by: rater, at: Date.now(), scores, comment: comment.trim() });
    setScores({});
    setComment('');
    setMsg('Saved');
  };
  const send = async () => {
    if (!token) return setMsg('Add a GitHub token below first');
    let n = 0;
    for (const r of ratings.filter((x) => !x.sent)) {
      try {
        const res = await sendRating(r, opts.find((o) => o.id === r.gadget)?.name ?? r.gadget, token);
        markSent(r.id, res.issue);
        n++;
      } catch {
        return setMsg(`Sent ${n}. Stopped: check token or connection`);
      }
    }
    setMsg(`Sent ${n}`);
  };
  const copy = async () => {
    const lines = ratings.map((r) => `${opts.find((o) => o.id === r.gadget)?.name ?? r.gadget} by ${r.by || 'anon'}: ${METRICS.map((m) => `${m.label} ${r.scores[m.key] ?? '-'}`).join(', ')}${r.comment ? ` — ${r.comment}` : ''}`);
    try { await navigator.clipboard.writeText(lines.join('\n')); setMsg('Copied'); } catch { setMsg('Copy blocked by the browser'); }
  };
  return (
    <>
      <select aria-label="Gadget" value={gadget} onChange={(e) => setGadget(e.target.value)}>
        {opts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
      <input type="text" aria-label="Who's rating" placeholder="Who's rating?" value={rater} onChange={(e) => setRater(e.target.value)} />
      <div className="nt-card">
        {METRICS.map((m) => (
          <div className="nt-metric" key={m.key}>
            <span>{m.label}</span>
            <span className="nt-leds" role="radiogroup" aria-label={m.label}>
              {[1, 2, 3, 4, 5].map((v) => (
                <button
                  key={v}
                  role="radio"
                  aria-checked={scores[m.key] === v}
                  aria-label={`${m.label} ${v}`}
                  className={`${m.key === 'difficulty' ? (scores[m.key] === v ? `on ${v === 3 ? 'mid' : ''}` : '') : (scores[m.key] ?? 0) >= v ? 'on' : ''}`}
                  onClick={() => setScores((s) => ({ ...s, [m.key]: s[m.key] === v ? undefined : v }))}
                />
              ))}
            </span>
            <small>{m.hint}</small>
          </div>
        ))}
      </div>
      <textarea aria-label="Comments" value={comment} onChange={(e) => setComment(e.target.value)} placeholder={`Notes on ${name}`} />
      <div className="nt-row">
        <Pad label="Save rating" tone="red" onPress={save}><Icon name="check" /></Pad>
        <span style={{ flex: 1 }} />
        <Pad label="Send ratings" tone="black" onPress={() => void send()}><span style={{ display: 'flex', gap: 6, alignItems: 'center' }}><Icon name="send" size={16} />{ratings.filter((r) => !r.sent).length}</span></Pad>
        <Pad label="Copy ratings" tone="grey" onPress={() => void copy()}><Icon name="copy" size={16} /></Pad>
      </div>
      <div className="nt-msg" aria-live="polite">{msg}</div>
      {avg.count > 0 && (
        <div className="nt-card">
          <h4>{name} · {avg.count} rating{avg.count > 1 ? 's' : ''}</h4>
          {METRICS.filter((m) => avg.scores[m.key] !== undefined).map((m) => (
            <div key={m.key} style={{ display: 'grid', gridTemplateColumns: '96px 1fr 28px', gap: 8, alignItems: 'center', fontSize: 13 }}>
              <span>{m.label}</span>
              <span className="nt-bar"><i style={{ width: `${(avg.scores[m.key]! / 5) * 100}%` }} /></span>
              <span>{avg.scores[m.key]}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
