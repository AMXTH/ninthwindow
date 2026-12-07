import { useEffect, useId, useState, type ChangeEvent, type FormEvent } from 'react';
import { normaliseRefUrl, validRefLinks, MAX_REF_LINKS, MAX_REF_NOTE, MAX_REF_URL, type RefLink } from '@ninthwindow/shared';
import { api, ApiError } from '../api.ts';
import { go } from '../router.ts';
import { useFlow, type Upload } from '../state.ts';
import { ensureDraft, isOffline, syncDraft } from '../sync.ts';
import { lastQuestionId, stepOf } from '../flow.ts';
import { prepareImage } from '../lib/images.ts';
import { Card } from '../ui/Card.tsx';
import { Key } from '../ui/Key.tsx';
import { Pill } from '../ui/Pill.tsx';
import { HoldButton } from '../ui/HoldButton.tsx';
import { Chevron, FlowFoot, StepBar } from './parts.tsx';
import { SaveSheet } from './SaveSheet.tsx';
import { Sheet } from '../ui/Sheet.tsx';
import { INSPIRATION } from './inspiration.ts';

const MAX_PHOTOS = 10;

/** Thumbnails of photos added in this visit, by storage path. The bucket is private, so after a reload a tile shows a
 * placeholder instead; the photo itself is safe on the server. */
const thumbs = new Map<string, string>();

const slot = (p: string) => Number(/\/(\d+)\.jpg$/.exec(p)?.[1] ?? 0);
const sortUploads = (u: Upload[]) => [...u].sort((a, b) => slot(a.path) - slot(b.path));

function uploadError(e: unknown): string {
  const err = e instanceof ApiError ? e : new ApiError(0, 'network');
  if (err.code === 'too_many_files') return 'You can add up to 10 photos.';
  if (isOffline(err)) return "You're offline. Add photos when you're back.";
  if (err.status === 429) return 'Too many tries just now. Wait a minute, then try again.';
  return "That didn't upload. Please try again in a moment.";
}

function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

