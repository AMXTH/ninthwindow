import { useId, useRef, useState, type FormEvent } from 'react';
import { Card } from '@nw/ui/Card.tsx';
import { Key } from '@nw/ui/Key.tsx';
import { Pill } from '@nw/ui/Pill.tsx';
import { Sheet } from '@nw/ui/Sheet.tsx';
import { ownerFetch, OwnerError, type ClientExport, type ClientFound } from '../api.ts';
import { clientFile } from '../clientFile.ts';
import { failWords, shortDate, StagePill } from './parts.tsx';

/** What each owner-client refusal says to the owner. */
export const CLIENT_ERROR: Record<string, string> = {
  confirm: "That isn't the order number.",
  open: "This order isn't over yet. Close it, or cancel and refund it, then delete.",
  busy: 'A build is running. Stop it first.',
  storage_failed: "The files couldn't be removed, so nothing else was deleted. Try again in a moment.",
  paid: 'They have just paid, so this is an order now. Search again.',
  not_found: 'That record is gone. Search again.',
  bad_name: 'Add a first name (60 characters at most).',
  bad_email: 'Check the email address.',
  bad_phone: 'Check the mobile number (US only), or leave it empty.',
};
const words = (e: unknown) => (e instanceof OwnerError && CLIENT_ERROR[e.code] ? CLIENT_ERROR[e.code]! : failWords(e));

/** What this screen cannot reach (privacy policy, "Your choices"): the owner does these by hand. */
export const BY_HAND = [
  'Stripe: their customer record. Keep the payments for taxes.',
  'Email: your inbox, and Resend’s sent list.',
  'GitHub: their app’s code in the studio repo.',
  'Backups: Supabase’s copies go by themselves in time.',
];

type Doing = { what: 'correct'; client: ClientFound } | { what: 'erase'; id: string; number: number } | { what: 'eraseDraft'; id: string };

