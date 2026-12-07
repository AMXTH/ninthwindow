import { useEffect, useId, useRef, useState } from 'react';
import { visibleAnswers, type Answers, type SummaryCard } from '@ninthwindow/shared';
import { api, ApiError } from '../api.ts';
import { go } from '../router.ts';
import { useFlow, type Summary as SummaryState } from '../state.ts';
import { isOffline, syncDraft, useSync } from '../sync.ts';
import { pickUpRoute } from '../flow.ts';
import { Card } from '../ui/Card.tsx';
import { Key } from '../ui/Key.tsx';
import { Pill } from '../ui/Pill.tsx';
import { Chevron } from './parts.tsx';
import { SaveSheet } from './SaveSheet.tsx';

/** summarize's caps (supabase/functions/summarize): a card's text and a note. */
const MAX_TEXT = 1500;
const MAX_NOTE = 500;
/** How long an updated card glows mint and says "Updated ✓". */
const FRESH_MS = 2500;

/** A short fingerprint of the answers a summary was made from (not a secret: it only says whether they changed). */
export function answersKey(a: Answers): string {
  const s = JSON.stringify(visibleAnswers(a));
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return `${s.length}:${h.toString(36)}`;
}

type Phase = 'loading' | 'ready' | 'offline' | 'error' | 'empty';

const err = (e: unknown) => (e instanceof ApiError ? e : new ApiError(0, 'network'));

function rewriteError(e: ApiError): string {
  if (e.code === 'no_rounds') return "You've used all 10 card updates. Your notes stay with your request, so we'll still see them.";
  if (e.code === 'too_large') return 'That note is too long to apply in one go. Shorten it, then try again.';
  if (isOffline(e)) return "You're offline. Your notes are saved on this phone; rewrite when you're back.";
  if (e.status === 429) return 'Too many tries just now. Wait a minute, then try again.';
  return "We couldn't rewrite that just now. Your notes are kept; please try again in a moment.";
}

/**
 * "Here's your app, in brief": the AI summary of the answers as cards. ✓ marks a card right, ✎ flags it and opens a
 * note; **Update this card** rewrites that card at once (10 card updates per draft, one at a time). A note is never
 * dropped without the client saying so. When the summary could not be made automatically (`fallback`), the cards
 * hold the client's own words and can be edited directly.
 */
