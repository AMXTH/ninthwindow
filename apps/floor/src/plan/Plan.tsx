import { useEffect, useRef, useState } from 'react';
import './plan.css';
import { Card } from '@nw/ui/Card.tsx';
import { HoldButton } from '@nw/ui/HoldButton.tsx';
import { Key } from '@nw/ui/Key.tsx';
import { Sheet } from '@nw/ui/Sheet.tsx';
import { useGhToken } from '@nw/devtools/store.ts';
import { failWords, Loading } from '../screens/parts.tsx';
import { OwnerError } from '../api.ts';
import { useSession } from '../auth.ts';
import { Composer } from './Composer.tsx';
import { TurningCube } from './GaugeCube.tsx';
import { GitHubError, pullPlan, pushProgress } from './github.ts';
import { allDates, briefing, daysTo, inDays, longDay, nowLine, planMath, shortDay, type Maths, type PlanData } from './model.ts';
import { NO_TOKEN, Notes } from './Notes.tsx';
import { usePlan } from './store.ts';
import { SwipeDeck, type DeckHandle } from './SwipeDeck.tsx';
import { Led, WindowPage } from './WindowPage.tsx';

const TABS = [['', 'Windows'], ['next', 'Next'], ['notes', 'Notes'], ['dates', 'Dates']] as const;

/**
 * The Plan tab: the business plan as nine windows. #plan is the cube and the deck, #plan-w-<id> one window, #plan-next what
 * to do with the time there is, #plan-notes the notes for Claude, #plan-dates the dates and Sync.
 */
export function Plan({ view }: { view: string }) {
  const { data, error, load, setError } = usePlan();
  const [note, setNote] = useState<string | null | undefined>(undefined);
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => { void load(); }, [load]);
  // kept between tabs, so the plan opens at once; dropped on sign-out
  useEffect(() => () => { if (useSession.getState().status !== 'signedIn') usePlan.getState().reset(); }, []);
  useEffect(() => { setError(null); setSaid(null); window.scrollTo(0, 0); }, [view, setError]);

  if (!data) return <section className="nw-screen"><h1 className="fl-title">Plan</h1><Loading error={error} loading={!error} />{error && <Key act="click" onPress={() => void load()}>Try again</Key>}</section>;
  if (!data.plan) return <section className="nw-screen"><h1 className="fl-title">Plan</h1>{error && <p className="nw-error" role="alert">{error}</p>}<Card className="pl-gadget"><p>Your plan isn't here yet. It waits in your private notes repo, and Sync brings it in.</p><SyncKey data={data} /></Card></section>;

  const m = planMath(data.plan, data.ticks), at = view.startsWith('w-') ? data.plan.windows.findIndex((w) => w.id === view.slice(2)) : -1;
  return (
    <section className="nw-screen pl">
      {at < 0 && <h1 className="fl-title">Plan</h1>}
      {at < 0 && (
        <nav className="pl-tabs" aria-label="Plan">
          {TABS.map(([v, l]) => <a key={v} href={v ? `#plan-${v}` : '#plan'} aria-current={(TABS.some(([t]) => t === view) ? view : '') === v ? 'page' : undefined}>{l}</a>)}
        </nav>
      )}
      {error && <p className="nw-error" role="alert">{error}</p>}
      {said && <p className="fl-ok" role="status">{said}</p>}
      {at >= 0 ? <WindowPage key={view} data={data} m={m} at={at} onNote={() => setNote(data.plan!.windows[at]!.id)} />
        : view === 'next' ? <Next m={m} />
          : view === 'notes' ? <Notes data={data} />
            : view === 'dates' ? <Dates data={data} />
              : <Windows data={data} m={m} />}
      {note !== undefined && (
        <Composer windows={data.plan.windows} win={note} onClose={() => setNote(undefined)} onKept={(_, tidied) => {
          setNote(undefined);
          setSaid('Kept. Tidying your words…');
          void tidied.then((ok) => setSaid(ok ? 'Kept and tidied. Send it from Notes.' : 'Kept as you said it. It’s in Notes.'));
        }} />
      )}
    </section>
  );
}

/** Where the deck was left, so coming back from a window opens on it. */
let last = 0;

