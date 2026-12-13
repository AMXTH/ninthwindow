import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { normaliseUsPhone, SMS_CONSENT_V1, type PlanId } from '@ninthwindow/shared';
import { api, ApiError, type Prices } from '../api.ts';
import { go } from '../router.ts';
import { useFlow } from '../state.ts';
import { isOffline, syncDraft } from '../sync.ts';
import { Card } from '../ui/Card.tsx';
import { Key } from '../ui/Key.tsx';
import { Pill } from '../ui/Pill.tsx';
import { PlanDial, PLAN_LINE, PLAN_NAME, ROUND_LINE } from '../ui/PlanDial.tsx';
import { Chevron } from './parts.tsx';

/** Same rule as draft-save and checkout (EMAIL_RE). */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** checkout keeps the first 60 characters of a name. */
const MAX_NAME = 60;
/** The brief promise (settings.briefHours). */
const BRIEF_HOURS = 72;

/** Focus a field after the pointer press that triggered the check: the pressed button takes focus after pointerdown. */
const focusLater = (ref: { current: HTMLInputElement | null }) => { setTimeout(() => ref.current?.focus(), 0); };

/** Whole dollars without cents ($15), otherwise with them ($15.50). */
export const dollars = (cents: number) => `$${cents % 100 === 0 ? cents / 100 : (cents / 100).toFixed(2)}`;

type Load = { state: 'loading' } | { state: 'ok'; prices: Prices } | { state: 'error' };
/** A failed checkout: what to say, and whether the fix is a fresh copy of the draft or another look at the summary. */
type Problem = { text: string; fix?: 'fresh' | 'summary' };

function checkoutProblem(e: ApiError, hasPhotos: boolean): Problem {
  const photos = hasPhotos ? ' Photos you added will need adding again.' : '';
  if (e.code === 'draft_expiring') {
    return { text: `Your saved answers expire in a few minutes, too soon to pay for them safely. Make a fresh copy to carry on.${photos}`, fix: 'fresh' };
  }
  if (e.status === 410 || e.status === 404) return { text: `Your saved answers have run out. Make a fresh copy to carry on.${photos}`, fix: 'fresh' };
  if (e.code === 'price_changed') return { text: 'Prices just changed — please check the new amounts.' };
  if (e.code === 'no_summary') return { text: 'Your summary needs one more look before you pay.', fix: 'summary' };
  if (isOffline(e)) return { text: "You're offline. Connect, then continue to payment." };
  if (e.status === 429) return { text: 'Too many tries just now. Wait a minute, then try again.' };
  if (e.code === 'turnstile_failed' || e.code.startsWith('turnstile')) return { text: "We couldn't check this browser just now. Please try again." };
  return { text: "We couldn't open the payment page just now. Please try again." };
}

/**
 * Pick a plan on the dial, see today's prices (exactly what checkout will charge, from the `prices` function), give a
 * first name and email, and go to Stripe Checkout for the brief fee. The rest of the plan is held, not charged.
 */