export function Summary() {
  const answers = useFlow((s) => s.answers);
  const summary = useFlow((s) => s.summary);
  const roundsLeft = useFlow((s) => s.roundsLeft);
  const key = answersKey(answers);
  const current = summary && summary.answersKey === key && summary.cards.length > 0;
  const [phase, setPhase] = useState<Phase>(current ? 'ready' : 'loading');
  const [attempt, setAttempt] = useState(0);
  /** The card being updated, if any (one at a time). */
  const [updating, setUpdating] = useState<string | null>(null);
  /** True while a rewrite runs: summary saves wait (one save follows the merge), so none can land between the
   * rewrite's save and its answer, or after it with stale cards. */
  const rewriting = useRef(false);
  /** A save was skipped while the rewrite ran. */
  const skipped = useRef(false);
  /** An update's error, shown in its card. */
  const [msg, setMsg] = useState<{ key: string; text: string } | null>(null);
  /** The card asking "Drop your note?". */
  const [dropAsk, setDropAsk] = useState<string | null>(null);
  /** How many cards Tick all left unticked because their note isn't applied yet. */
  const [heldBack, setHeldBack] = useState(0);
  /** Looks right was tapped once with a note not applied yet. */
  const [warned, setWarned] = useState(false);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const noteRefs = useRef(new Map<string, HTMLTextAreaElement>());
  const focusNote = useRef<string | null>(null);

  // Ask the server for a summary unless this phone already has one for exactly these answers.
  useEffect(() => {
    const f = useFlow.getState();
    if (f.summary && f.summary.answersKey === answersKey(f.answers) && f.summary.cards.length > 0) return;
    let live = true;
    setPhase('loading');
    void (async () => {
      const saved = await syncDraft(); // the server summarises what it has: make sure that is these answers
      const token = useFlow.getState().resumeToken;
      if (!live) return;
      if (!token) return setPhase(!saved.ok && isOffline(saved.error) ? 'offline' : 'error');
      try {
        const r = await api.summarize(token, 'initial');
        if (!live) return;
        const g = useFlow.getState();
        g.setSummary({ cards: r.cards, fallback: r.fallback, answersKey: answersKey(g.answers), ticked: [] });
        g.setRoundsLeft(r.roundsLeft);
        api.track('summary', g.source);
        setPhase('ready');
      } catch (e) {
        if (!live) return;
        const x = err(e);
        if (x.code === 'no_answers') return setPhase('empty');
        if (isOffline(x)) useSync.setState({ status: 'offline' });
        setPhase(isOffline(x) ? 'offline' : 'error');
      }
    })();
    return () => { live = false; };
  }, [attempt]);

  useEffect(() => {
    if (!fresh.size) return;
    const t = window.setTimeout(() => setFresh(new Set()), FRESH_MS);
    return () => window.clearTimeout(t);
  }, [fresh]);

  // a newly flagged card's note box gets the focus
  useEffect(() => {
    const k = focusNote.current;
    if (!k) return;
    focusNote.current = null;
    noteRefs.current.get(k)?.focus();
  });

  const update = (fn: (s: SummaryState) => SummaryState) => {
    const s = useFlow.getState().summary;
    if (s) useFlow.getState().setSummary(fn(s));
  };
  const patchCard = (k: string, patch: Partial<SummaryCard>) =>
    update((s) => ({ ...s, cards: s.cards.map((c) => (c.key === k ? { ...c, ...patch } : c)) }));
  const tickNow = (k: string) => { setDropAsk(null); update((s) => {
    const on = !(s.ticked ?? []).includes(k);
    return {
      ...s,
      ticked: on ? [...(s.ticked ?? []), k] : (s.ticked ?? []).filter((x) => x !== k),
      // marking a card right takes its flag off
      cards: on ? s.cards.map((c) => (c.key === k ? { ...c, flagged: false } : c)) : s.cards,
    };
  }); };
  /** Ticking a flagged card with a note asks first: ticking takes the flag off, and the note would not be applied. */
  const tick = (k: string) => {
    const card = useFlow.getState().summary?.cards.find((c) => c.key === k);
    if (card?.flagged && card.note.trim()) return setDropAsk(k);
    tickNow(k);
  };
  /** Tick all: every card is ticked, except a flagged one whose note isn't applied yet (that would drop the note). */
  const tickAll = () => {
    setDropAsk(null);
    const held = cards.filter((c) => c.flagged && c.note.trim()).map((c) => c.key);
    setHeldBack(held.length);
    update((s) => ({
      ...s,
      ticked: s.cards.map((c) => c.key).filter((k) => !held.includes(k)),
      cards: s.cards.map((c) => (held.includes(c.key) ? c : { ...c, flagged: false })),
    }));
  };
  /** Untick all: the client changed their mind; flags and notes stay as they are. */
  const untickAll = () => {
    setDropAsk(null);
    setHeldBack(0);
    update((s) => ({ ...s, ticked: [] }));
  };
  /** Drop it: the note goes and the card is ticked (never unticked). */
  const dropNote = (k: string) => {
    setDropAsk(null);
    update((s) => ({
      ...s,
      ticked: (s.ticked ?? []).includes(k) ? s.ticked : [...(s.ticked ?? []), k],
      cards: s.cards.map((c) => (c.key === k ? { ...c, flagged: false, note: '' } : c)),
    }));
    saveCards();
  };
  const flag = (k: string) => update((s) => {
    const card = s.cards.find((c) => c.key === k);
    const on = !card?.flagged;
    if (on) focusNote.current = k;
    return {
      ...s,
      ticked: on ? (s.ticked ?? []).filter((x) => x !== k) : s.ticked,
      cards: s.cards.map((c) => (c.key === k ? { ...c, flagged: on } : c)),
    };
  });

  const cards = summary?.cards ?? [];
  const fallback = !!summary?.fallback;
  const pendingNote = cards.some((c) => c.flagged && c.note.trim());
  // the warning is about the notes waiting now: once none is, a later note warns again
  useEffect(() => { if (!pendingNote) setWarned(false); }, [pendingNote]);

  /** Rewrites card `k` from its note: saves this phone's cards first (summarize reads the stored summary), then
   * merges only that card back. */
  const updateCard = async (k: string) => {
    const card = useFlow.getState().summary?.cards.find((c) => c.key === k);
    if (updating || rewriting.current || roundsLeft <= 0 || !card?.flagged || !card.note.trim()) return;
    rewriting.current = true;
    setUpdating(k);
    setMsg(null);
    setWarned(false);
    let merged = false;
    const fail = (e: ApiError) => setMsg({ key: k, text: rewriteError(e) });
    try {
      const saved = await syncDraft({ summary: true });
      if (!saved.ok) return fail(saved.error);
      const token = useFlow.getState().resumeToken;
      if (!token) return fail(new ApiError(0, 'network'));
      let r;
      try {
        r = await api.summarize(token, 'rewrite', k);
      } catch (e) {
        const x = err(e);
        if (x.code === 'no_rounds') useFlow.getState().setRoundsLeft(0);
        if (isOffline(x)) useSync.setState({ status: 'offline' });
        return fail(x);
      }
      useFlow.getState().setRoundsLeft(r.roundsLeft);
      // a fallback answer means nothing was rewritten (and no update was used): keep the card, flag and note
      if (r.fallback) return fail(new ApiError(500, 'not_rewritten'));
      const back = r.cards.find((c) => c.key === k);
      if (!back) return fail(new ApiError(500, 'not_rewritten'));
      update((s) => ({ ...s, cards: s.cards.map((c) => (c.key === k ? back : c)) }));
      if (!back.flagged) setFresh(new Set([k]));
      merged = true;
    } finally {
      rewriting.current = false;
      setUpdating(null);
      // one save of the merged cards (flags or notes added during the update go with it), or of a skipped save
      if (merged || skipped.current) void syncDraft({ summary: true });
      skipped.current = false;
    }
  };
  /** Saves this phone's cards, unless a rewrite is running (its merge saves once when it ends). */
  const saveCards = () => {
    if (rewriting.current) skipped.current = true;
    else void syncDraft({ summary: true });
  };

  const onContinue = () => {
    // a note not applied yet: say so once; the next tap carries on
    if (pendingNote && !warned) return setWarned(true);
    // edits, flags and notes go with the request (the order keeps the summary)
    void syncDraft({ summary: true });
    go({ name: 'plan' });
  };
  const openSave = () => {
    saveCards(); // queued ahead of the sheet's save, so the resumed draft has these cards
    setSaving(true);
  };

  const top = (
    <div className="nw-row nw-stepbar">
      <Key label="Back" onPress={() => go({ name: 'refs' })}><Chevron dir="left" /></Key>
      <span className="nw-grow" />
      <span className="nw-sm">Last check</span>
    </div>
  );

  if (phase !== 'ready' || !summary) {
    return (
      <section className="nw-screen nw-summary" aria-busy={phase === 'loading'}>
        {top}
        <div className="nw-question__head">
          <h1 tabIndex={-1}>Here's your app, in brief</h1>
        </div>
        <Card className="nw-sumwait">
          {phase === 'loading' ? (
            <p className="nw-row nw-body" role="status"><span className="nw-spin" aria-hidden="true" />Tidying your answers into a summary…</p>
          ) : (
            <p className="nw-body" role="alert">
              {phase === 'empty' ? 'Answer a question or two first, then we can sum it up.'
                : phase === 'offline' ? "You're offline. Your answers are saved on this phone; try again when you're back."
                : "We couldn't make your summary just now. Your answers are safe; please try again."}
            </p>
          )}
        </Card>
        <div className="nw-foot">
          {phase === 'empty' && <Pill tone="dark" wide onPress={() => go(pickUpRoute(useFlow.getState().answers))}>Back to the questions</Pill>}
          {(phase === 'offline' || phase === 'error') && <Pill tone="dark" wide onPress={() => setAttempt((n) => n + 1)}>Try again</Pill>}
        </div>
      </section>
    );
  }

  const ticked = new Set(summary.ticked ?? []);
  const flow = useFlow.getState();
  const noRefs = !flow.uploads.length && !(Array.isArray(flow.answers.ref_links) && flow.answers.ref_links.length);
  const allTicked = cards.every((c) => ticked.has(c.key));
  return (
    <section className="nw-screen nw-summary">
      {top}
      <div className="nw-question__head">
        <h1 tabIndex={-1}>Here's your app, in brief</h1>
        <p className="nw-sm">
          {fallback ? "We couldn't tidy this automatically — your answers are below; edit any card." : "Tick what's right. Flag anything that's off."}
        </p>
      </div>

      <div className="nw-row nw-sumall">
        <Key className="nw-pill nw-sumall__key" act="click" disabled={!!updating} onPress={allTicked ? untickAll : tickAll}>
          {allTicked ? 'Untick all' : 'Tick all'}
        </Key>
        <p className="nw-sm nw-grow" role="status">{heldBack ? `${heldBack} ${heldBack === 1 ? 'card still has a note' : 'cards still have a note'} — update it or drop it.` : ''}</p>
      </div>

      {noRefs && (
        <Card className="nw-sumrefs" role="note">
          <p className="nw-body">No photos or links yet. They help, and usually mean fewer rounds of changes.</p>
          <p className="nw-sm">You can also leave the design to us, within what you've told us.</p>
          <Key className="nw-pill nw-sumrefs__add" act="click" onPress={() => go({ name: 'refs' })}>Add some</Key>
        </Card>
      )}

      <ul className="nw-sumcards">
        {cards.map((c) => (
          <SummaryCardView key={c.key} card={c} ticked={ticked.has(c.key)} fresh={fresh.has(c.key)} editable={fallback}
            onTick={() => tick(c.key)} onFlag={() => { setDropAsk(null); flag(c.key); }} onText={(text) => patchCard(c.key, { text })}
            onNote={(note) => patchCard(c.key, { note })} onBlurEdit={saveCards}
            updating={updating === c.key} canUpdate={!updating && roundsLeft > 0} onUpdate={() => void updateCard(c.key)}
            error={msg?.key === c.key ? msg.text : null} asking={dropAsk === c.key}
            onKeep={() => setDropAsk(null)} onDrop={() => dropNote(c.key)}
            noteRef={(el) => { if (el) noteRefs.current.set(c.key, el); else noteRefs.current.delete(c.key); }} />
        ))}
      </ul>

      <div className="nw-foot nw-sumfoot">
        <p className="nw-sm nw-sumfoot__warn" role="status">
          {warned && pendingNote ? "A note isn't applied yet — we'll still read it with your request." : ''}
        </p>
        <Pill tone="dark" wide disabled={!!updating} onPress={onContinue}>Looks right <span aria-hidden="true">→</span></Pill>
        <p className="nw-sm nw-sumfoot__line">
          <span>{roundsLeft} {roundsLeft === 1 ? 'card update' : 'card updates'} left</span>
          <span aria-hidden="true"> · </span>
          <button type="button" className="nw-textkey" aria-haspopup="dialog" onClick={openSave}>Save for later</button>
        </p>
      </div>
      {saving && <SaveSheet onClose={() => setSaving(false)} />}
    </section>
  );
}