function Windows({ data, m }: { data: PlanData; m: Maths }) {
  const ws = data.plan!.windows, all = m.all();
  const [at, setAt] = useState(Math.min(last, ws.length - 1));
  const [brief, setBrief] = useState(false);
  const deck = useRef<DeckHandle>(null);
  const face = data.plan!.faces?.[Math.floor(at / 3)];
  return (
    <>
      <div className="pl-stage">
        <TurningCube levels={m.levels()} at={at} onPick={(i) => { if (i === at) location.hash = `#plan-w-${ws[i]!.id}`; else deck.current?.jump(i); }} />
        <div>
          <b className="pl-pct">{Math.round(all.level * 100)}%</b>
          <p><b>{all.done} of {all.all}</b> steps done, {all.moving} in motion</p>
          <p className="nw-sm">Window {at + 1}{face ? `, ${face} side` : ''}</p>
        </div>
      </div>
      <SwipeDeck ref={deck} label="Windows" start={at} count={ws.length} keyOf={(i) => ws[i]!.id} nameOf={(i) => ws[i]!.name} onIndex={(i) => { last = i; setAt(i); }} card={(i) => {
        const w = ws[i]!, s = m.sum(w.items);
        return (
          <a className={`nw-card pl-card${i % 3 === 0 ? ' nw-card--ink' : ''}`} href={`#plan-w-${w.id}`}>
            <span className="pl-card__top"><span>{i + 1}</span><b>{s.done} of {s.all}</b></span>
            <h2>{w.name}</h2>
            <p>{nowLine(w, m, data.ticks)}</p>
            <span className="pl-leds">{w.items.filter((x) => m.state(x.id) !== 'l').map((x) => <Led key={x.id} state={m.state(x.id)} />)}</span>
          </a>
        );
      }} />
      <Key act="click" onPress={() => setBrief(true)}>Briefing</Key>
      {brief && <Briefing lines={briefing(data)} onClose={() => setBrief(false)} />}
    </>
  );
}

/** The state of things in a few sentences, read out by the phone if asked. */
function Briefing({ lines, onClose }: { lines: string[]; onClose: () => void }) {
  const can = typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined';
  const [on, setOn] = useState(false);
  useEffect(() => () => { if (can) speechSynthesis.cancel(); }, [can]);
  const say = () => {
    speechSynthesis.cancel();
    if (on) { setOn(false); return; }
    // a sentence or two at a time: Chrome cuts one long speech off
    const parts = lines.map((l) => new SpeechSynthesisUtterance(l));
    const over = () => setOn(false);
    parts.forEach((u) => { u.lang = 'en-US'; u.onerror = over; });
    parts.at(-1)!.onend = over;
    parts.forEach((u) => speechSynthesis.speak(u));
    setOn(true);
  };
  return (
    <Sheet title="Briefing" onClose={onClose}>
      {lines.map((l) => <p key={l}>{l}</p>)}
      {can && <Key act="click" tone={on ? 'flag' : 'dark'} onPress={say}>{on ? 'Stop' : 'Read it to me'}</Key>}
      <Key act="click" onPress={onClose}>Close</Key>
    </Sheet>
  );
}

const TIMES = [[10, '10 minutes'], [60, 'An hour'], [480, 'Half a day']] as const;

