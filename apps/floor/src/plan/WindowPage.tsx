import { useState } from 'react';
import { Card } from '@nw/ui/Card.tsx';
import { Key } from '@nw/ui/Key.tsx';
import { GaugeCube, poseFor } from './GaugeCube.tsx';
import { NEXT_STATE, shortDay, STATE_WORD, type Gadget, type Maths, type PlanData, type Step } from './model.ts';
import { usePlan } from './store.ts';

export const Led = ({ state }: { state: string }) => <i className={`pl-led pl-led--${state}`} aria-hidden="true" />;

/** Scrolls to a step on this page and lights it, opening the fold it is in. */
function showStep(id: string) {
  const el = document.getElementById(`step-${id}`);
  if (!el) return;
  const fold = el.closest('details');
  if (fold) fold.open = true;
  el.scrollIntoView({ block: 'center' });
  el.classList.remove('pl-step--lit');
  void el.offsetWidth;
  el.classList.add('pl-step--lit');
}

/** One window of the plan: where it stands, its picture, Claude's read, the steps, and its notes. */
export function WindowPage({ data, m, at, onNote }: { data: PlanData; m: Maths; at: number; onNote: () => void }) {
  const doc = data.plan!, w = doc.windows[at]!, s = m.sum(w.items), n = doc.windows.length;
  const of = (...st: string[]) => w.items.filter((i) => st.includes(m.state(i.id)));
  const todo = [...of('p'), ...of('o').sort((a, b) => m.waits(a).length - m.waits(b).length)];
  const done = of('d'), later = of('l'), notes = data.notes.filter((x) => x.win === w.id);
  const side = (d: number) => doc.windows[(at + d + n) % n]!;
  return (
    <>
      <div className="pl-winhead">
        <a href="#plan" className="fl-link fl-back">‹ Plan</a>
        <span className="nw-grow" />
        {n > 1 && <><a className="fl-link pl-step-nav" href={`#plan-w-${side(-1).id}`} aria-label={`Previous: ${side(-1).name}`}>‹</a>
          <a className="fl-link pl-step-nav" href={`#plan-w-${side(1).id}`} aria-label={`Next: ${side(1).name}`}>›</a></>}
      </div>
      <h1 className="fl-title" tabIndex={-1}>{w.name}</h1>
      {w.sub && <p className="nw-sm">Window {at + 1}. {w.sub}</p>}
      <Card tone="ink" className="pl-hero">
        <GaugeCube levels={m.levels()} on={at} pose={poseFor(at)} />
        <div><b className="pl-pct">{Math.round(s.level * 100)}%</b><p>{s.done} of {s.all} done{s.moving ? `, ${s.moving} in motion` : ''}</p></div>
      </Card>
      {w.stand && <Card><h2>Where it stands</h2><p>{w.stand}</p></Card>}
      {w.gadgets?.map((g, i) => <Card key={i} className="pl-gadget"><h2>{g.title}</h2>{g.text && <p className="nw-sm">{g.text}</p>}<Picture g={g} m={m} here={new Set(w.items.map((x) => x.id))} doc={data} /></Card>)}
      <Card className="pl-steps">
        <h2>Steps</h2>
        <p className="nw-sm pl-legend"><span><Led state="o" />to do</span><span><Led state="p" />in motion</span><span><Led state="d" />done</span></p>
        {todo.length ? <ul className="fl-plain">{todo.map((i) => <StepRow key={i.id} s={i} m={m} />)}</ul> : <p>Nothing left to do here.</p>}
        {done.length > 0 && <details><summary>Done ({done.length})</summary><ul className="fl-plain">{done.map((i) => <StepRow key={i.id} s={i} m={m} />)}</ul></details>}
        {later.length > 0 && <details><summary>Later, not counted ({later.length})</summary><ul className="fl-plain">{later.map((i) => <StepRow key={i.id} s={i} m={m} />)}</ul></details>}
      </Card>
      {!!w.read?.length && <Card><h2>Claude's read</h2><ul className="pl-read">{w.read.map((r, i) => <li key={i}>{r}</li>)}</ul><p className="nw-sm">{shortDay(doc.asOf)}. An opinion, not a lawyer's or accountant's advice.</p></Card>}
      {!!w.drift?.length && <Card><h2>Plan and shop disagree</h2>{w.drift.map((d, i) => <dl key={i} className="pl-drift"><dt>The plan says</dt><dd>{d.plan}</dd><dt>What's true now</dt><dd>{d.found}</dd></dl>)}</Card>}
      <Card className="pl-gadget">
        <h2>Notes here</h2>
        {notes.map((x) => <a key={x.id} href="#plan-notes" className="fl-link">{x.title ?? x.raw.slice(0, 60)}</a>)}
        <Key act="click" onPress={onNote}>Leave a note</Key>
      </Card>
    </>
  );
}

function StepRow({ s, m }: { s: Step; m: Maths }) {
  const st = m.state(s.id), open = st === 'o' || st === 'p', waits = open ? m.waits(s) : [], opens = open ? m.opens(s.id) : 0;
  return (
    <li id={`step-${s.id}`} className="pl-step">
      <button type="button" className={`pl-switch pl-switch--${st}`} aria-label={`${s.title}: ${STATE_WORD[st]}. Tap for ${STATE_WORD[NEXT_STATE[st]]}.`}
        onClick={() => void usePlan.getState().tick(s.id, NEXT_STATE[st])}><Led state={st} /></button>
      <div>
        <b>{s.title}</b>
        {s.detail && <p className="nw-sm">{s.detail}</p>}
        {waits.length > 0 && <p className="nw-sm pl-waits">Waits for: {waits.map((x) => x.title).join(', ')}</p>}
        {opens > 0 && <p className="nw-sm pl-opens">Opens up {opens} {opens === 1 ? 'step' : 'steps'}</p>}
        {s.claude && open && <p className="nw-sm">Claude can start this</p>}
        {s.link?.startsWith('https://') && <a className="fl-link" href={s.link} target="_blank" rel="noreferrer">Open</a>}
      </div>
    </li>
  );
}

/** A window's picture, drawn from the plan's own data. */
function Picture({ g, m, here, doc }: { g: Gadget; m: Maths; here: Set<string>; doc: PlanData }) {
  const [on, setOn] = useState(0);
  const go = (id: string) => {
    if (here.has(id)) { showStep(id); return; }
    const w = doc.plan!.windows.find((x) => x.items.some((i) => i.id === id));
    if (w) { location.hash = `#plan-w-${w.id}`; setTimeout(() => showStep(id), 60); }
  };
  const light = (x: { item: string; label: string }) => (
    <button key={x.item} type="button" className={`pl-light pl-light--${m.state(x.item)}`} aria-label={`${x.label}: ${STATE_WORD[m.state(x.item)]}`} onClick={() => go(x.item)}>
      <Led state={m.state(x.item)} /><span>{x.label}</span>
    </button>
  );
  if (g.kind === 'chain') return <>{g.rows.map((r, i) => <div key={i} className="pl-chain">{r.map(light)}</div>)}</>;
  if (g.kind === 'lamps') return <div className="pl-lamps">{g.items.map(light)}</div>;
  if (g.kind === 'stops') {
    const stop = g.stops[on] ?? g.stops[0];
    return (
      <>
        <div className="pl-stops">{g.stops.map((x, i) => <button key={x.name} type="button" aria-label={x.name} aria-pressed={i === on} onClick={() => setOn(i)}>{i + 1}</button>)}</div>
        {stop && <p role="status"><b>{stop.name}</b><br />{stop.text}</p>}
      </>
    );
  }
  const total = (b: (typeof g.bars)[number]) => b.good + (b.bad ?? 0) + (b.other ?? 0), max = Math.max(1, ...g.bars.map(total)), pc = (v?: number) => `${(100 * (v ?? 0)) / max}%`;
  return (
    <>
      <div className="pl-bars" role="img" aria-label={g.bars.map((b) => `${b.label}: ${total(b)}`).join(', ')}>
        {g.bars.map((b) => (
          <div key={b.label}><span>{total(b)}</span><div>{!!b.other && <i className="pl-bar--other" style={{ height: pc(b.other) }} />}{!!b.bad && <i className="pl-bar--bad" style={{ height: pc(b.bad) }} />}<i style={{ height: pc(b.good) }} /></div><span>{b.label}</span></div>
        ))}
      </div>
      {g.legend && <p className="nw-sm pl-legend"><span><i className="pl-key" />{g.legend.good}</span>{g.legend.bad && <span><i className="pl-key pl-bar--bad" />{g.legend.bad}</span>}{g.legend.other && <span><i className="pl-key pl-bar--other" />{g.legend.other}</span>}</p>}
    </>
  );
}