/** Photos (resized and stripped on this phone, then sent to a signed upload URL) and links with a note. All optional. */
export function References() {
  const answers = useFlow((s) => s.answers);
  const uploads = useFlow((s) => s.uploads);
  const setAnswer = useFlow((s) => s.setAnswer);
  const [busy, setBusy] = useState(0); // photos being prepared or sent
  const [removing, setRemoving] = useState<Set<string>>(new Set());
  const [photoMsg, setPhotoMsg] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [note, setNote] = useState('');
  const [linkErr, setLinkErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** Next was tapped with no photo and no link: suggest one (the client may still go on). */
  const [asking, setAsking] = useState(false);
  const [hint, setHint] = useState(0); // > 0 while the "hold to remove" hint shows
  useEffect(() => {
    if (!hint) return;
    const t = window.setTimeout(() => setHint(0), 2200);
    return () => window.clearTimeout(t);
  }, [hint]);
  const showHint = () => setHint((n) => n + 1);
  const ids = { url: useId(), note: useId(), err: useId(), photos: useId(), links: useId() };

  const links: RefLink[] = validRefLinks(answers.ref_links) ? answers.ref_links : [];
  const photos = sortUploads(uploads);
  const room = MAX_PHOTOS - photos.length - busy;
  const { step, total } = stepOf('refs', answers);

  const addFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = '';
    if (!files.length) return;
    setPhotoMsg(null);
    if (room <= 0) return setPhotoMsg('You can add up to 10 photos.');
    const chosen = files.slice(0, room);
    const notes: string[] = files.length > chosen.length ? [`Only ${chosen.length} more fit, so we took the first ${chosen.length}.`] : [];
    setBusy((n) => n + chosen.length);
    try {
      const ready: Blob[] = [];
      for (const f of chosen) {
        const r = await prepareImage(f);
        if ('error' in r) {
          notes.push(r.error === 'type' ? `${f.name} isn't a photo we can use.`
            : r.error === 'size' ? `${f.name} is over 10 MB.` : `${f.name} couldn't be opened. ${'message' in r ? r.message ?? '' : ''}`.trim());
        } else ready.push(r.blob);
      }
      if (!ready.length) return;
      const draft = await ensureDraft();
      if ('error' in draft) return void notes.push(uploadError(draft.error));
      const token = draft.token;
      let urls: { path: string; signedUrl: string }[];
      try {
        urls = (await api.uploadUrls(token, ready.length)).urls;
      } catch (err) {
        return void notes.push(uploadError(err));
      }
      let failed = 0;
      await Promise.all(urls.map(async ({ path, signedUrl }, i) => {
        try {
          await api.putUpload(signedUrl, ready[i]!);
          thumbs.set(path, URL.createObjectURL(ready[i]!));
          const cur = useFlow.getState().uploads;
          useFlow.getState().setUploads(sortUploads([...cur.filter((u) => u.path !== path), { path }]));
        } catch {
          failed++;
          // give the slot back so it does not count towards the 10
          api.removeUpload(token, path).catch(() => {});
        }
      }));
      if (failed) notes.push(failed === 1 ? "One photo didn't upload. Please try it again." : `${failed} photos didn't upload. Please try them again.`);
    } finally {
      setBusy((n) => n - chosen.length);
      if (notes.length) setPhotoMsg(notes.join(' '));
    }
  };

  const removePhoto = async (path: string) => {
    setRemoving((s) => new Set(s).add(path));
    setPhotoMsg(null);
    const drop = () => {
      useFlow.getState().setUploads(useFlow.getState().uploads.filter((u) => u.path !== path));
      const t = thumbs.get(path);
      if (t) URL.revokeObjectURL(t);
      thumbs.delete(path);
    };
    try {
      const token = useFlow.getState().resumeToken;
      if (token) await api.removeUpload(token, path);
      drop();
    } catch (e) {
      // the draft is gone on the server (it went with its photos): just forget it here
      if (e instanceof ApiError && (e.status === 404 || e.status === 410)) drop();
      else setPhotoMsg(e instanceof ApiError && isOffline(e)
        ? "You're offline, so that photo is still there. Hold again when you're back."
        : "That photo couldn't be removed. Hold again to retry.");
    } finally {
      setRemoving((s) => { const n = new Set(s); n.delete(path); return n; });
    }
  };

  const addLink = (e?: FormEvent) => {
    e?.preventDefault();
    if (!url.trim()) return setLinkErr('Paste or type a link first.');
    // kept exactly as a browser reads it (normaliseRefUrl), the same form the server accepts
    const href = normaliseRefUrl(url);
    if (!href) return setLinkErr('Use a full link that starts with https://');
    if (href.length > MAX_REF_URL) return setLinkErr('That link is too long. Try a shorter one.');
    setAnswer('ref_links', [...links, { url: href, note: note.trim() }]);
    setUrl('');
    setNote('');
    setLinkErr(null);
  };
  const removeLink = (i: number) => setAnswer('ref_links', links.filter((_, j) => j !== i));

  const goOn = () => {
    void syncDraft();
    go({ name: 'summary' });
  };
  const onNext = () => {
    if (!photos.length && !links.length) return setAsking(true);
    goOn();
  };

  return (
    <section className="nw-screen nw-refs">
      <StepBar step={step} total={total} onBack={() => go({ name: 'q', id: lastQuestionId(useFlow.getState().answers) })}
        text={`Step ${step} of ${total}, the last: references`} />
      <div className="nw-question__head">
        <h1 tabIndex={-1}>Show us what you like</h1>
        <p className="nw-body nw-question__help">Photos, screenshots or links to apps you like the look of. All optional.</p>
      </div>

      <Card className="nw-refcard" aria-labelledby={ids.photos} role="group">
        <div className="nw-row">
          <h2 id={ids.photos} className="nw-grow">Photos</h2>
          <span className="nw-sm">{photos.length} of {MAX_PHOTOS}</span>
        </div>
        <ul className="nw-thumbs">
          {photos.map((p, i) => {
            const src = thumbs.get(p.path);
            return (
              <li key={p.path} className="nw-thumb">
                {src
                  ? <img src={src} alt={`Photo ${i + 1}`} />
                  : <span className="nw-thumb__blank" role="img" aria-label={`Photo ${i + 1}`}><PhotoGlyph /></span>}
                <HoldButton className="nw-hold--icon" label={`Remove photo ${i + 1}`} ms={700}
                  disabled={removing.has(p.path)} onHold={() => void removePhoto(p.path)} onShortPress={showHint} />
              </li>
            );
          })}
          {Array.from({ length: busy }, (_, i) => (
            <li key={`busy-${i}`} className="nw-thumb nw-thumb--busy" aria-label="Uploading a photo">
              <span className="nw-led nw-led--amber" aria-hidden="true" />
            </li>
          ))}
          {room > 0 && (
            <li className="nw-thumb nw-thumb--add">
              <label className="nw-key nw-addphoto">
                <input className="nw-sr" type="file" accept="image/*" multiple onChange={(e) => void addFiles(e)} />
                <PlusGlyph />
                <span>Add photos</span>
              </label>
            </li>
          )}
        </ul>
        {photoMsg && <p className="nw-error" role="alert">{photoMsg}</p>}
      </Card>

      <Card className="nw-refcard" aria-labelledby={ids.links} role="group">
        <div className="nw-row">
          <h2 id={ids.links} className="nw-grow">Links</h2>
          <span className="nw-sm">{links.length} of {MAX_REF_LINKS}</span>
        </div>
        {links.length > 0 && (
          <ul className="nw-links">
            {links.map((l, i) => (
              <li key={`${i}-${l.url}`} className="nw-link">
                <span className="nw-grow nw-link__text">
                  <b>{hostOf(l.url)}</b>
                  {l.note && <span className="nw-sm">{l.note}</span>}
                </span>
                <HoldButton className="nw-hold--icon" label={`Remove link ${i + 1}`} ms={700} onHold={() => removeLink(i)} onShortPress={showHint} />
              </li>
            ))}
          </ul>
        )}
        {links.length < MAX_REF_LINKS ? (
          <form className="nw-linkform" onSubmit={addLink} noValidate>
            <label className="nw-label" htmlFor={ids.url}>Link</label>
            <input id={ids.url} className="nw-field" type="url" inputMode="url" autoCapitalize="none" spellCheck={false}
              placeholder="https://" value={url} maxLength={MAX_REF_URL + 8}
              onChange={(e) => { setUrl(e.target.value); setLinkErr(null); }}
              aria-invalid={!!linkErr || undefined} aria-describedby={linkErr ? ids.err : undefined} />
            <label className="nw-label" htmlFor={ids.note}>Note (optional)</label>
            <input id={ids.note} className="nw-field" value={note} maxLength={MAX_REF_NOTE}
              placeholder="What do you like about it?" onChange={(e) => setNote(e.target.value)} />
            {linkErr && <p id={ids.err} className="nw-error" role="alert">{linkErr}</p>}
            <Key act="click" className="nw-linkform__add" onPress={() => addLink()}><PlusGlyph /> Add link</Key>
          </form>
        ) : (
          <p className="nw-sm">That's 10 links, the most we can take.</p>
        )}
      </Card>

      <div className="nw-toastslot" role="status">
        {hint > 0 && <p className="nw-toast">Hold to remove</p>}
      </div>

      <FlowFoot onSave={() => setSaving(true)}>
        <Pill tone="dark" className="nw-flowfoot__next" disabled={busy > 0} onPress={onNext}>Next <Chevron dir="right" /></Pill>
      </FlowFoot>
      {saving && <SaveSheet onClose={() => setSaving(false)} />}
      {asking && (
        <Sheet title="A picture helps us get it right"
          description="One photo or link of an app, site or style you like usually means fewer rounds of changes. You can find one in a minute:"
          onClose={() => setAsking(false)}>
          <ul className="nw-inspire">
            {INSPIRATION.map((s) => (
              <li key={s.name}>
                <a className="nw-key nw-pill nw-inspire__link" href={s.url} target="_blank" rel="noopener noreferrer">
                  {s.name}<span className="nw-sr"> (opens in a new tab)</span>
                </a>
              </li>
            ))}
          </ul>
          <p className="nw-sm">Save a picture you like to your phone, then add it here. Or skip this, and we'll design it for you within what you've told us.</p>
          <div className="nw-inspire__keys">
            <Pill tone="dark" wide data-autofocus onPress={() => setAsking(false)}>Add a photo or link</Pill>
            <Key className="nw-pill nw-pill--wide" act="click" onPress={() => { setAsking(false); goOn(); }}>Leave the design to you</Key>
          </div>
        </Sheet>
      )}
    </section>
  );
}

function PlusGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function PhotoGlyph() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="5" width="18" height="14" rx="3" /><circle cx="9" cy="10" r="1.8" /><path d="M4 17l5-5 4 4 3-3 4 4" />
    </svg>
  );
}
