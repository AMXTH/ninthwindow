import { TestIdeasCard } from './TestIdeas.tsx';
import { useEffect, useId, useState } from 'react';
import { Card } from '@nw/ui/Card.tsx';
import { Key } from '@nw/ui/Key.tsx';
import { ownerFetch, OwnerError, type KeyDate, type OwnerSettings } from '../api.ts';
import { signOut } from '../auth.ts';
import { IDLE_CHOICES, DEFAULT_IDLE_MINUTES, useIdleMinutes } from '../idle.ts';
import { ALERT_KINDS, ALERT_LABEL, DEFAULT_SOUND, PUSHOVER_SOUNDS, type AlertKind } from '../alerts.ts';
import { failWords, Loading, shortDate, useOwner } from './parts.tsx';

type Note = { text: string; error?: boolean } | null;
const SAVED = 'Saved.';
const isLink = (s: string) => /^https:\/\//i.test(s);

/**
 * The owner's settings (owner-settings): a sound and a Test key per alert kind, the key dates shown on the Floor
 * before they expire, the brief promise in hours, the brief and handover auto-send waits, the full version (Plan 4a: rate,
 * margin, jobs at once, weekly hours and the pause switch), texts to clients, the monthly AI limit, and Sign out.
 * Each part saves on its own.
 */
export function Settings() {
  const load = useOwner<OwnerSettings>('owner-settings', null, 'settings', { method: 'GET' });
  const [s, setS] = useState<OwnerSettings | null>(null);
  useEffect(() => { if (load.data) setS(load.data); }, [load.data]);

  /** POSTs a partial; the answer is all of the settings. */
  const save = async (patch: Partial<OwnerSettings>): Promise<Note> => {
    try {
      const next = await ownerFetch<OwnerSettings>('owner-settings', { body: JSON.stringify(patch) });
      setS(next);
      if (patch.idleMinutes !== undefined) useIdleMinutes.getState().set(next.idleMinutes ?? patch.idleMinutes);
      return { text: SAVED };
    } catch (e) {
      if (e instanceof OwnerError && e.code === 'sms_not_configured') {
        return { text: "Twilio isn't set up yet: add its secrets in Supabase first.", error: true };
      }
      if (e instanceof OwnerError && e.code === 'bad_request') return { text: "That couldn't be saved. Check it and try again.", error: true };
      const w = failWords(e);
      return w ? { text: w, error: true } : null;
    }
  };

  return (
    <section className="nw-screen fl-settings">
      <a href="#floor" className="fl-link fl-back">‹ Floor</a>
      <h1 className="fl-title">Settings</h1>
      <Loading error={load.error} loading={load.loading && !s} />
      {s && (
        <>
          <Alerts settings={s} save={save} />
          <KeyDates dates={s.keyDates} save={save} />
          <BriefHours hours={s.briefHours} save={save} />
          <BriefAutoHours hours={s.briefAutoHours ?? 3} save={save} />
          {s.path2 && <FullVersion p={s.path2} save={save} />}
          <HandoverHours hours={s.handoverAutoHours ?? 3} save={save} />
          <HandoverExtra text={s.handoverExtra ?? ''} save={save} />
          <IdleSignOut minutes={s.idleMinutes ?? DEFAULT_IDLE_MINUTES} save={save} />
          <Texts on={s.smsEnabled} save={save} />
          <AiLimit limit={s.aiMonthlyLimitUsd ?? null} spent={s.aiSpendMonthUsd ?? null} save={save} />
          <TestIdeasCard />
        </>
      )}
      <Key onPress={() => void signOut()}>Sign out</Key>
    </section>
  );
}

type Save = (patch: Partial<OwnerSettings>) => Promise<Note>;

function Said({ note }: { note: Note }) {
  if (!note) return null;
  return <p className={note.error ? 'nw-error' : 'fl-ok'} role={note.error ? 'alert' : 'status'}>{note.text}</p>;
}