type CardProps = {
  card: SummaryCard;
  ticked: boolean;
  fresh: boolean;
  editable: boolean;
  onTick: () => void;
  onFlag: () => void;
  onText: (t: string) => void;
  onNote: (t: string) => void;
  onBlurEdit: () => void;
  noteRef: (el: HTMLTextAreaElement | null) => void;
  /** This card's update is running. */
  updating: boolean;
  /** No other update is running and updates are left. */
  canUpdate: boolean;
  onUpdate: () => void;
  /** This card's update error. */
  error: string | null;
  /** Asking "Drop your note?" (the client ticked this card while its note was not applied). */
  asking: boolean;
  onKeep: () => void;
  onDrop: () => void;
};

function SummaryCardView({ card, ticked, fresh, editable, onTick, onFlag, onText, onNote, onBlurEdit, noteRef,
  updating, canUpdate, onUpdate, error, asking, onKeep, onDrop }: CardProps) {
  const titleId = useId();
  const askRef = useRef<HTMLDivElement>(null);
  // the prompt takes the focus (on Keep editing), so keyboard and screen-reader users land on it
  // one frame later: the ✓ press that opened it would otherwise take the focus back as the press ends
  useEffect(() => {
    if (!asking) return;
    const f = requestAnimationFrame(() => askRef.current?.querySelector('button')?.focus());
    return () => cancelAnimationFrame(f);
  }, [asking]);
  return (
    <li>
      <Card tone={card.flagged ? 'flag' : 'white'} className="nw-sumcard" data-fresh={fresh || undefined} aria-labelledby={titleId} role="group">
        <div className="nw-sumcard__row">
          <div className="nw-grow nw-sumcard__body">
            <h2 id={titleId}>{card.title}</h2>
            {editable ? (
              <textarea className="nw-field nw-sumcard__edit" aria-label={`Edit ${card.title}`} value={card.text} maxLength={MAX_TEXT}
                rows={Math.min(6, Math.max(2, Math.ceil(card.text.length / 34)))}
                onChange={(e) => onText(e.target.value)} onBlur={onBlurEdit} />
            ) : (
              <p className="nw-body">{card.text}</p>
            )}
          </div>
          <div className="nw-sumcard__keys">
            <Key tone={ticked ? 'mint' : 'light'} down={ticked} label={`Mark ${card.title} as right`} onPress={onTick} disabled={updating}><TickGlyph /></Key>
            <Key tone={card.flagged ? 'flag' : 'light'} down={card.flagged} label={`Flag ${card.title}`} onPress={onFlag} disabled={updating}><PenGlyph /></Key>
          </div>
        </div>
        {card.flagged && (
          <>
            <textarea ref={noteRef} className="nw-field nw-sumcard__note" aria-label={`Note for ${card.title}`}
              placeholder="What should change?" value={card.note} maxLength={MAX_NOTE} readOnly={updating}
              onChange={(e) => onNote(e.target.value)} onBlur={onBlurEdit} />
            <Pill wide className="nw-sumcard__update" label={`${updating ? 'Updating' : 'Update'} ${card.title}`} aria-busy={updating || undefined}
              disabled={updating || !canUpdate || !card.note.trim()} onPress={onUpdate}>
              {updating ? 'Updating…' : 'Update this card'}
            </Pill>
          </>
        )}
        {/* mounted empty, so screen readers announce the text when it appears */}
        <p className="nw-sm nw-sumcard__done" role="status">{fresh ? 'Updated ✓' : ''}</p>
        {error && <p className="nw-error" role="alert">{error}</p>}
        {asking && card.flagged && (
          <div className="nw-sumcard__ask" role="group" aria-label="Drop your note?" ref={askRef}>
            <p className="nw-body">Drop your note?</p>
            <div className="nw-row">
              <Key className="nw-pill" act="click" onPress={onKeep}>Keep editing</Key>
              <Key className="nw-pill" act="click" onPress={onDrop}>Drop it</Key>
            </div>
          </div>
        )}
      </Card>
    </li>
  );
}

function TickGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.6"
      strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
  );
}

function PenGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2"
      strokeLinecap="round" strokeLinejoin="round"><path d="M14.5 5.5l4 4M4 20l1-5L15.5 4.5a2.1 2.1 0 013 3L8 18z" /></svg>
  );
}