export function Plan() {
  const stored = useFlow((s) => s.plan);
  const paidSession = useFlow((s) => s.paidSession);
  const plan: PlanId = stored ?? 'two_weeks';
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [name, setName] = useState(() => useFlow.getState().firstName);
  const [email, setEmail] = useState(() => useFlow.getState().email);
  const [nameErr, setNameErr] = useState<string | null>(null);
  const [emailErr, setEmailErr] = useState<string | null>(null);
  const [texts, setTexts] = useState(false);
  const [phone, setPhone] = useState('');
  const [phoneErr, setPhoneErr] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);
  const ids = { name: useId(), email: useId(), nameErr: useId(), emailErr: useId(), readout: useId(), texts: useId(), phone: useId(),
    phoneErr: useId(), consent: useId(), preview: useId(), previewSub: useId() };

  const fetchPrices = useCallback(() => {
    let live = true;
    setLoad({ state: 'loading' });
    api.prices().then((prices) => { if (live) setLoad({ state: 'ok', prices }); }, () => { if (live) setLoad({ state: 'error' }); });
    return () => { live = false; };
  }, []);
  useEffect(fetchPrices, [fetchPrices]);

  const setPlan = (p: PlanId) => useFlow.getState().setPlan(p);
  const prices = load.state === 'ok' ? load.prices : null;
  const q = prices?.plans[plan];
  const smsOn = prices?.smsEnabled === true;
  const previewCents = prices?.previewCents ?? 0;
  const offerPreview = previewCents > 0;
  const storedPreview = useFlow((s) => s.preview);
  const preview = offerPreview && storedPreview;
  /** The preview's explanation folds behind "What's that?" so the box stays one line until asked. */
  const [previewInfo, setPreviewInfo] = useState(false);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy || !prices || useFlow.getState().paidSession) return;
    const first = name.trim().slice(0, MAX_NAME).trim();
    const addr = email.trim();
    const nErr = first ? null : 'Add your first name.';
    const eErr = EMAIL.test(addr) && addr.length <= 254 ? null : 'Check the email address.';
    const wantsText = smsOn && texts;
    const e164 = wantsText ? normaliseUsPhone(phone) : null;
    const pErr = wantsText && !e164 ? 'Check the mobile number.' : null;
    setNameErr(nErr);
    setEmailErr(eErr);
    setPhoneErr(pErr);
    setProblem(null);
    if (nErr) return focusLater(nameRef);
    if (eErr) return focusLater(emailRef);
    if (pErr) return focusLater(phoneRef);
    const f = useFlow.getState();
    f.setFirstName(first);
    f.setEmail(addr);
    f.setPlan(plan);
    setBusy(true);
    try {
      // the server must have this phone's summary (checkout refuses a draft without one) and a live draft
      const saved = await syncDraft({ summary: true });
      if (!saved.ok && isOffline(saved.error)) return setProblem(checkoutProblem(saved.error, false));
      const token = useFlow.getState().resumeToken;
      if (!token) return setProblem(checkoutProblem(saved.ok ? new ApiError(0, 'network') : saved.error, false));
      const shown = prices.plans[plan];
      const wantsPreview = (prices.previewCents ?? 0) > 0 && useFlow.getState().preview;
      const { url } = await api.checkout({ resumeToken: token, plan, email: addr, firstName: first,
        quote: { tier: prices.tier, feeCents: prices.feeCents, totalCents: shown.totalCents,
          ...(wantsPreview ? { previewCents: prices.previewCents } : {}) },
        preview: wantsPreview,
        ...(e164 ? { phone: e164, smsConsent: true } : {}) });
      location.assign(url);
    } catch (x) {
      const err = x instanceof ApiError ? x : new ApiError(0, 'network');
      if (err.code === 'bad_email') { setEmailErr('Check the email address.'); focusLater(emailRef); return; }
      if (err.code === 'bad_phone') { setPhoneErr('Check the mobile number.'); focusLater(phoneRef); return; }
      if (err.code === 'bad_name') { setNameErr('Add your first name.'); focusLater(nameRef); return; }
      // show today's prices; the client must look and press Continue again
      if (err.code === 'price_changed') fetchPrices();
      setProblem(checkoutProblem(err, useFlow.getState().uploads.length > 0));
    } finally {
      setBusy(false);
    }
  };

  const freshCopy = () => {
    const f = useFlow.getState();
    f.setResumeToken(null);
    f.setUploads([]);
    f.setSummary(null);
    go({ name: 'summary' });
  };
  const reviewSummary = () => {
    useFlow.getState().setSummary(null);
    go({ name: 'summary' });
  };

  return (
    <section className="nw-screen nw-plan">
      <div className="nw-row nw-stepbar">
        <Key label="Back" onPress={() => go({ name: 'summary' })}><Chevron dir="left" /></Key>
      </div>
      <div className="nw-question__head">
        <h1 tabIndex={-1}>Pick your plan</h1>
        <p className="nw-sm">Turn the dial. You pay the brief fee today; the rest is held until you approve your brief.</p>
      </div>

      <div className="nw-plan__device">
        <PlanDial value={plan} onChange={setPlan} />
        <div className="nw-readout" id={ids.readout} aria-live="polite">
          {prices && q ? (
            <>
              <div className="nw-readout__top">
                <span className="nw-readout__plan">{PLAN_NAME[plan]}</span>
                {prices.tier === 'founding' && <span className="nw-chip nw-chip--glow"><span className="nw-led nw-led--on" aria-hidden="true" />Founding price</span>}
              </div>
              <div className="nw-readout__total" data-testid="plan-total">{dollars(q.totalCents)}</div>
            </>
          ) : load.state === 'loading' ? (
            <p className="nw-readout__wait" role="status"><span className="nw-spin nw-spin--dark" aria-hidden="true" />Getting today's prices…</p>
          ) : (
            <div className="nw-readout__wait">
              <p role="alert">We couldn't load the prices.</p>
              <Key className="nw-pill nw-readout__retry" act="click" onPress={fetchPrices}>Try again</Key>
            </div>
          )}
        </div>
        <p className="nw-body nw-plan__line" aria-live="polite">{PLAN_LINE[plan]}</p>
        {offerPreview && (
          <div className="nw-preview">
            <input id={ids.preview} type="checkbox" checked={preview} aria-describedby={ids.previewSub}
              onChange={(e) => useFlow.getState().setPreview(e.target.checked)} />
            <span className="nw-preview__text">
              <label className="nw-preview__label" htmlFor={ids.preview}>Clickable preview +{dollars(previewCents)}</label>
              <button type="button" className="nw-preview__more" aria-expanded={previewInfo} aria-controls={ids.previewSub}
                onClick={() => setPreviewInfo((o) => !o)}>
                What's that?
              </button>
              <span id={ids.previewSub} className="nw-preview__sub" hidden={!previewInfo}>
                A simple tap-through sketch of your main screens, so you can feel how your app flows before you approve your
                brief. Sample content, not the finished look. <b>Not part of the plan price</b>; <i>refunded if we don't send
                it.</i>
              </span>
            </span>
          </div>
        )}
        {prices && q && (
          <p className="nw-sm nw-plan__breakdown">
            {/* each clause stays on one line */}
            {preview ? (
              <>
                <span className="nw-plan__today">Today: {dollars(prices.feeCents)} brief fee (credited) + {dollars(previewCents)} preview = <b>{dollars(prices.feeCents + previewCents)}</b></span>
                <span>Held, not charged: {dollars(q.holdCents)}</span>{' · '}<span>Brief in up to {BRIEF_HOURS} hours</span>
              </>
            ) : (
              <>
                <span>Today: {dollars(prices.feeCents)} brief fee (credited)</span> · <span>Held, not charged: {dollars(q.holdCents)}</span>
                {' · '}<span>Brief in up to {BRIEF_HOURS} hours</span>
              </>
            )}
          </p>
        )}
        <p className="nw-sm nw-plan__round">{ROUND_LINE}</p>
      </div>

      <Card className="nw-plan__form">
        <form onSubmit={(e) => void submit(e)} noValidate className="nw-plan__fields">
          <label className="nw-label" htmlFor={ids.name}>First name</label>
          <input ref={nameRef} id={ids.name} className="nw-field" autoComplete="given-name" value={name} maxLength={MAX_NAME}
            onChange={(e) => { setName(e.target.value); setNameErr(null); }}
            aria-invalid={!!nameErr || undefined} aria-describedby={nameErr ? ids.nameErr : undefined} />
          {nameErr && <p id={ids.nameErr} className="nw-error">{nameErr}</p>}
          <label className="nw-label" htmlFor={ids.email}>Email</label>
          <input ref={emailRef} id={ids.email} className="nw-field" type="email" inputMode="email" autoComplete="email"
            autoCapitalize="none" spellCheck={false} value={email} maxLength={254}
            onChange={(e) => { setEmail(e.target.value); setEmailErr(null); }}
            aria-invalid={!!emailErr || undefined} aria-describedby={emailErr ? ids.emailErr : undefined} />
          {emailErr && <p id={ids.emailErr} className="nw-error">{emailErr}</p>}
          <p className="nw-sm">Your order link comes to this address.</p>
          {smsOn && (
            <>
              <label className="nw-check" htmlFor={ids.texts}>
                <input id={ids.texts} type="checkbox" checked={texts}
                  onChange={(e) => { setTexts(e.target.checked); setPhoneErr(null); }} />
                <span>Text me order updates (optional)</span>
              </label>
              {texts && (
                <>
                  <label className="nw-label" htmlFor={ids.phone}>Mobile number (US)</label>
                  <input ref={phoneRef} id={ids.phone} className="nw-field" type="tel" inputMode="tel" autoComplete="tel"
                    value={phone} maxLength={24}
                    onChange={(e) => { setPhone(e.target.value); setPhoneErr(null); }}
                    aria-invalid={!!phoneErr || undefined}
                    aria-describedby={phoneErr ? `${ids.phoneErr} ${ids.consent}` : ids.consent} />
                  {phoneErr && <p id={ids.phoneErr} className="nw-error">{phoneErr}</p>}
                  <p id={ids.consent} className="nw-sm">{SMS_CONSENT_V1}</p>
                </>
              )}
            </>
          )}
          <button type="submit" hidden tabIndex={-1} />
        </form>
      </Card>

      {paidSession && (
        <div className="nw-plan__problem">
          <p className="nw-error" role="alert">
            You've already paid for a brief from this phone. We're still getting that order ready: its link is on its way to
            your inbox.
          </p>
          <Key className="nw-pill" act="click" onPress={() => go({ name: 'paid', sessionId: paidSession })}>Check my order</Key>
          <Key className="nw-pill" act="click" onPress={() => useFlow.getState().setPaidSession(null)}>Pay for another brief</Key>
        </div>
      )}

      {problem && (
        <div className="nw-plan__problem">
          <p className="nw-error" role="alert">{problem.text}</p>
          {problem.fix === 'fresh' && <Key className="nw-pill" act="click" onPress={freshCopy}>Make a fresh copy</Key>}
          {problem.fix === 'summary' && <Key className="nw-pill" act="click" onPress={reviewSummary}>Back to the summary</Key>}
        </div>
      )}

      <div className="nw-foot">
        <Pill tone="dark" wide disabled={!prices || busy || !!paidSession} onPress={() => void submit()} aria-describedby={ids.readout}>
          {busy ? 'Opening secure payment…' : <>Continue to secure payment <span aria-hidden="true">→</span></>}
        </Pill>
      </div>
    </section>
  );
}