function Alerts({ settings, save }: { settings: OwnerSettings; save: Save }) {
  const [note, setNote] = useState<Note>(null);
  const sound = (k: AlertKind) => settings.alertSounds[k] ?? DEFAULT_SOUND[k];
  const pick = async (k: AlertKind, value: string) => {
    setNote(null);
    setNote(await save({ alertSounds: { ...settings.alertSounds, [k]: value } }));
  };
  const test = async (k: AlertKind) => {
    setNote(null);
    try {
      const r = await ownerFetch<{ outcome?: string }>('owner-alerts', { body: JSON.stringify({ test: k }) });
      setNote(r.outcome === 'failed'
        ? { text: "The test alert couldn't be delivered. Check the Pushover and email secrets.", error: true }
        : { text: r.outcome === 'emailed' ? `Test sent by email (Pushover didn't answer): ${ALERT_LABEL[k]}.` : `Test sent: ${ALERT_LABEL[k]}.` });
    } catch (e) {
      const w = failWords(e);
      if (w) setNote({ text: w, error: true });
    }
  };
  return (
    <Card className="fl-set">
      <h2>Alerts</h2>
      <ul className="fl-plain fl-alerts">
        {ALERT_KINDS.map((k) => (
          <li key={k} className="nw-row">
            <label className="nw-grow fl-alerts__kind" htmlFor={`sound-${k}`}>{ALERT_LABEL[k]}</label>
            <select id={`sound-${k}`} className="nw-field fl-select" value={sound(k)} onChange={(e) => void pick(k, e.target.value)}>
              {PUSHOVER_SOUNDS.map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
            <Key label={`Test ${ALERT_LABEL[k]}`} onPress={() => void test(k)}>Test</Key>
          </li>
        ))}
      </ul>
      <Said note={note} />
    </Card>
  );
}

/**
 * The owner's copy of the Anthropic Console's monthly spend limit (AI spend warnings): whole dollars 1 to 10,000, blank
 * is off. The hourly job warns at 75% and 90% of it. Below it, this month's spend so far: our own estimate.
 */
function AiLimit({ limit, spent, save }: { limit: number | null; spent: number | null; save: Save }) {
  const shown = limit === null ? '' : String(limit);
  const [value, setValue] = useState(shown);
  const [note, setNote] = useState<Note>(null);
  const id = useId();
  useEffect(() => setValue(shown), [shown]);
  const off = value.trim() === '';
  const valid = off || whole(value, 1, 10000);
  const next = off ? null : Number(value);
  return (
    <Card className="fl-set">
      <label htmlFor={id}><h2>Monthly AI limit ($)</h2></label>
      <p className="nw-sm">Set it to the monthly spend limit in the Anthropic Console. You get a warning at 75% and at 90% of it. Leave it blank to turn the warnings off.</p>
      <div className="nw-row">
        <input id={id} className="nw-field fl-hours" type="number" inputMode="numeric" min={1} max={10000} step={1} value={value}
          placeholder="Off" onChange={(e) => { setValue(e.target.value); setNote(null); }} />
        <Key tone="dark" disabled={!valid || next === limit} onPress={async () => setNote(await save({ aiMonthlyLimitUsd: next }))}>Save</Key>
      </div>
      {!valid && <p className="nw-error">Blank, or a whole number from 1 to 10,000.</p>}
      {spent !== null && (
        <p className="nw-sm">This month so far: about ${spent.toFixed(2)} (an estimate: other use of the same API key isn't counted).</p>
      )}
      <Said note={note} />
    </Card>
  );
}

const blank = (): KeyDate => ({ key: `key-${Date.now().toString(36)}`, label: '', expires: '', doc: '' });

function KeyDates({ dates, save }: { dates: KeyDate[]; save: Save }) {
  const [editing, setEditing] = useState<{ index: number; d: KeyDate } | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [busy, setBusy] = useState(false);
  const ids = useId();

  const commit = async (next: KeyDate[]) => {
    setBusy(true);
    setNote(null);
    const r = await save({ keyDates: next });
    setBusy(false);
    setNote(r);
    return !r?.error;
  };
  const saveEdit = async () => {
    if (!editing) return;
    const d = { ...editing.d, label: editing.d.label.trim(), doc: editing.d.doc.trim() };
    if (!d.label || !d.expires) return setNote({ text: 'Give it a name and a date.', error: true });
    const next = editing.index < dates.length ? dates.map((x, i) => (i === editing.index ? d : x)) : [...dates, d];
    if (await commit(next)) setEditing(null);
  };
  const field = (k: 'label' | 'expires' | 'doc') => ({
    id: `${ids}-${k}`, className: 'nw-field', value: editing?.d[k] ?? '',
    onChange: (e: { target: { value: string } }) => setEditing((x) => x && { ...x, d: { ...x.d, [k]: e.target.value } }),
  });

  return (
    <Card className="fl-set">
      <h2>Key dates</h2>
      <p className="nw-sm">Shown on the Floor from 5 days before each date.</p>
      <ul className="fl-plain fl-dates">
        {dates.map((d, i) => (editing?.index === i ? null : (
          <li key={d.key} className="fl-date">
            <span className="nw-grow fl-need__text">
              <b>{d.label}</b>
              <span className="nw-sm">{shortDate(d.expires + 'T12:00:00Z')} {d.expires.slice(0, 4)}</span>
              {d.doc && (isLink(d.doc)
                ? <a className="fl-link" href={d.doc} target="_blank" rel="noopener noreferrer">{d.doc.replace(/^https:\/\//i, '')}</a>
                : <span className="nw-sm">{d.doc}</span>)}
            </span>
            <span className="nw-row">
              <Key label={`Edit ${d.label}`} disabled={busy} onPress={() => { setNote(null); setEditing({ index: i, d }); }}>Edit</Key>
              <Key label={`Remove ${d.label}`} disabled={busy} onPress={() => void commit(dates.filter((_, j) => j !== i))}>Remove</Key>
            </span>
          </li>
        )))}
      </ul>
      {editing ? (
        <div className="fl-form" role="group" aria-label={editing.index < dates.length ? 'Edit key date' : 'New key date'}>
          <label className="nw-label" htmlFor={`${ids}-label`}>Name</label>
          <input {...field('label')} maxLength={60} />
          <label className="nw-label" htmlFor={`${ids}-expires`}>Expires on</label>
          <input {...field('expires')} type="date" />
          <label className="nw-label" htmlFor={`${ids}-doc`}>Doc link (how to renew)</label>
          <input {...field('doc')} maxLength={120} inputMode="url" />
          <div className="nw-row">
            <Key tone="dark" className="nw-grow" disabled={busy} onPress={() => void saveEdit()}>Save</Key>
            <Key disabled={busy} onPress={() => { setEditing(null); setNote(null); }}>Cancel</Key>
          </div>
        </div>
      ) : (
        dates.length < 10 && <Key onPress={() => { setNote(null); setEditing({ index: dates.length, d: blank() }); }}>Add a key date</Key>
      )}
      <Said note={note} />
    </Card>
  );
}

function BriefHours({ hours, save }: { hours: number; save: Save }) {
  const [value, setValue] = useState(String(hours));
  const [note, setNote] = useState<Note>(null);
  const id = useId();
  useEffect(() => setValue(String(hours)), [hours]);
  const n = Number(value);
  const valid = Number.isInteger(n) && n >= 24 && n <= 168;
  return (
    <Card className="fl-set">
      <label htmlFor={id}><h2>Brief promise (hours)</h2></label>
      <p className="nw-sm">How long after an order its brief is due: 24 to 168.</p>
      <div className="nw-row">
        <input id={id} className="nw-field fl-hours" type="number" inputMode="numeric" min={24} max={168} step={1} value={value}
          onChange={(e) => { setValue(e.target.value); setNote(null); }} />
        <Key tone="dark" disabled={!valid || n === hours} onPress={async () => setNote(await save({ briefHours: n }))}>Save</Key>
      </div>
      {!valid && value !== '' && <p className="nw-error">A whole number from 24 to 168.</p>}
      <Said note={note} />
    </Card>
  );
}

function BriefAutoHours({ hours, save }: { hours: number; save: Save }) {
  const [value, setValue] = useState(String(hours));
  const [note, setNote] = useState<Note>(null);
  const id = useId();
  useEffect(() => setValue(String(hours)), [hours]);
  const n = Number(value);
  const valid = Number.isInteger(n) && n >= 1 && n <= 23;
  return (
    <Card className="fl-set">
      <label htmlFor={id}><h2>Brief wait (hours)</h2></label>
      <p className="nw-sm">After a draft brief is ready, it goes to the client by itself after this many hours: 1 to 23. You get reminders at 1 hour and 30 minutes left.</p>
      <div className="nw-row">
        <input id={id} className="nw-field fl-hours" type="number" inputMode="numeric" min={1} max={23} step={1} value={value}
          onChange={(e) => { setValue(e.target.value); setNote(null); }} />
        <Key tone="dark" disabled={!valid || n === hours} onPress={async () => setNote(await save({ briefAutoHours: n }))}>Save</Key>
      </div>
      {!valid && value !== '' && <p className="nw-error">A whole number from 1 to 23.</p>}
      <Said note={note} />
    </Card>
  );
}

type Path2 = NonNullable<OwnerSettings['path2']>;
const whole = (v: string, lo: number, hi: number) => { const n = Number(v); return v.trim() !== '' && Number.isInteger(n) && n >= lo && n <= hi; };

/**
 * The full version (Path 2): the full version's base in whole dollars ($0 to $1,000) and the hours it covers (0 to 20),
 * the recommended version's base and hours (the same ranges), the hourly rate past the base in whole dollars ($10 to
 * $500), the margin (0 to 100%), jobs in progress at once (1 to 5), the owner's hours a week (1 to 60), saved together;
 * and "Pause full-version offers", which saves at once. owner-settings takes the whole object each time.
 */
function FullVersion({ p, save }: { p: Path2; save: Save }) {
  const init = () => ({
    base: String(p.baseCents / 100), baseHours: String(p.baseHours), recBase: String(p.recBaseCents / 100), recBaseHours: String(p.recBaseHours),
    rate: String(p.rateCents / 100), margin: String(p.marginPct), slots: String(p.slots), weekly: String(p.weeklyHours),
  });
  const [f, setF] = useState(init);
  const [note, setNote] = useState<Note>(null);
  const [busy, setBusy] = useState(false);
  const ids = {
    base: useId(), baseHours: useId(), recBase: useId(), recBaseHours: useId(), rate: useId(), margin: useId(), slots: useId(), weekly: useId(),
    pause: useId(),
  };
  useEffect(() => setF(init()), [p.baseCents, p.baseHours, p.recBaseCents, p.recBaseHours, p.rateCents, p.marginPct, p.slots, p.weeklyHours]);
  const ok = {
    base: whole(f.base, 0, 1000), baseHours: whole(f.baseHours, 0, 20), recBase: whole(f.recBase, 0, 1000), recBaseHours: whole(f.recBaseHours, 0, 20),
    rate: whole(f.rate, 10, 500), margin: whole(f.margin, 0, 100), slots: whole(f.slots, 1, 5), weekly: whole(f.weekly, 1, 60),
  };
  const valid = Object.values(ok).every(Boolean);
  const next: Path2 = {
    rateCents: Number(f.rate) * 100, marginPct: Number(f.margin), baseCents: Number(f.base) * 100, baseHours: Number(f.baseHours),
    recBaseCents: Number(f.recBase) * 100, recBaseHours: Number(f.recBaseHours), slots: Number(f.slots), weeklyHours: Number(f.weekly),
    paused: p.paused,
  };
  const changed = valid && (Object.keys(next) as (keyof Path2)[]).some((k) => next[k] !== p[k]);
  const commit = async (patch: Path2) => {
    setBusy(true);
    setNote(null);
    setNote(await save({ path2: patch }));
    setBusy(false);
  };
  const input = (k: keyof typeof f, min: number, max: number) => ({
    id: ids[k], className: 'nw-field fl-hours', type: 'number', inputMode: 'numeric' as const, min, max, step: 1, value: f[k],
    onChange: (e: { target: { value: string } }) => { setF((x) => ({ ...x, [k]: e.target.value })); setNote(null); },
  });
  return (
    <Card className="fl-set">
      <h2>Full version</h2>
      <p className="nw-sm">How the quote sent with each brief is priced, and how many full builds you take on.</p>
      <label className="nw-label" htmlFor={ids.base}>Full version base ($, 0 to 1,000)</label>
      <input {...input('base', 0, 1000)} />
      <label className="nw-label" htmlFor={ids.baseHours}>Hours the base covers (0 to 20)</label>
      <input {...input('baseHours', 0, 20)} />
      <label className="nw-label" htmlFor={ids.recBase}>Recommended version base ($, 0 to 1,000)</label>
      <input {...input('recBase', 0, 1000)} />
      <label className="nw-label" htmlFor={ids.recBaseHours}>Hours the recommended base covers (0 to 20)</label>
      <input {...input('recBaseHours', 0, 20)} />
      <label className="nw-label" htmlFor={ids.rate}>Rate ($ an hour past the base, 10 to 500)</label>
      <input {...input('rate', 10, 500)} />
      <label className="nw-label" htmlFor={ids.margin}>Margin (%, 0 to 100)</label>
      <input {...input('margin', 0, 100)} />
      <label className="nw-label" htmlFor={ids.slots}>Jobs at once (1 to 5)</label>
      <input {...input('slots', 1, 5)} />
      <label className="nw-label" htmlFor={ids.weekly}>Your hours a week (1 to 60)</label>
      <input {...input('weekly', 1, 60)} />
      {!valid && <p className="nw-error">Whole numbers in the ranges shown.</p>}
      <Key tone="dark" disabled={!changed || busy} onPress={() => void commit(next)}>Save</Key>
      <div className="nw-row">
        <span id={ids.pause} className="nw-grow">Pause full-version offers</span>
        <button type="button" role="switch" aria-checked={p.paused} aria-labelledby={ids.pause} className="fl-switch" disabled={busy}
          onClick={() => void commit({ ...p, paused: !p.paused })}>
          <span />
        </button>
      </div>
      <p className="nw-sm">While paused, new briefs go without a quote. Jobs already chosen carry on.</p>
      <Said note={note} />
    </Card>
  );
}

function HandoverHours({ hours, save }: { hours: number; save: Save }) {
  const [value, setValue] = useState(String(hours));
  const [note, setNote] = useState<Note>(null);
  const id = useId();
  useEffect(() => setValue(String(hours)), [hours]);
  const n = Number(value);
  const valid = Number.isInteger(n) && n >= 1 && n <= 47;
  return (
    <Card className="fl-set">
      <label htmlFor={id}><h2>Handover wait (hours)</h2></label>
      <p className="nw-sm">After a handover is ready for your check, it goes to the client by itself after this many hours: 1 to 47. You get a reminder an hour before.</p>
      <div className="nw-row">
        <input id={id} className="nw-field fl-hours" type="number" inputMode="numeric" min={1} max={47} step={1} value={value}
          onChange={(e) => { setValue(e.target.value); setNote(null); }} />
        <Key tone="dark" disabled={!valid || n === hours} onPress={async () => setNote(await save({ handoverAutoHours: n }))}>Save</Key>
      </div>
      {!valid && value !== '' && <p className="nw-error">A whole number from 1 to 47.</p>}
      <Said note={note} />
    </Card>
  );
}

const MAX_EXTRA = 2000;
function HandoverExtra({ text, save }: { text: string; save: Save }) {
  const [value, setValue] = useState(text);
  const [note, setNote] = useState<Note>(null);
  const id = useId();
  useEffect(() => setValue(text), [text]);
  return (
    <Card className="fl-set">
      <label htmlFor={id}><h2>Handover email extra</h2></label>
      <p className="nw-sm">An optional block added to the handover email, such as how to reach you. Leave it empty for none.</p>
      <textarea id={id} className="nw-field fl-build__note" value={value} maxLength={MAX_EXTRA}
        onChange={(e) => { setValue(e.target.value); setNote(null); }} />
      <p className="nw-sm">{value.length.toLocaleString('en-US')} / {MAX_EXTRA.toLocaleString('en-US')} characters</p>
      <Key tone="dark" disabled={value.trim() === text.trim()} onPress={async () => setNote(await save({ handoverExtra: value.trim() }))}>Save</Key>
      <Said note={note} />
    </Card>
  );
}

function IdleSignOut({ minutes, save }: { minutes: number; save: Save }) {
  const [note, setNote] = useState<Note>(null);
  const id = useId();
  return (
    <Card className="fl-set">
      <label htmlFor={id}><h2>Sign out when idle</h2></label>
      <p className="nw-sm">After this long without a touch, the Floor asks "Still there?" and signs you out 30 seconds later.</p>
      <select id={id} className="nw-field fl-select" value={minutes}
        onChange={async (e) => { setNote(null); setNote(await save({ idleMinutes: Number(e.target.value) })); }}>
        {IDLE_CHOICES.map((m) => <option key={m} value={m}>{m} {m === 1 ? 'minute' : 'minutes'}</option>)}
      </select>
      <Said note={note} />
    </Card>
  );
}

function Texts({ on, save }: { on: boolean; save: Save }) {
  const [note, setNote] = useState<Note>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const flip = async () => {
    setBusy(true);
    setNote(null);
    setNote(await save({ smsEnabled: !on }));
    setBusy(false);
  };
  return (
    <Card className="fl-set">
      <div className="nw-row">
        <h2 id={id} className="nw-grow">Texts to clients</h2>
        <button type="button" role="switch" aria-checked={on} aria-labelledby={id} className="fl-switch" disabled={busy} onClick={() => void flip()}>
          <span />
        </button>
      </div>
      <p className="nw-sm">Switch on once Twilio has approved your number.</p>
      <Said note={note} />
    </Card>
  );
}