function Next({ m }: { m: Maths }) {
  const [t, setT] = useState(1);
  const [more, setMore] = useState(false);
  const free = m.ready().filter((s) => (s.minutes ?? 60) <= TIMES[t]![0]), show = more ? free : free.slice(0, 5);
  return (
    <>
      <p className="nw-label" id="pl-time">How long have you got?</p>
      <div className="pl-seg" role="group" aria-labelledby="pl-time">
        {TIMES.map(([, l], i) => <Key key={l} act="click" tone={i === t ? 'dark' : 'light'} aria-pressed={i === t} onPress={() => { setT(i); setMore(false); }}>{l}</Key>)}
      </div>
      <p className="nw-sm">Only steps with nothing in their way, the biggest unlock first. The times are guesses.</p>
      {show.map((s) => (
        <Card key={s.id} className="pl-next">
          <h2>{s.title}</h2>
          <p className="nw-sm">{s.win.name}{s.opens ? ` · opens up ${s.opens} ${s.opens === 1 ? 'step' : 'steps'}` : ''}{s.claude ? ' · Claude can start this' : ''}</p>
          <div className="pl-note__keys">
            <Key act="click" tone="mint" aria-label={`Done: ${s.title}`} onPress={() => void usePlan.getState().tick(s.id, 'd')}>Done</Key>
            <Key act="click" aria-label={`Open: ${s.title}`} onPress={() => { location.hash = `#plan-w-${s.win.id}`; }}>Open</Key>
          </div>
        </Card>
      ))}
      {free.length === 0 && <Card><p>Nothing that short is free right now. Try a longer time.</p></Card>}
      {free.length > 5 && <Key act="click" onPress={() => setMore(!more)}>{more ? 'Show fewer' : `Show all ${free.length}`}</Key>}
    </>
  );
}

function Dates({ data }: { data: PlanData }) {
  const [title, setTitle] = useState('');
  const [on, setOn] = useState('');
  const add = async () => {
    if (!title.trim() || !on) return;
    try {
      await usePlan.getState().addDate({ id: crypto.randomUUID(), title: title.trim(), on });
      setTitle('');
      setOn('');
    } catch { /* said at the top of the screen; what was typed stays */ }
  };
  return (
    <>
      {allDates(data).map((d) => {
        const n = daysTo(d.on);
        return (
          <Card key={d.id} className="pl-date" tone={n >= 0 && n < 14 ? 'flag' : 'white'}>
            <h2>{d.title}</h2>
            <p>{longDay(d.on)}, {inDays(n)}</p>
            {d.note && <p className="nw-sm">{d.note}</p>}
            {d.mine && <HoldButton tone="light" label="Hold to remove" onHold={() => { usePlan.getState().deleteDate(d.id).catch(() => {}); }} />}
          </Card>
        );
      })}
      <Card className="pl-gadget">
        <h2>Add a date</h2>
        <label className="nw-label">What is it?<input className="nw-field" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="nw-label">Date<input className="nw-field" type="date" value={on} onChange={(e) => setOn(e.target.value)} /></label>
        <Key act="click" tone="dark" disabled={!title.trim() || !on} onPress={() => void add()}>Add it</Key>
      </Card>
      <Card className="pl-gadget">
        <h2>Sync with Claude</h2>
        <p className="nw-sm">Brings in what Claude changed in the plan and its answers to your notes, and tells Claude what you ticked. Your ticks stay. Plan from {shortDay(data.plan!.asOf)}.</p>
        <SyncKey data={data} />
      </Card>
    </>
  );
}

/** Pulls plan/plan.json into the app, then leaves the owner's ticks and dates beside it for Claude. */
function SyncKey({ data }: { data: PlanData }) {
  const token = useGhToken((s) => s.token);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const sync = async () => {
    if (!token) { setMsg({ ok: false, text: NO_TOKEN }); return; }
    setBusy(true);
    setMsg(null);
    try {
      const doc = await pullPlan(token);
      if (!doc && !data.plan) { setMsg({ ok: false, text: 'There is no plan in your notes repo yet. Ask Claude to add plan/plan.json.' }); return; }
      const fresh = !!doc && JSON.stringify(doc) !== JSON.stringify(data.plan);
      if (doc && (fresh || !data.plan)) await usePlan.getState().savePlan(doc);
      await pushProgress(usePlan.getState().data ?? data, token);
      setMsg({ ok: true, text: fresh ? 'Synced. The plan has news.' : 'Synced. Nothing new in the plan.' });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof GitHubError ? e.message : e instanceof OwnerError && e.code === 'bad_plan' ? 'The plan file has a mistake in it. Ask Claude to check plan/plan.json.' : failWords(e) ?? '' });
    } finally { setBusy(false); }
  };
  return (
    <>
      <Key act="click" tone="dark" disabled={busy} onPress={() => void sync()}>{busy ? 'Syncing…' : 'Sync'}</Key>
      {msg && <p className={msg.ok ? 'fl-ok' : 'nw-error'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}
    </>
  );
}