function saveFile(html: string) {
  const href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  const a = Object.assign(document.createElement('a'), { href, download: `ninthwindow-data-${new Date().toISOString().slice(0, 10)}.html` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

/**
 * Client data: a client asked to see, correct or delete what we hold. Search by email, name or order number; each person
 * found has Get a copy (one file to send them) and Correct details, and each order its own Delete behind the typed order
 * number. Unpaid saved answers are deleted with one more tap. Nothing here emails the client.
 */
export function ClientData() {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<ClientFound[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [doing, setDoing] = useState<Doing | null>(null);
  const asked = useRef('');
  const field = useId();

  const find = async (text: string) => {
    const r = await ownerFetch<{ clients: ClientFound[] }>('owner-client', { body: JSON.stringify({ search: text }) });
    asked.current = text;
    setFound(r.clients);
  };
  /** One call at a time; what went wrong is said on the screen. */
  const run = async (what: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try { await what(); } catch (e) { setError(words(e)); } finally { setBusy(false); }
  };
  const search = (e?: FormEvent) => {
    e?.preventDefault();
    if (q.trim().length < 2) { setError('Type at least 2 characters.'); return; }
    void run(() => find(q.trim()));
  };
  const copy = (c: ClientFound) => run(async () => {
    const data = await ownerFetch<ClientExport>('owner-client', {
      body: JSON.stringify({ export: { orders: c.orders.map((o) => o.id), drafts: c.drafts.map((d) => d.id) } }), timeoutMs: 60_000,
    });
    const { html, missing } = await clientFile(data);
    saveFile(html);
    if (missing) setError(`Saved, but ${missing} ${missing === 1 ? 'file is' : 'files are'} missing from it. Try again before you send it.`);
    else setDone(`Copy saved to your downloads. Send it to ${c.email ?? 'them'}.`);
  });
  const finished = async (text: string) => {
    setDoing(null);
    setDone(text);
    // what is left; a failed refresh must not read as a failed change
    await find(asked.current).catch(() => setFound(null));
  };

  return (
    <section className="nw-screen fl-clients">
      <a href="#orders" className="fl-link fl-back">‹ Orders</a>
      <h1 className="fl-title">Client data</h1>
      <p className="nw-sm">For a client who asks to see, correct or delete what you hold. Only act on a message from the email on their order.</p>
      <form className="fl-clients__find" role="search" onSubmit={search}>
        <label className="nw-label" htmlFor={field}>Email, name or order number</label>
        <input id={field} className="nw-field" type="search" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={254} value={q}
          onChange={(e) => setQ(e.target.value)} />
        <Pill tone="dark" wide disabled={busy} onPress={() => search()}>{busy ? 'Working…' : 'Search'}</Pill>
        <button type="submit" hidden tabIndex={-1} />
      </form>
      {error && !doing && <p className="nw-error" role="alert">{error}</p>}
      {done && <p className="fl-ok" role="status">{done}</p>}
      {found?.length === 0 && !done && <p className="nw-sm" role="status">Nobody found. Try part of their email.</p>}

      {found?.map((c) => {
        const live = c.orders.filter((o) => !o.erased);
        const key = c.orders[0]?.id ?? c.drafts[0]!.id;
        return (
          <Card key={key} className="fl-client">
            <h2>{c.firstName || (c.email ? 'No name yet' : 'Details deleted')}</h2>
            {(c.email || c.phone) && <p className="nw-sm fl-client__who">{[c.email, c.phone].filter(Boolean).join(' · ')}</p>}
            <div className="fl-keys">
              <Key act="click" disabled={busy} onPress={() => void copy(c)}>Get a copy</Key>
              {live.length > 0 && <Key act="click" disabled={busy} onPress={() => { setError(null); setDoing({ what: 'correct', client: c }); }}>Correct details</Key>}
            </div>
            <ul className="fl-plain" aria-label="Records">
              {c.orders.map((o) => (
                <li key={o.id} className="fl-client__row">
                  <a className="fl-link" href={`#order-${o.id}`}>#{o.number}</a>
                  <StagePill stage={o.stage} />
                  {o.erased ? <span className="nw-sm">Deleted</span>
                    : o.canErase ? <Key act="click" tone="flag" disabled={busy} aria-label={`Delete order ${o.number}'s data`}
                      onPress={() => { setError(null); setDoing({ what: 'erase', id: o.id, number: o.number }); }}>Delete</Key>
                    : <span className="nw-sm">Close it to delete</span>}
                </li>
              ))}
              {c.drafts.map((d) => (
                <li key={d.id} className="fl-client__row">
                  <span className="nw-grow">Saved answers, {shortDate(d.createdAt)}</span>
                  <Key act="click" tone="flag" disabled={busy} aria-label={`Delete the saved answers from ${shortDate(d.createdAt)}`}
                    onPress={() => { setError(null); setDoing({ what: 'eraseDraft', id: d.id }); }}>Delete</Key>
                </li>
              ))}
            </ul>
          </Card>
        );
      })}

      <Card className="fl-client">
        <h2>Check these by hand</h2>
        <p className="nw-sm">This screen can't reach them.</p>
        <ul className="fl-client__hand">{BY_HAND.map((x) => <li key={x}>{x}</li>)}</ul>
      </Card>

      {doing?.what === 'correct' && <Correct client={doing.client} onClose={() => setDoing(null)}
        onDone={() => finished('Details corrected. Change their email in Stripe too, if it was wrong there.')} />}
      {doing?.what === 'erase' && <Erase id={doing.id} number={doing.number} onClose={() => setDoing(null)}
        onDone={() => finished(`Deleted the data on #${doing.number}. The payment record stays. Now check the list below.`)} />}
      {doing?.what === 'eraseDraft' && <EraseDraft id={doing.id} onClose={() => setDoing(null)} onDone={() => finished('Saved answers deleted.')} />}
    </section>
  );
}

type SheetProps = { onClose: () => void; onDone: () => Promise<void> };

/** One owner-client change from a sheet: busy while it runs, its refusal said in the sheet. */
function useChange(onDone: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (body: unknown) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await ownerFetch('owner-client', { body: JSON.stringify(body), timeoutMs: 60_000 });
    } catch (e) {
      setError(words(e));
      setBusy(false);
      return;
    }
    await onDone();
  };
  return { busy, error, send };
}

function Correct({ client, onClose, onDone }: SheetProps & { client: ClientFound }) {
  const [firstName, setFirst] = useState(client.firstName);
  const [email, setEmail] = useState(client.email ?? '');
  const [phone, setPhone] = useState(client.phone ?? '');
  const { busy, error, send } = useChange(onDone);
  const id = useId();
  const orders = client.orders.filter((o) => !o.erased);
  const newPhone = phone.trim() !== (client.phone ?? '');
  return (
    <Sheet title="Correct details" description={orders.length === 1 ? `Changes order #${orders[0]!.number}.` : `Changes all ${orders.length} of their orders.`} onClose={onClose}>
      <label className="nw-label" htmlFor={`${id}n`}>First name</label>
      <input id={`${id}n`} className="nw-field" autoComplete="off" maxLength={60} value={firstName} onChange={(e) => setFirst(e.target.value)} data-autofocus />
      <label className="nw-label" htmlFor={`${id}e`}>Email</label>
      <input id={`${id}e`} className="nw-field" type="email" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={254} value={email}
        onChange={(e) => setEmail(e.target.value)} />
      <label className="nw-label" htmlFor={`${id}p`}>Mobile number (empty for none)</label>
      <input id={`${id}p`} className="nw-field" type="tel" autoComplete="off" maxLength={24} value={phone} onChange={(e) => setPhone(e.target.value)} />
      {newPhone && client.phone && <p className="nw-sm">Order texts will stop: they agreed to them for the old number.</p>}
      {error && <p className="nw-error" role="alert">{error}</p>}
      <Key act="click" tone="dark" disabled={busy} onPress={() => void send({ correct: { orders: orders.map((o) => o.id), firstName, email, phone } })}>Save</Key>
      <Key act="click" onPress={onClose}>Cancel</Key>
    </Sheet>
  );
}

function Erase({ id, number, onClose, onDone }: SheetProps & { id: string; number: number }) {
  const [typed, setTyped] = useState('');
  const { busy, error, send } = useChange(onDone);
  const field = useId();
  const matches = typed.trim().replace(/^#/, '') === String(number);
  return (
    <Sheet title={`Delete the data on #${number}?`} onClose={onClose}
      description="Their name, email, phone, answers, photos, brief and notes are deleted for good. The payment record stays for taxes. If their app is still hosted, it stays up until its end date, but they won't get the reminder email.">
      <label className="nw-label" htmlFor={field}>Type the order number ({number}) to confirm</label>
      <input id={field} className="nw-field" inputMode="numeric" autoComplete="off" value={typed} data-autofocus onChange={(e) => setTyped(e.target.value)} />
      {error && <p className="nw-error" role="alert">{error}</p>}
      <Key act="click" tone="flag" disabled={!matches || busy} onPress={() => void send({ erase: { orderId: id, confirm: number } })}>Delete for good</Key>
      <Key act="click" onPress={onClose}>Keep it</Key>
    </Sheet>
  );
}

function EraseDraft({ id, onClose, onDone }: SheetProps & { id: string }) {
  const { busy, error, send } = useChange(onDone);
  return (
    <Sheet title="Delete these saved answers?" onClose={onClose}
      description="Their answers, photos and email are deleted for good, and their link stops working. They haven't ordered with them.">
      {error && <p className="nw-error" role="alert">{error}</p>}
      <Key act="click" tone="flag" disabled={busy} onPress={() => void send({ eraseDraft: { draftId: id } })}>Delete for good</Key>
      <Key act="click" onPress={onClose}>Keep them</Key>
    </Sheet>
  );
}
