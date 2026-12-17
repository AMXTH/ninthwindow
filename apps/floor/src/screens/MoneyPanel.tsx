import { useId, useState } from 'react';
import { Key } from '@nw/ui/Key.tsx';
import { Sheet } from '@nw/ui/Sheet.tsx';
import { ownerFetch, OwnerError, type OwnerOrder } from '../api.ts';
import { go } from '../router.ts';
import { dollars, failWords } from './parts.tsx';
import { ReuseAnswers } from './TestIdeas.tsx';

/** What each owner-order action's failure says to the owner. */
export const MONEY_ERROR: Record<string, string> = {
  confirm: "That isn't the order number.",
  no_intent: "There is no payment to refund on this order. Refund it by hand in Stripe.",
  busy: 'A build is running. Stop it first.',
  wrong_stage: "This order can't be cancelled now: it has been delivered, or it was already cancelled.",
  not_paid: 'This order has no captured payment to refund.',
  not_test: 'Only test orders can be deleted.',
  storage_failed: "The order's files couldn't be removed. Try again in a moment.",
  refund_failed: 'Refund needed: the refund did not go through. Tap Cancel and refund again, or refund it by hand in Stripe.',
};

type Which = 'refund' | 'delete';

/**
 * Money and clean-up keys. Cancel and refund (approved, or testing before the first delivery, once the payment is
 * taken): its sheet asks for the order number typed in and offers "Refund the brief fee too" when the fee had its own
 * payment. Delete test order: test orders only, also behind the typed number. Reuse these answers: test orders only.
 */
export function MoneyPanel({ order, onChanged }: { order: OwnerOrder; onChanged: () => void | Promise<void> }) {
  const o = order.order;
  const [open, setOpen] = useState<Which | null>(null);
  const [typed, setTyped] = useState('');
  const [feeToo, setFeeToo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const field = useId();

  const canRefund = (o.stage === 'approved' || o.stage === 'testing') && ['captured', 'refunding'].includes(o.paymentState ?? '');
  const canDelete = order.test === true;
  if (!canRefund && !canDelete && !done) return null;

  const close = () => { setOpen(null); setTyped(''); setFeeToo(false); setError(null); };
  const matches = typed.trim().replace(/^#/, '') === String(o.number);

  const run = async () => {
    if (!open || busy || !matches) return;
    setBusy(true);
    setError(null);
    try {
      if (open === 'refund') {
        const r = await ownerFetch<{ refundedCents: number }>('owner-order', {
          body: JSON.stringify({ orderId: o.id, action: 'cancel_refund', confirm: o.number, feeToo: order.order.hasFeeIntent === true && feeToo }),
        });
        setDone(`Cancelled and refunded ${dollars(r.refundedCents)}. The client has been emailed.`);
        close();
        await onChanged();
      } else {
        await ownerFetch('owner-order', { body: JSON.stringify({ orderId: o.id, action: 'delete_test', confirm: o.number }) });
        close();
        go({ name: 'orders' });
      }
    } catch (e) {
      setError(e instanceof OwnerError && MONEY_ERROR[e.code] ? MONEY_ERROR[e.code]! : failWords(e));
      // a failed refund leaves the order refunding (and a refund_needed alert): show what is true now
      if (e instanceof OwnerError && (e.status === 409 || e.code === 'refund_failed')) await onChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="nw-card fl-money" aria-labelledby={`${field}-h`}>
      <h2 id={`${field}-h`}>Money and clean-up</h2>
      {o.paymentState === 'refunding' && <p className="nw-error" role="status">Refund needed: a refund did not finish. Tap Cancel and refund to try again.</p>}
      {done && <p className="fl-ok" role="status">{done}</p>}
      <div className="fl-keys">
        {canRefund && <Key act="click" onPress={() => { setError(null); setOpen('refund'); }}>Cancel and refund</Key>}
        {canDelete && <Key act="click" tone="flag" onPress={() => { setError(null); setOpen('delete'); }}>Delete test order</Key>}
      </div>
      {canDelete && <ReuseAnswers orderId={o.id} />}

      {open && (
        <Sheet title={open === 'refund' ? `Cancel and refund #${o.number}?` : `Delete test order #${o.number}?`}
          description={open === 'refund'
            ? 'The order is declined, the client is emailed, and the money held for the app is refunded. This cannot be undone.'
            : "The order, its files and its app are removed for good. This cannot be undone."}
          onClose={close}>
          {open === 'refund' && order.order.hasFeeIntent && (
            <label className="fl-check">
              <input type="checkbox" checked={feeToo} onChange={(e) => setFeeToo(e.target.checked)} />
              <span>Refund the brief fee too ({dollars(o.feeCents)})</span>
            </label>
          )}
          <label className="nw-label" htmlFor={field}>Type the order number ({o.number}) to confirm</label>
          <input id={field} className="nw-field" inputMode="numeric" autoComplete="off" value={typed} data-autofocus
            onChange={(e) => setTyped(e.target.value)} />
          {error && <p className="nw-error" role="alert">{error}</p>}
          <Key act="click" tone="flag" disabled={!matches || busy} onPress={() => void run()}>
            {open === 'refund' ? 'Cancel and refund' : 'Delete test order'}
          </Key>
          <Key act="click" onPress={close}>Keep the order</Key>
        </Sheet>
      )}
    </section>
  );
}
